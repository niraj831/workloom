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
    }
  }
}

// Route guard. Expects a `:workspaceId` URL parameter and a logged-in user.
//  - not a member  -> 404 (we do not even confirm the workspace exists)
//  - role too low  -> 403
export const requireRole =
  (db: DB, min: Role) =>
  (req: Request, res: Response, next: NextFunction): void => {
    const role = req.user ? getRole(db, req.user.id, String(req.params.workspaceId)) : null;
    if (!role) {
      res.status(404).json({ error: 'Workspace not found' });
      return;
    }
    if (!atLeast(role, min)) {
      res.status(403).json({ error: `Requires ${min} role or higher` });
      return;
    }
    req.role = role;
    next();
  };
