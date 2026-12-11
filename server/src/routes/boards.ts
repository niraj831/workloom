import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { insertPosition } from '../ordering';
import { requireRole, viaBoard, viaList } from '../permissions';
import { actorOf, type Hub } from '../realtime';
import { recordActivity } from './features';
import type { IssueType, Priority } from '../shared/boardState';

const nameSchema = z.object({ name: z.string().trim().min(1).max(100) });
const afterSchema = z.object({ afterId: z.string().nullable().default(null) });
const newListSchema = nameSchema.extend({ afterId: z.string().nullable().optional() });

const id = () => crypto.randomUUID();

// Boards and lists. Cards live in cards.ts.
export function boardRoutes(db: DB, hub: Hub): Router {
  const router = Router();
  router.use(requireAuth);

  const boardOfList = (listId: string) =>
    (db.prepare('SELECT board_id FROM lists WHERE id = ?').get(listId) as { board_id: string }).board_id;

  // ---- Boards --------------------------------------------------------------

  router.post('/workspaces/:workspaceId/boards', requireRole(db, 'member'), (req, res) => {
    const { name } = nameSchema.parse(req.body);
    const boardId = id();
    db.prepare(
      'INSERT INTO boards (id, workspace_id, name, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(boardId, req.params.workspaceId, name, req.user!.id, Date.now());
    recordActivity(db, boardId, req.user!.id, 'create-board', `Created board "${name}"`);
    hub.workspaceChanged(String(req.params.workspaceId));
    res.status(201).json({ id: boardId, name });
  });

  router.get('/workspaces/:workspaceId/boards', requireRole(db, 'viewer'), (req, res) => {
    const archived = req.query.archived === '1';
    const rows = db
      .prepare(
        `SELECT id, name, archived_at IS NOT NULL AS archived FROM boards
         WHERE workspace_id = ? AND (archived_at IS NOT NULL) = ? ORDER BY created_at`,
      )
      .all(req.params.workspaceId, archived ? 1 : 0);
    res.json(rows.map((r: any) => ({ ...r, archived: !!r.archived })));
  });

  // The whole board in one response: lists, cards (summaries) and labels.
  router.get('/boards/:boardId', viaBoard(db, 'viewer'), (req, res) => {
    const boardId = String(req.params.boardId);
    const board = db
      .prepare('SELECT id, workspace_id, name, archived_at, seq FROM boards WHERE id = ?')
      .get(boardId) as {
      id: string;
      workspace_id: string;
      name: string;
      archived_at: number | null;
      seq: number;
    };

    const lists = db
      .prepare(
        `SELECT id, name, position FROM lists
         WHERE board_id = ? AND archived_at IS NULL ORDER BY position, id`,
      )
      .all(boardId) as { id: string; name: string; position: string }[];

    const cards = db
      .prepare(
        `SELECT c.id, c.list_id, c.title, c.issue_type, c.priority, c.story_points, c.sprint_id,
                c.position, c.due_at, c.rev FROM cards c
         JOIN lists l ON l.id = c.list_id
         WHERE c.board_id = ? AND c.archived_at IS NULL AND l.archived_at IS NULL
         ORDER BY c.position, c.id`,
      )
      .all(boardId) as {
        id: string;
        list_id: string;
        title: string;
        issue_type: IssueType;
        priority: Priority;
        story_points: number | null;
        sprint_id: string | null;
        position: string;
        due_at: number | null;
        rev: number;
      }[];

    const group = (sql: string, key: string, value: string) => {
      const map = new Map<string, any[]>();
      for (const row of db.prepare(sql).all(boardId) as any[]) {
        if (!map.has(row[key])) map.set(row[key], []);
        map.get(row[key])!.push(row[value]);
      }
      return map;
    };
    const assignees = group(
      `SELECT a.card_id, a.user_id FROM card_assignees a JOIN cards c ON c.id = a.card_id WHERE c.board_id = ? ORDER BY a.user_id`,
      'card_id',
      'user_id',
    );
    const labelIds = group(
      `SELECT x.card_id, x.label_id FROM card_labels x JOIN cards c ON c.id = x.card_id WHERE c.board_id = ? ORDER BY x.label_id`,
      'card_id',
      'label_id',
    );
    const checklist = new Map<string, { done: number; total: number }>();
    for (const r of db
      .prepare(
        `SELECT i.card_id, COUNT(*) AS total, SUM(i.done) AS done FROM checklist_items i
         JOIN cards c ON c.id = i.card_id WHERE c.board_id = ? GROUP BY i.card_id`,
      )
      .all(boardId) as any[]) {
      checklist.set(r.card_id, { done: r.done, total: r.total });
    }
    const commentCounts = new Map<string, number>();
    for (const r of db
      .prepare(
        `SELECT m.card_id, COUNT(*) AS n FROM comments m
         JOIN cards c ON c.id = m.card_id WHERE c.board_id = ? GROUP BY m.card_id`,
      )
      .all(boardId) as any[]) {
      commentCounts.set(r.card_id, r.n);
    }

    const labels = db
      .prepare('SELECT id, name, color FROM labels WHERE board_id = ? ORDER BY name')
      .all(boardId);
    const sprints = db
      .prepare(
        `SELECT id, board_id AS boardId, name, goal, status, starts_at AS startsAt,
                ends_at AS endsAt, created_at AS createdAt
         FROM sprints WHERE board_id = ? ORDER BY created_at, id`,
      )
      .all(boardId);

    res.json({
      seq: board.seq,
      board: {
        id: board.id,
        workspaceId: board.workspace_id,
        name: board.name,
        archived: board.archived_at !== null,
      },
      lists: lists.map((l) => ({
        ...l,
        cards: cards
          .filter((c) => c.list_id === l.id)
          .map((c) => ({
            id: c.id,
            listId: l.id,
            rev: c.rev,
            title: c.title,
            issueType: c.issue_type,
            priority: c.priority,
            storyPoints: c.story_points,
            sprintId: c.sprint_id,
            position: c.position,
            dueAt: c.due_at,
            assigneeIds: assignees.get(c.id) ?? [],
            labelIds: labelIds.get(c.id) ?? [],
            checklist: checklist.get(c.id) ?? { done: 0, total: 0 },
            commentCount: commentCounts.get(c.id) ?? 0,
          })),
      })),
      labels,
      sprints,
    });
  });

  const sprintCreateSchema = z.object({
    name: z.string().trim().min(1).max(100),
    goal: z.string().trim().max(1000).default(''),
  });
  const sprintEditSchema = z.object({
    name: z.string().trim().min(1).max(100).optional(),
    goal: z.string().trim().max(1000).optional(),
  }).refine((value) => value.name !== undefined || value.goal !== undefined, 'Nothing to change');

  router.post('/boards/:boardId/sprints', viaBoard(db, 'member'), (req, res) => {
    const body = sprintCreateSchema.parse(req.body);
    const boardId = String(req.params.boardId);
    const sprintId = id();
    const now = Date.now();
    db.prepare(
      `INSERT INTO sprints (id, board_id, name, goal, status, created_at)
       VALUES (?, ?, ?, ?, 'planned', ?)`,
    ).run(sprintId, boardId, body.name, body.goal, now);
    recordActivity(db, boardId, req.user!.id, 'create-sprint', `Created sprint "${body.name}"`);
    hub.resync(boardId, actorOf(req));
    res.status(201).json({
      id: sprintId,
      boardId,
      name: body.name,
      goal: body.goal,
      status: 'planned',
      startsAt: null,
      endsAt: null,
      createdAt: now,
    });
  });

  router.patch('/boards/:boardId/sprints/:sprintId', viaBoard(db, 'member'), (req, res) => {
    const body = sprintEditSchema.parse(req.body);
    const boardId = String(req.params.boardId);
    const sprintId = String(req.params.sprintId);
    const sprint = db.prepare('SELECT status FROM sprints WHERE id = ? AND board_id = ?')
      .get(sprintId, boardId) as { status: string } | undefined;
    if (!sprint) throw new HttpError(404, 'Sprint not found on this board');
    if (sprint.status !== 'planned') throw new HttpError(409, 'Only planned sprints can be edited');
    db.prepare('UPDATE sprints SET name = COALESCE(?, name), goal = COALESCE(?, goal) WHERE id = ?')
      .run(body.name ?? null, body.goal ?? null, sprintId);
    recordActivity(db, boardId, req.user!.id, 'edit-sprint', `Updated sprint "${body.name ?? 'goal'}"`);
    hub.resync(boardId, actorOf(req));
    res.json({ ok: true });
  });

  router.post('/boards/:boardId/sprints/:sprintId/start', viaBoard(db, 'member'), (req, res) => {
    const boardId = String(req.params.boardId);
    const sprintId = String(req.params.sprintId);
    const result = db.transaction(() => {
      const sprint = db.prepare('SELECT status FROM sprints WHERE id = ? AND board_id = ?')
        .get(sprintId, boardId) as { status: string } | undefined;
      if (!sprint) throw new HttpError(404, 'Sprint not found on this board');
      if (sprint.status !== 'planned') throw new HttpError(409, 'Only planned sprints can be started');
      const active = db.prepare("SELECT 1 FROM sprints WHERE board_id = ? AND status = 'active'").get(boardId);
      if (active) throw new HttpError(409, 'Complete the active sprint before starting another');
      const startsAt = Date.now();
      const endsAt = startsAt + 14 * 24 * 60 * 60 * 1000;
      db.prepare("UPDATE sprints SET status = 'active', starts_at = ?, ends_at = ? WHERE id = ?")
        .run(startsAt, endsAt, sprintId);
      return { startsAt, endsAt };
    })();
    recordActivity(db, boardId, req.user!.id, 'start-sprint', 'Started a sprint');
    hub.resync(boardId, actorOf(req));
    res.json({ ok: true, ...result });
  });

  router.post('/boards/:boardId/sprints/:sprintId/complete', viaBoard(db, 'member'), (req, res) => {
    const boardId = String(req.params.boardId);
    const sprintId = String(req.params.sprintId);
    const result = db.prepare("UPDATE sprints SET status = 'completed' WHERE id = ? AND board_id = ? AND status = 'active'")
      .run(sprintId, boardId);
    if (result.changes === 0) {
      const exists = db.prepare('SELECT 1 FROM sprints WHERE id = ? AND board_id = ?').get(sprintId, boardId);
      if (!exists) throw new HttpError(404, 'Sprint not found on this board');
      throw new HttpError(409, 'Only an active sprint can be completed');
    }
    recordActivity(db, boardId, req.user!.id, 'complete-sprint', 'Completed a sprint');
    hub.resync(boardId, actorOf(req));
    res.json({ ok: true });
  });

  router.delete('/boards/:boardId/sprints/:sprintId', viaBoard(db, 'member'), (req, res) => {
    const boardId = String(req.params.boardId);
    const sprintId = String(req.params.sprintId);
    const sprint = db.prepare('SELECT name, status FROM sprints WHERE id = ? AND board_id = ?')
      .get(sprintId, boardId) as { name: string; status: string } | undefined;
    if (!sprint) throw new HttpError(404, 'Sprint not found on this board');
    if (sprint.status !== 'planned') throw new HttpError(409, 'Only planned sprints can be deleted');
    db.prepare('UPDATE cards SET sprint_id = NULL, rev = rev + 1, updated_at = ? WHERE sprint_id = ?')
      .run(Date.now(), sprintId);
    db.prepare('DELETE FROM sprints WHERE id = ?').run(sprintId);
    recordActivity(db, boardId, req.user!.id, 'delete-sprint', `Deleted sprint "${sprint.name}"`);
    hub.resync(boardId, actorOf(req));
    res.json({ ok: true });
  });

  // Everything archived on a board, so the UI can offer "restore".
  router.get('/boards/:boardId/archive', viaBoard(db, 'viewer'), (req, res) => {
    const boardId = req.params.boardId;
    const lists = db
      .prepare('SELECT id, name FROM lists WHERE board_id = ? AND archived_at IS NOT NULL')
      .all(boardId);
    const cards = db
      .prepare('SELECT id, title, list_id AS listId FROM cards WHERE board_id = ? AND archived_at IS NOT NULL')
      .all(boardId);
    res.json({ lists, cards });
  });

  router.patch('/boards/:boardId', viaBoard(db, 'member'), (req, res) => {
    const { name } = nameSchema.parse(req.body);
    db.prepare('UPDATE boards SET name = ? WHERE id = ?').run(name, req.params.boardId);
    recordActivity(db, String(req.params.boardId), req.user!.id, 'rename-board', `Renamed board to "${name}"`);
    hub.boardChanged(String(req.params.boardId), actorOf(req));
    res.json({ id: req.params.boardId, name });
  });

  router.post('/boards/:boardId/archive', viaBoard(db, 'member'), (req, res) => {
    db.prepare('UPDATE boards SET archived_at = ? WHERE id = ?').run(Date.now(), req.params.boardId);
    recordActivity(db, String(req.params.boardId), req.user!.id, 'archive-board', 'Archived the board');
    hub.boardChanged(String(req.params.boardId), actorOf(req));
    res.json({ ok: true });
  });

  router.post('/boards/:boardId/restore', viaBoard(db, 'member'), (req, res) => {
    db.prepare('UPDATE boards SET archived_at = NULL WHERE id = ?').run(req.params.boardId);
    recordActivity(db, String(req.params.boardId), req.user!.id, 'restore-board', 'Restored the board');
    hub.boardChanged(String(req.params.boardId), actorOf(req));
    res.json({ ok: true });
  });

  // Deleting a whole board is permanent, so it needs an admin.
  router.delete('/boards/:boardId', viaBoard(db, 'admin'), (req, res) => {
    hub.boardDeleted(String(req.params.boardId), actorOf(req)); // tell watchers first, then delete
    db.prepare('DELETE FROM boards WHERE id = ?').run(req.params.boardId);
    res.json({ ok: true });
  });

  // ---- Lists ---------------------------------------------------------------

  router.post('/boards/:boardId/lists', viaBoard(db, 'member'), (req, res) => {
    const body = newListSchema.parse(req.body);
    const boardId = String(req.params.boardId);
    const listId = id();
    const position = db.transaction(() => {
      // No afterId given: add to the end. We put it after the current last list.
      let afterId = body.afterId;
      if (afterId === undefined) {
        const last = db
          .prepare(
            `SELECT id FROM lists WHERE board_id = ? AND archived_at IS NULL ORDER BY position DESC, id DESC LIMIT 1`,
          )
          .get(boardId) as { id: string } | undefined;
        afterId = last?.id ?? null;
      }
      const pos = insertPosition(db, { table: 'lists', column: 'board_id' }, boardId, afterId);
      db.prepare('INSERT INTO lists (id, board_id, name, position, created_at) VALUES (?, ?, ?, ?, ?)').run(
        listId,
        boardId,
        body.name,
        pos,
        Date.now(),
      );
      return pos;
    })();
    hub.listChanged(listId, actorOf(req));
    recordActivity(db, boardId, req.user!.id, 'create-list', `Created list "${body.name}"`);
    res.status(201).json({ id: listId, name: body.name, position });
  });

  router.patch('/lists/:listId', viaList(db, 'member'), (req, res) => {
    const { name } = nameSchema.parse(req.body);
    const boardId = boardOfList(String(req.params.listId));
    db.prepare('UPDATE lists SET name = ? WHERE id = ?').run(name, req.params.listId);
    recordActivity(db, boardId, req.user!.id, 'rename-list', `Renamed a list to "${name}"`);
    hub.listChanged(String(req.params.listId), actorOf(req));
    res.json({ id: req.params.listId, name });
  });

  // Reorder lists: "put this list right after that one" (null = first).
  router.patch('/lists/:listId/move', viaList(db, 'member'), (req, res) => {
    const { afterId } = afterSchema.parse(req.body);
    const listId = String(req.params.listId);
    const position = db.transaction(() => {
      const list = db.prepare('SELECT board_id FROM lists WHERE id = ?').get(listId) as { board_id: string };
      if (afterId === listId) throw new HttpError(400, 'A list cannot be placed after itself');
      const pos = insertPosition(db, { table: 'lists', column: 'board_id' }, list.board_id, afterId, listId);
      db.prepare('UPDATE lists SET position = ? WHERE id = ?').run(pos, listId);
      return pos;
    })();
    hub.listChanged(listId, actorOf(req));
    recordActivity(db, boardOfList(listId), req.user!.id, 'move-list', 'Reordered a list');
    res.json({ id: listId, position });
  });

  router.post('/lists/:listId/archive', viaList(db, 'member'), (req, res) => {
    const listId = String(req.params.listId);
    const boardId = boardOfList(listId);
    const cards = db.prepare('SELECT id FROM cards WHERE list_id = ? AND archived_at IS NULL')
      .all(listId) as { id: string }[];
    db.prepare('UPDATE lists SET archived_at = ? WHERE id = ?').run(Date.now(), req.params.listId);
    recordActivity(db, boardId, req.user!.id, 'archive-list', 'Archived a list');
    for (const card of cards) {
      recordActivity(db, boardId, req.user!.id, 'list-archive', 'Card hidden because its list was archived', {
        cardId: card.id,
      });
    }
    hub.removed(boardId, 'list', listId, actorOf(req));
    res.json({ ok: true });
  });

  router.post('/lists/:listId/restore', viaList(db, 'member'), (req, res) => {
    const listId = String(req.params.listId);
    const boardId = boardOfList(listId);
    const cards = db.prepare('SELECT id FROM cards WHERE list_id = ? AND archived_at IS NULL')
      .all(listId) as { id: string }[];
    db.prepare('UPDATE lists SET archived_at = NULL WHERE id = ?').run(req.params.listId);
    recordActivity(db, boardId, req.user!.id, 'restore-list', 'Restored a list');
    for (const card of cards) {
      recordActivity(db, boardId, req.user!.id, 'list-restore', 'Card visible because its list was restored', {
        cardId: card.id,
      });
    }
    hub.resync(boardId, actorOf(req)); // its cards come back too
    res.json({ ok: true });
  });

  router.delete('/lists/:listId', viaList(db, 'member'), (req, res) => {
    const listId = String(req.params.listId);
    const boardId = boardOfList(listId);
    const cards = db.prepare('SELECT id FROM cards WHERE list_id = ?').all(listId) as { id: string }[];
    recordActivity(db, boardId, req.user!.id, 'delete-list', 'Permanently deleted a list');
    for (const card of cards) {
      recordActivity(db, boardId, req.user!.id, 'delete-card', 'Card deleted with its list', { cardId: card.id });
    }
    db.prepare('DELETE FROM lists WHERE id = ?').run(req.params.listId);
    hub.removed(boardId, 'list', String(req.params.listId), actorOf(req));
    res.json({ ok: true });
  });

  return router;
}
