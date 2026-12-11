import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { insertPosition } from '../ordering';
import {
  getRole,
  viaBoard,
  viaCard,
  viaChecklistItem,
  viaComment,
  viaLabel,
  viaList,
} from '../permissions';
import { actorOf, type Hub } from '../realtime';
import { atLeast } from '../roles';
import { ISSUE_TYPES, PRIORITIES } from '../shared/boardState';
import { recordActivity } from './features';

const id = () => crypto.randomUUID();

const newCardSchema = z.object({
  title: z.string().trim().min(1).max(200),
  afterId: z.string().nullable().optional(),
  issueType: z.enum(ISSUE_TYPES).default('task'),
  priority: z.enum(PRIORITIES).default('medium'),
  storyPoints: z.number().int().min(0).max(100).nullable().default(null),
});
const editCardSchema = z
  .object({
    // The card revision the editor was looking at when they made this change.
    baseRev: z.number().int().min(1),
    title: z.string().trim().min(1).max(200),
    issueType: z.enum(ISSUE_TYPES),
    priority: z.enum(PRIORITIES),
    storyPoints: z.number().int().min(0).max(100).nullable(),
    // Raw text (Markdown-style). The front end must sanitise it when displaying.
    description: z.string().max(20000),
    dueAt: z.number().int().nullable(),
  })
  .partial()
  .refine(
    (v) => v.title !== undefined || v.description !== undefined || v.dueAt !== undefined
      || v.issueType !== undefined || v.priority !== undefined || v.storyPoints !== undefined,
    'Nothing to change',
  );
