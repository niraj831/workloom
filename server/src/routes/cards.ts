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
import { atLeast } from '../roles';

const id = () => crypto.randomUUID();

const newCardSchema = z.object({
  title: z.string().trim().min(1).max(200),
  afterId: z.string().nullable().optional(),
});
const editCardSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    // Raw text (Markdown-style). The front end must sanitise it when displaying.
    description: z.string().max(20000),
    dueAt: z.number().int().nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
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
export function cardRoutes(db: DB): Router {
  const router = Router();
  router.use(requireAuth);

  const touch = (cardId: string) =>
    db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(Date.now(), cardId);

  const boardOfCard = (cardId: string) =>
    (db.prepare('SELECT board_id FROM cards WHERE id = ?').get(cardId) as { board_id: string }).board_id;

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
        `INSERT INTO cards (id, list_id, board_id, title, position, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(cardId, listId, list.board_id, body.title, pos, req.user!.id, now, now);
      return pos;
    })();
    res.status(201).json({ id: cardId, title: body.title, position });
  });

  // Full details of one card.
  router.get('/cards/:cardId', viaCard(db, 'viewer'), (req, res) => {
    const cardId = String(req.params.cardId);
    const card = db
      .prepare(
        `SELECT id, list_id, board_id, title, description, due_at, archived_at, created_at, updated_at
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
      dueAt: card.due_at,
      archived: card.archived_at !== null,
      createdAt: card.created_at,
      updatedAt: card.updated_at,
      assignees,
      labels,
      checklist,
      comments,
    });
  });

  router.patch('/cards/:cardId', viaCard(db, 'member'), (req, res) => {
    const edit = editCardSchema.parse(req.body);
    const cardId = String(req.params.cardId);
    db.transaction(() => {
      if (edit.title !== undefined) db.prepare('UPDATE cards SET title = ? WHERE id = ?').run(edit.title, cardId);
      if (edit.description !== undefined)
        db.prepare('UPDATE cards SET description = ? WHERE id = ?').run(edit.description, cardId);
      if (edit.dueAt !== undefined) db.prepare('UPDATE cards SET due_at = ? WHERE id = ?').run(edit.dueAt, cardId);
      touch(cardId);
    })();
    res.json({ ok: true });
  });

  // Move a card: "into list X, right after card Y" (afterId null = top of the list).
  router.patch('/cards/:cardId/move', viaCard(db, 'member'), (req, res) => {
    const body = moveCardSchema.parse(req.body);
    const cardId = String(req.params.cardId);
    if (body.afterId === cardId) throw new HttpError(400, 'A card cannot be placed after itself');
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
    res.json({ id: cardId, ...result });
  });

  router.post('/cards/:cardId/archive', viaCard(db, 'member'), (req, res) => {
    db.prepare('UPDATE cards SET archived_at = ?, updated_at = ? WHERE id = ?').run(
      Date.now(),
      Date.now(),
      req.params.cardId,
    );
    res.json({ ok: true });
  });

  router.post('/cards/:cardId/restore', viaCard(db, 'member'), (req, res) => {
    db.prepare('UPDATE cards SET archived_at = NULL, updated_at = ? WHERE id = ?').run(
      Date.now(),
      req.params.cardId,
    );
    res.json({ ok: true });
  });

  router.delete('/cards/:cardId', viaCard(db, 'member'), (req, res) => {
    db.prepare('DELETE FROM cards WHERE id = ?').run(req.params.cardId);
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
    res.status(201).json({ ok: true });
  });

  router.delete('/cards/:cardId/assignees/:userId', viaCard(db, 'member'), (req, res) => {
    db.prepare('DELETE FROM card_assignees WHERE card_id = ? AND user_id = ?').run(
      req.params.cardId,
      req.params.userId,
    );
    touch(String(req.params.cardId));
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
    res.status(201).json({ id: labelId, ...body });
  });

  router.delete('/labels/:labelId', viaLabel(db, 'member'), (req, res) => {
    db.prepare('DELETE FROM labels WHERE id = ?').run(req.params.labelId);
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
    res.status(201).json({ ok: true });
  });

  router.delete('/cards/:cardId/labels/:labelId', viaCard(db, 'member'), (req, res) => {
    db.prepare('DELETE FROM card_labels WHERE card_id = ? AND label_id = ?').run(
      req.params.cardId,
      req.params.labelId,
    );
    touch(String(req.params.cardId));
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
    res.status(201).json({ id: itemId, text, done: false });
  });

  router.patch('/checklist/:itemId', viaChecklistItem(db, 'member'), (req, res) => {
    const edit = checklistEditSchema.parse(req.body);
    const itemId = String(req.params.itemId);
    if (edit.text !== undefined) db.prepare('UPDATE checklist_items SET text = ? WHERE id = ?').run(edit.text, itemId);
    if (edit.done !== undefined)
      db.prepare('UPDATE checklist_items SET done = ? WHERE id = ?').run(edit.done ? 1 : 0, itemId);
    res.json({ ok: true });
  });

  router.delete('/checklist/:itemId', viaChecklistItem(db, 'member'), (req, res) => {
    db.prepare('DELETE FROM checklist_items WHERE id = ?').run(req.params.itemId);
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
    db.prepare('DELETE FROM comments WHERE id = ?').run(req.params.commentId);
    res.json({ ok: true });
  });

  return router;
}
