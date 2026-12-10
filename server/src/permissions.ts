import type { NextFunction, Request, Response } from 'express';
import type { DB } from './db';
import { atLeast, type Role } from './roles';

// The ONE place that answers "what is this user's role in this workspace?".
// The HTTP routes use it now; the WebSocket server will use the same function later.
export function getRole(db: DB, userId: string, workspaceId: string): Role | null {
  const row = db
    .prepare('SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?')
    .get(workspaceId, userId) as { role: Role } | undefined;
  return row?.role ?? null;
}

declare global {
  namespace Express {
    interface Request {
      role?: Role;
      workspaceId?: string;
    }
  }
}

// Route guard. `resolve` finds the workspace that a request is about.
//  - not a member (or the thing does not exist) -> 404, so we never confirm it exists
//  - role too low                                -> 403
export const requireRoleVia =
  (db: DB, min: Role, resolve: (req: Request) => string | null) =>
  (req: Request, res: Response, next: NextFunction): void => {
    const workspaceId = resolve(req);
    const role = req.user && workspaceId ? getRole(db, req.user.id, workspaceId) : null;
    if (!workspaceId || !role) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    if (!atLeast(role, min)) {
      res.status(403).json({ error: `Requires ${min} role or higher` });
      return;
    }
    req.role = role;
    req.workspaceId = workspaceId;
    next();
  };

// Guard for URLs that contain :workspaceId.
export const requireRole = (db: DB, min: Role) =>
  requireRoleVia(db, min, (req) => String(req.params.workspaceId));

// ---- Finding the workspace that owns a board / list / card / ... ------------
const one = (db: DB, sql: string, id: unknown): string | null => {
  const row = db.prepare(sql).get(String(id)) as { workspace_id: string } | undefined;
  return row?.workspace_id ?? null;
};

export const viaBoard = (db: DB, min: Role, param = 'boardId') =>
  requireRoleVia(db, min, (req) =>
    one(db, 'SELECT workspace_id FROM boards WHERE id = ?', req.params[param]),
  );

export const viaList = (db: DB, min: Role) =>
  requireRoleVia(db, min, (req) =>
    one(
      db,
      `SELECT b.workspace_id FROM lists l JOIN boards b ON b.id = l.board_id WHERE l.id = ?`,
      req.params.listId,
    ),
  );

export const viaCard = (db: DB, min: Role) =>
  requireRoleVia(db, min, (req) =>
    one(
      db,
      `SELECT b.workspace_id FROM cards c JOIN boards b ON b.id = c.board_id WHERE c.id = ?`,
      req.params.cardId,
    ),
  );

export const viaLabel = (db: DB, min: Role) =>
  requireRoleVia(db, min, (req) =>
    one(
      db,
      `SELECT b.workspace_id FROM labels l JOIN boards b ON b.id = l.board_id WHERE l.id = ?`,
      req.params.labelId,
    ),
  );

export const viaChecklistItem = (db: DB, min: Role) =>
  requireRoleVia(db, min, (req) =>
    one(
      db,
      `SELECT b.workspace_id FROM checklist_items i
       JOIN cards c ON c.id = i.card_id JOIN boards b ON b.id = c.board_id WHERE i.id = ?`,
      req.params.itemId,
    ),
  );

export const viaComment = (db: DB, min: Role) =>
  requireRoleVia(db, min, (req) =>
    one(
      db,
      `SELECT b.workspace_id FROM comments m
       JOIN cards c ON c.id = m.card_id JOIN boards b ON b.id = c.board_id WHERE m.id = ?`,
      req.params.commentId,
    ),
  );
