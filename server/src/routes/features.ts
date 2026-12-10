import crypto from 'node:crypto';
import { Router } from 'express';
import { requireAuth } from '../auth';
import type { DB } from '../db';
import { HttpError } from '../errors';
import { viaBoard } from '../permissions';
import { actorOf, type Hub } from '../realtime';

export type UndoType = 'card-title' | 'card-move' | 'card-archive';

export function recordActivity(
  db: DB,
  boardId: string,
  actorId: string,
  action: string,
  summary: string,
  undoType?: UndoType,
  undoPayload?: unknown,
) {
  db.prepare(
    `INSERT INTO board_activity
     (id, board_id, actor_id, action, summary, undo_type, undo_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    boardId,
    actorId,
    action,
    summary,
    undoType ?? null,
    undoPayload ? JSON.stringify(undoPayload) : null,
    Date.now(),
  );
}

export function featureRoutes(db: DB, hub: Hub): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/boards/:boardId/activity', viaBoard(db, 'viewer'), (req, res) => {
    const rows = db.prepare(
      `SELECT a.id, a.action, a.summary, a.undo_type, a.created_at,
              u.id AS actorId, u.name AS actorName
       FROM board_activity a JOIN users u ON u.id = a.actor_id
       WHERE a.board_id = ? ORDER BY a.created_at DESC, a.id DESC LIMIT 100`,
    ).all(req.params.boardId);
    res.json(rows);
  });

  router.post('/boards/:boardId/activity/:activityId/undo', viaBoard(db, 'member'), (req, res) => {
    const activity = db.prepare(
      `SELECT undo_type, undo_json FROM board_activity WHERE id = ? AND board_id = ?`,
    ).get(req.params.activityId, req.params.boardId) as
      | { undo_type: UndoType; undo_json: string }
      | undefined;
    if (!activity?.undo_type || !activity.undo_json) throw new HttpError(409, 'This activity cannot be undone');

    const payload = JSON.parse(activity.undo_json);
    db.transaction(() => {
      if (activity.undo_type === 'card-title') {
        db.prepare('UPDATE cards SET title = ?, title_rev = rev + 1, rev = rev + 1, updated_at = ? WHERE id = ?')
          .run(payload.title, Date.now(), payload.cardId);
        hub.cardChanged(payload.cardId, actorOf(req), false);
      } else if (activity.undo_type === 'card-move') {
        db.prepare('UPDATE cards SET list_id = ?, position = ?, updated_at = ? WHERE id = ?')
          .run(payload.listId, payload.position, Date.now(), payload.cardId);
        hub.cardChanged(payload.cardId, actorOf(req));
      } else if (activity.undo_type === 'card-archive') {
        db.prepare('UPDATE cards SET archived_at = ?, updated_at = ? WHERE id = ?')
          .run(payload.archivedAt, Date.now(), payload.cardId);
        hub.cardChanged(payload.cardId, actorOf(req));
      }
      db.prepare(
        `INSERT INTO board_activity
         (id, board_id, actor_id, action, summary, undo_type, undo_json, created_at)
         VALUES (?, ?, ?, 'undo', 'Undid a previous change', NULL, NULL, ?)`,
      ).run(crypto.randomUUID(), req.params.boardId, req.user!.id, Date.now());
    })();
    res.json({ ok: true });
  });

  router.get('/notifications', (req, res) => {
    const rows = db.prepare(
      `SELECT n.id, n.board_id AS boardId, n.card_id AS cardId, n.message,
              n.is_read AS isRead, n.created_at AS createdAt
       FROM notifications n WHERE n.user_id = ? ORDER BY n.created_at DESC LIMIT 50`,
    ).all(req.user!.id);
    res.json(rows);
  });

  router.post('/notifications/:notificationId/read', (req, res) => {
    db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?')
      .run(req.params.notificationId, req.user!.id);
    hub.notificationRead(req.user!.id, String(req.params.notificationId));
    res.json({ ok: true });
  });

  return router;
}