const moveCardSchema = z.object({
  listId: z.string(),
  afterId: z.string().nullable().default(null),
});
const userSchema = z.object({ userId: z.string() });
const labelSchema = z.object({
  name: z.string().trim().min(1).max(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});
const labelIdSchema = z.object({ labelId: z.string() });
const checklistSchema = z.object({ text: z.string().trim().min(1).max(300) });
const checklistEditSchema = z
  .object({ text: z.string().trim().min(1).max(300), done: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
const commentSchema = z.object({ body: z.string().trim().min(1).max(5000) });

// Cards and everything that hangs off a card.
export function cardRoutes(db: DB, hub: Hub): Router {
  const router = Router();
  router.use(requireAuth);

  const touch = (cardId: string) =>
    db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(Date.now(), cardId);

  const boardOfCard = (cardId: string) =>
    (db.prepare('SELECT board_id FROM cards WHERE id = ?').get(cardId) as { board_id: string }).board_id;

  const cardOfItem = (itemId: string) =>
    (db.prepare('SELECT card_id FROM checklist_items WHERE id = ?').get(itemId) as { card_id: string }).card_id;

  // ---- Cards ---------------------------------------------------------------

  router.post('/lists/:listId/cards', viaList(db, 'member'), (req, res) => {
    const body = newCardSchema.parse(req.body);
    const listId = String(req.params.listId);
    const cardId = id();
    const position = db.transaction(() => {
      const list = db.prepare('SELECT board_id, archived_at FROM lists WHERE id = ?').get(listId) as {
        board_id: string;
        archived_at: number | null;
      };
      if (list.archived_at !== null) throw new HttpError(409, 'This list is archived');
      let afterId = body.afterId;
      if (afterId === undefined) {
        const last = db
          .prepare(
            `SELECT id FROM cards WHERE list_id = ? AND archived_at IS NULL ORDER BY position DESC, id DESC LIMIT 1`,
          )
          .get(listId) as { id: string } | undefined;
        afterId = last?.id ?? null;
      }
      const pos = insertPosition(db, { table: 'cards', column: 'list_id' }, listId, afterId);
      const now = Date.now();
      db.prepare(
        `INSERT INTO cards (id, list_id, board_id, title, issue_type, priority, story_points,
                            position, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        cardId, listId, list.board_id, body.title, body.issueType, body.priority,
        body.storyPoints, pos, req.user!.id, now, now,
      );
      return pos;
    })();
    hub.cardChanged(cardId, actorOf(req));
    recordActivity(db, boardOfCard(cardId), req.user!.id, 'create-card', `Created "${body.title}"`, { cardId });
    res.status(201).json({
      id: cardId,
      title: body.title,
      issueType: body.issueType,
      priority: body.priority,
      storyPoints: body.storyPoints,
      position,
    });
  });

  // Full details of one card.
  router.get('/cards/:cardId', viaCard(db, 'viewer'), (req, res) => {
    const cardId = String(req.params.cardId);
    const card = db
      .prepare(
        `SELECT id, list_id, board_id, title, description, issue_type, priority, story_points, sprint_id,
                due_at, archived_at, created_at, updated_at, rev
         FROM cards WHERE id = ?`,
      )
      .get(cardId) as any;
    const assignees = db
      .prepare(
        `SELECT u.id, u.name FROM card_assignees a JOIN users u ON u.id = a.user_id
         WHERE a.card_id = ? ORDER BY u.name`,
      )
      .all(cardId);
    const labels = db
      .prepare(
        `SELECT l.id, l.name, l.color FROM card_labels x JOIN labels l ON l.id = x.label_id
         WHERE x.card_id = ? ORDER BY l.name`,
      )
      .all(cardId);
    const checklist = (
      db
        .prepare('SELECT id, text, done FROM checklist_items WHERE card_id = ? ORDER BY position')
        .all(cardId) as any[]
    ).map((i) => ({ ...i, done: !!i.done }));
    const comments = db
      .prepare(
        `SELECT m.id, m.user_id AS userId, u.name AS userName, m.body, m.created_at AS createdAt
         FROM comments m JOIN users u ON u.id = m.user_id WHERE m.card_id = ? ORDER BY m.created_at, m.id`,
      )
      .all(cardId);
    res.json({
      id: card.id,
      listId: card.list_id,
      boardId: card.board_id,
      title: card.title,
      description: card.description,
      issueType: card.issue_type,
      priority: card.priority,
      storyPoints: card.story_points,
      sprintId: card.sprint_id,
      dueAt: card.due_at,
      archived: card.archived_at !== null,
      createdAt: card.created_at,
      updatedAt: card.updated_at,
      rev: card.rev,
      assignees,
      labels,
      checklist,
      comments,
    });
  });

  router.patch('/cards/:cardId', viaCard(db, 'member'), (req, res) => {
    const edit = editCardSchema.parse(req.body);
    const cardId = String(req.params.cardId);

    // Conflict rule (the heart of "no silent lost updates"):
    // each field remembers the revision at which it last changed. An edit is applied
    // only if its field has NOT changed since the revision the editor was looking at.
    // Different fields never conflict, so two people editing different parts of a card
    // both win. If the SAME field changed, the edit is refused and the current value is
    // returned, so the client can tell the user and keep their text instead of losing it.
    const result = db.transaction(() => {
      const card = db
        .prepare(
          `SELECT title, description, due_at, issue_type, priority, story_points, rev,
                  title_rev, description_rev, due_rev, issue_type_rev, priority_rev, story_points_rev
           FROM cards WHERE id = ?`,
        )
        .get(cardId) as any;
      const before = {
        title: card.title,
        description: card.description,
        dueAt: card.due_at,
        issueType: card.issue_type,
        priority: card.priority,
        storyPoints: card.story_points,
      };
      const base = edit.baseRev ?? card.rev; // no baseRev given: treat as "I saw the latest"
      const newRev = card.rev + 1;
      const applied: string[] = [];
      const conflicts: { field: string; current: unknown }[] = [];

      const tryField = (field: string, value: unknown, column: string, revColumn: string, current: unknown) => {
        if (value === undefined) return;
        if (card[revColumn] > base) {
          conflicts.push({ field, current });
          return;
        }
        db.prepare(`UPDATE cards SET ${column} = ?, ${revColumn} = ? WHERE id = ?`).run(value as any, newRev, cardId);
        applied.push(field);
      };
      tryField('title', edit.title, 'title', 'title_rev', card.title);
      tryField('description', edit.description, 'description', 'description_rev', card.description);
      tryField('dueAt', edit.dueAt, 'due_at', 'due_rev', card.due_at);
      tryField('issueType', edit.issueType, 'issue_type', 'issue_type_rev', card.issue_type);
      tryField('priority', edit.priority, 'priority', 'priority_rev', card.priority);
      tryField('storyPoints', edit.storyPoints, 'story_points', 'story_points_rev', card.story_points);

      if (applied.length > 0) {
        db.prepare('UPDATE cards SET rev = ?, updated_at = ? WHERE id = ?').run(newRev, Date.now(), cardId);
      }
      return { rev: applied.length > 0 ? newRev : card.rev, applied, conflicts, before };
    })();

    if (result.applied.length > 0) {
      hub.cardChanged(cardId, actorOf(req), result.applied.includes('description'));
      if (result.applied.includes('title')) {
        recordActivity(db, boardOfCard(cardId), req.user!.id, 'rename-card',
          `Renamed a card to "${edit.title}"`, {
            cardId,
            undoType: 'card-title',
            undoPayload: { cardId, title: result.before.title },
          });
      }
      if (result.applied.includes('description')) {
        recordActivity(db, boardOfCard(cardId), req.user!.id, 'edit-description', 'Updated the description', { cardId });
      }
      if (result.applied.includes('dueAt')) {
        recordActivity(db, boardOfCard(cardId), req.user!.id, 'edit-due-date', 'Updated the due date', { cardId });
      }
      if (result.applied.includes('issueType')) {
        recordActivity(db, boardOfCard(cardId), req.user!.id, 'edit-issue-type',
          `Changed issue type to "${edit.issueType}"`, { cardId });
      }
      if (result.applied.includes('priority')) {
        recordActivity(db, boardOfCard(cardId), req.user!.id, 'edit-priority',
          `Changed priority to "${edit.priority}"`, { cardId });
      }
      if (result.applied.includes('storyPoints')) {
        const summary = edit.storyPoints === null ? 'Cleared story points' : `Set story points to ${edit.storyPoints}`;
        recordActivity(db, boardOfCard(cardId), req.user!.id, 'edit-story-points', summary, { cardId });
      }
    }
    const { before: _before, ...response } = result;
    res.json({ ok: true, ...response });
  });

  // Move a card: "into list X, right after card Y" (afterId null = top of the list).
  router.patch('/cards/:cardId/move', viaCard(db, 'member'), (req, res) => {
    const body = moveCardSchema.parse(req.body);
    const cardId = String(req.params.cardId);
    if (body.afterId === cardId) throw new HttpError(400, 'A card cannot be placed after itself');
    const before = db.prepare('SELECT list_id, position FROM cards WHERE id = ?').get(cardId) as
      { list_id: string; position: string };
    const result = db.transaction(() => {
      const boardId = boardOfCard(cardId);
      const target = db
        .prepare('SELECT board_id, archived_at FROM lists WHERE id = ?')
        .get(body.listId) as { board_id: string; archived_at: number | null } | undefined;
      // Same board only, so a card can never be moved into another workspace's data.
      if (!target || target.board_id !== boardId) throw new HttpError(404, 'List not found on this board');
      if (target.archived_at !== null) throw new HttpError(409, 'This list is archived');
      const pos = insertPosition(db, { table: 'cards', column: 'list_id' }, body.listId, body.afterId, cardId);
      db.prepare('UPDATE cards SET list_id = ?, position = ?, updated_at = ? WHERE id = ?').run(
        body.listId,
        pos,
        Date.now(),
        cardId,
      );
      return { listId: body.listId, position: pos };
    })();
    hub.cardChanged(cardId, actorOf(req));
    recordActivity(db, boardOfCard(cardId), req.user!.id, 'move-card', 'Moved a card',
      {
        cardId,
        undoType: 'card-move',
        undoPayload: { cardId, listId: before.list_id, position: before.position },
      });
    res.json({ id: cardId, ...result });
  });

  router.patch('/cards/:cardId/sprint', viaCard(db, 'member'), (req, res) => {
    const body = z.object({ sprintId: z.string().nullable() }).parse(req.body);
    const cardId = String(req.params.cardId);
    const card = db.prepare('SELECT board_id, sprint_id FROM cards WHERE id = ?')
      .get(cardId) as { board_id: string; sprint_id: string | null };
    if (body.sprintId !== null) {
      const sprint = db.prepare('SELECT board_id, status FROM sprints WHERE id = ?')
        .get(body.sprintId) as { board_id: string; status: string } | undefined;
      if (!sprint || sprint.board_id !== card.board_id) throw new HttpError(404, 'Sprint not found on this board');
      if (sprint.status === 'completed') throw new HttpError(409, 'Issues cannot be added to a completed sprint');
    }
    if (card.sprint_id === body.sprintId) return res.json({ ok: true });
    db.prepare('UPDATE cards SET sprint_id = ?, rev = rev + 1, updated_at = ? WHERE id = ?')
      .run(body.sprintId, Date.now(), cardId);
    hub.cardChanged(cardId, actorOf(req));
    recordActivity(
      db,
      boardOfCard(cardId),
      req.user!.id,
      'assign-sprint',
      body.sprintId ? 'Added an issue to a sprint' : 'Moved an issue to the backlog',
      { cardId },
    );
    res.json({ ok: true });
  });

  router.post('/cards/:cardId/archive', viaCard(db, 'member'), (req, res) => {
    const cardId = String(req.params.cardId);
    const before = db.prepare('SELECT archived_at FROM cards WHERE id = ?').get(cardId) as
      { archived_at: number | null };
    db.prepare('UPDATE cards SET archived_at = ?, updated_at = ? WHERE id = ?').run(
      Date.now(),
      Date.now(),
      cardId,
    );
    hub.cardChanged(cardId, actorOf(req)); // shows up as "removed" for watchers
    recordActivity(db, boardOfCard(cardId), req.user!.id, 'archive-card', 'Archived a card',
      { cardId, undoType: 'card-archive', undoPayload: { cardId, archivedAt: before.archived_at } });
    res.json({ ok: true });
  });

  router.post('/cards/:cardId/restore', viaCard(db, 'member'), (req, res) => {
    db.prepare('UPDATE cards SET archived_at = NULL, updated_at = ? WHERE id = ?').run(
      Date.now(),
      req.params.cardId,
    );
    hub.cardChanged(String(req.params.cardId), actorOf(req));
    recordActivity(db, boardOfCard(String(req.params.cardId)), req.user!.id, 'restore-card', 'Restored a card', {
      cardId: String(req.params.cardId),
    });
    res.json({ ok: true });
  });

  router.delete('/cards/:cardId', viaCard(db, 'member'), (req, res) => {
    const cardId = String(req.params.cardId);
    const boardId = boardOfCard(cardId);
    const card = db.prepare('SELECT title FROM cards WHERE id = ?').get(cardId) as { title: string };
    recordActivity(db, boardId, req.user!.id, 'delete-card', `Deleted "${card.title}"`, { cardId });
    db.prepare('DELETE FROM cards WHERE id = ?').run(cardId);
    hub.removed(boardId, 'card', cardId, actorOf(req));
    res.json({ ok: true });
  });

  // ---- Assignees -----------------------------------------------------------

  router.post('/cards/:cardId/assignees', viaCard(db, 'member'), (req, res) => {
    const { userId } = userSchema.parse(req.body);
    // Only people who belong to this workspace can be assigned.
    if (!getRole(db, userId, req.workspaceId!)) {
      throw new HttpError(400, 'That user is not a member of this workspace');
    }
    db.prepare('INSERT OR IGNORE INTO card_assignees (card_id, user_id) VALUES (?, ?)').run(
      req.params.cardId,
      userId,
    );
    touch(String(req.params.cardId));
    const card = db.prepare('SELECT title, board_id FROM cards WHERE id = ?').get(req.params.cardId) as
      { title: string; board_id: string };
    if (userId !== req.user!.id) {
      const notification = {
        id: crypto.randomUUID(),
        boardId: card.board_id,
        cardId: String(req.params.cardId),
        message: `You were assigned to "${card.title}"`,
        createdAt: Date.now(),
      };
      db.prepare(
        `INSERT INTO notifications (id, user_id, board_id, card_id, message, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(notification.id, userId, card.board_id, notification.cardId, notification.message, notification.createdAt);
      hub.notifyUser(userId, notification);
    }
    recordActivity(db, card.board_id, req.user!.id, 'assign', `Assigned someone to "${card.title}"`, {
      cardId: String(req.params.cardId),
    });
    hub.cardChanged(String(req.params.cardId), actorOf(req), true);
    res.status(201).json({ ok: true });
  });

  router.delete('/cards/:cardId/assignees/:userId', viaCard(db, 'member'), (req, res) => {
    db.prepare('DELETE FROM card_assignees WHERE card_id = ? AND user_id = ?').run(
      req.params.cardId,
      req.params.userId,
    );
    touch(String(req.params.cardId));
    hub.cardChanged(String(req.params.cardId), actorOf(req), true);
    recordActivity(db, boardOfCard(String(req.params.cardId)), req.user!.id, 'unassign', 'Removed an assignee', {
      cardId: String(req.params.cardId),
    });
    res.json({ ok: true });
  });

  // ---- Labels (defined per board, attached to cards) -----------------------

  router.post('/boards/:boardId/labels', viaBoard(db, 'member'), (req, res) => {
    const body = labelSchema.parse(req.body);
    const labelId = id();
    db.prepare('INSERT INTO labels (id, board_id, name, color) VALUES (?, ?, ?, ?)').run(
      labelId,
      req.params.boardId,
      body.name,
      body.color,
    );
    hub.labelChanged(labelId, actorOf(req));
    recordActivity(db, String(req.params.boardId), req.user!.id, 'create-label', `Created label "${body.name}"`);
    res.status(201).json({ id: labelId, ...body });
  });

  router.delete('/labels/:labelId', viaLabel(db, 'member'), (req, res) => {
    const label = db.prepare('SELECT board_id, name FROM labels WHERE id = ?').get(req.params.labelId) as {
      board_id: string;
      name: string;
    };
    const cards = db.prepare('SELECT card_id FROM card_labels WHERE label_id = ?')
      .all(req.params.labelId) as { card_id: string }[];
    db.prepare('DELETE FROM labels WHERE id = ?').run(req.params.labelId);
    recordActivity(db, label.board_id, req.user!.id, 'delete-label', `Deleted label "${label.name}"`);
    for (const card of cards) {
      recordActivity(db, label.board_id, req.user!.id, 'remove-label', `Removed label "${label.name}"`, {
        cardId: card.card_id,
      });
    }
    hub.removed(label.board_id, 'label', String(req.params.labelId), actorOf(req));
    res.json({ ok: true });
  });

  router.post('/cards/:cardId/labels', viaCard(db, 'member'), (req, res) => {
    const { labelId } = labelIdSchema.parse(req.body);
    const cardId = String(req.params.cardId);
    // The label must belong to the same board as the card.
    const label = db.prepare('SELECT 1 FROM labels WHERE id = ? AND board_id = ?').get(labelId, boardOfCard(cardId));
    if (!label) throw new HttpError(404, 'Label not found on this board');
    db.prepare('INSERT OR IGNORE INTO card_labels (card_id, label_id) VALUES (?, ?)').run(cardId, labelId);
    touch(cardId);
    hub.cardChanged(cardId, actorOf(req), true);
    recordActivity(db, boardOfCard(cardId), req.user!.id, 'add-label', 'Added a label', { cardId });
    res.status(201).json({ ok: true });
  });

  router.delete('/cards/:cardId/labels/:labelId', viaCard(db, 'member'), (req, res) => {
    db.prepare('DELETE FROM card_labels WHERE card_id = ? AND label_id = ?').run(
      req.params.cardId,
      req.params.labelId,
    );
    touch(String(req.params.cardId));
    hub.cardChanged(String(req.params.cardId), actorOf(req), true);
    recordActivity(db, boardOfCard(String(req.params.cardId)), req.user!.id, 'remove-label', 'Removed a label', {
      cardId: String(req.params.cardId),
    });
    res.json({ ok: true });
  });

  // ---- Checklist -----------------------------------------------------------

  router.post('/cards/:cardId/checklist', viaCard(db, 'member'), (req, res) => {
    const { text } = checklistSchema.parse(req.body);
    const cardId = String(req.params.cardId);
    const itemId = id();
    const last = db
      .prepare('SELECT COALESCE(MAX(position), 0) AS p FROM checklist_items WHERE card_id = ?')
      .get(cardId) as { p: number };
    db.prepare('INSERT INTO checklist_items (id, card_id, text, position) VALUES (?, ?, ?, ?)').run(
      itemId,
      cardId,
      text,
      last.p + 1,
    );
    touch(cardId);
    hub.cardChanged(cardId, actorOf(req), true);
    recordActivity(db, boardOfCard(cardId), req.user!.id, 'add-checklist-item', `Added "${text}" to checklist`, {
      cardId,
    });
    res.status(201).json({ id: itemId, text, done: false });
  });

  router.patch('/checklist/:itemId', viaChecklistItem(db, 'member'), (req, res) => {
    const edit = checklistEditSchema.parse(req.body);
    const itemId = String(req.params.itemId);
    if (edit.text !== undefined) db.prepare('UPDATE checklist_items SET text = ? WHERE id = ?').run(edit.text, itemId);
    if (edit.done !== undefined)
      db.prepare('UPDATE checklist_items SET done = ? WHERE id = ?').run(edit.done ? 1 : 0, itemId);
    const cardId = cardOfItem(itemId);
    hub.cardChanged(cardId, actorOf(req), true);
    recordActivity(db, boardOfCard(cardId), req.user!.id, 'update-checklist-item', 'Updated a checklist item', { cardId });
    res.json({ ok: true });
  });

  router.delete('/checklist/:itemId', viaChecklistItem(db, 'member'), (req, res) => {
    const cardId = cardOfItem(String(req.params.itemId));
    db.prepare('DELETE FROM checklist_items WHERE id = ?').run(req.params.itemId);
    hub.cardChanged(cardId, actorOf(req), true);
    recordActivity(db, boardOfCard(cardId), req.user!.id, 'remove-checklist-item', 'Removed a checklist item', {
      cardId,
    });
    res.json({ ok: true });
  });

  // ---- Comments ------------------------------------------------------------

  router.post('/cards/:cardId/comments', viaCard(db, 'member'), (req, res) => {
    const { body } = commentSchema.parse(req.body);
    const commentId = id();
    db.prepare('INSERT INTO comments (id, card_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)').run(
      commentId,
      req.params.cardId,
      req.user!.id,
      body,
      Date.now(),
    );
    const card = db.prepare('SELECT title, board_id FROM cards WHERE id = ?').get(req.params.cardId) as
      { title: string; board_id: string };
    const assignees = db.prepare('SELECT user_id FROM card_assignees WHERE card_id = ?')
      .all(req.params.cardId) as { user_id: string }[];
    for (const assignee of assignees) {
      if (assignee.user_id === req.user!.id) continue;
      const notification = {
        id: crypto.randomUUID(),
        boardId: card.board_id,
        cardId: String(req.params.cardId),
        message: `New comment on "${card.title}"`,
        createdAt: Date.now(),
      };
      db.prepare(
        `INSERT INTO notifications (id, user_id, board_id, card_id, message, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(notification.id, assignee.user_id, card.board_id, notification.cardId, notification.message, notification.createdAt);
      hub.notifyUser(assignee.user_id, notification);
    }
    const members = db.prepare(
      `SELECT u.id, u.name FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ? ORDER BY length(u.name) DESC`,
    ).all(req.workspaceId) as { id: string; name: string }[];
    const mentionedUsers = new Set<string>();
    const lowerBody = body.toLocaleLowerCase();
    for (const member of members) {
      if (member.id === req.user!.id) continue;
      const mention = `@${member.name}`.toLocaleLowerCase();
      let start = lowerBody.indexOf(mention);
      while (start !== -1) {
        const next = lowerBody[start + mention.length];
        const previous = lowerBody[start - 1];
        if ((!previous || !/[a-z0-9_]/i.test(previous)) && (!next || !/[a-z0-9_]/i.test(next))) {
          mentionedUsers.add(member.id);
          break;
        }
        start = lowerBody.indexOf(mention, start + mention.length);
      }
    }
    for (const userId of mentionedUsers) {
      const notification = {
        id: crypto.randomUUID(),
        boardId: card.board_id,
        cardId: String(req.params.cardId),
        message: `${req.user!.name} mentioned you on "${card.title}"`,
        createdAt: Date.now(),
      };
      db.prepare(
        `INSERT INTO notifications (id, user_id, board_id, card_id, message, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(notification.id, userId, card.board_id, notification.cardId, notification.message, notification.createdAt);
      hub.notifyUser(userId, notification);
    }
    recordActivity(db, card.board_id, req.user!.id, 'comment', `Commented on "${card.title}"`, {
      cardId: String(req.params.cardId),
    });
    hub.cardChanged(String(req.params.cardId), actorOf(req), true);
    res.status(201).json({ id: commentId, body });
  });

  // You can delete your own comment. Admins and owners can delete anyone's.
  router.delete('/comments/:commentId', viaComment(db, 'member'), (req, res) => {
    const comment = db.prepare('SELECT user_id FROM comments WHERE id = ?').get(req.params.commentId) as {
      user_id: string;
    };
    if (comment.user_id !== req.user!.id && !atLeast(req.role!, 'admin')) {
      throw new HttpError(403, 'You can only delete your own comments');
    }
    const cardId = (db.prepare('SELECT card_id FROM comments WHERE id = ?').get(req.params.commentId) as {
      card_id: string;
    }).card_id;
    const boardId = boardOfCard(cardId);
    db.prepare('DELETE FROM comments WHERE id = ?').run(req.params.commentId);
    hub.cardChanged(cardId, actorOf(req), true);
    recordActivity(db, boardId, req.user!.id, 'delete-comment', 'Deleted a comment', { cardId });
    res.json({ ok: true });
  });

  return router;
}
