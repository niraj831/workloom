import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { DB } from './db';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export const COOKIE_NAME = 'sid';
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

// We only ever store a hash of the token, so a leaked database cannot be used to log in.
export const hashToken = (token: string): string =>
  crypto.createHash('sha256').update(token).digest('hex');

export function createSession(db: DB, userId: string): { token: string; expiresAt: number } {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + SESSION_MS;
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
    hashToken(token),
    userId,
    expiresAt,
  );
  return { token, expiresAt };
}

// Looks a session token up and returns the user, or null. Reused later by the WebSocket server.
export function userFromToken(db: DB, token: string | undefined): AuthUser | null {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .get(hashToken(token), Date.now()) as AuthUser | undefined;
  return row ?? null;
}

export const loadUser =
  (db: DB) =>
  (req: Request, _res: Response, next: NextFunction): void => {
    req.user = userFromToken(db, req.cookies?.[COOKIE_NAME]) ?? undefined;
    next();
  };

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Please log in' });
    return;
  }
  next();
}
