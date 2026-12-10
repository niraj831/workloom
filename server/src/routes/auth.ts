import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { COOKIE_NAME, createSession, hashToken, requireAuth } from '../auth';
import type { DB } from '../db';
import type { Hub } from '../realtime';

const BCRYPT_COST = process.env.NODE_ENV === 'test' ? 4 : 12;

const signupSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  name: z.string().trim().min(1).max(80),
  password: z.string().min(8).max(200),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase(),
  password: z.string().min(1),
});

export function authRoutes(db: DB, hub: Hub): Router {
  const router = Router();

  const setCookie = (res: import('express').Response, token: string, expiresAt: number) =>
    res.cookie(COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      expires: new Date(expiresAt),
    });

  router.post('/signup', (req, res) => {
    const body = signupSchema.parse(req.body);
    const exists = db.prepare('SELECT 1 FROM users WHERE email = ?').get(body.email);
    if (exists) {
      res.status(409).json({ error: 'That email is already registered' });
      return;
    }
    const id = crypto.randomUUID();
    db.prepare(
      'INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(id, body.email, body.name, bcrypt.hashSync(body.password, BCRYPT_COST), Date.now());
    const { token, expiresAt } = createSession(db, id);
    setCookie(res, token, expiresAt);
    res.status(201).json({ id, email: body.email, name: body.name });
  });

  router.post('/login', (req, res) => {
    const body = loginSchema.parse(req.body);
    const user = db
      .prepare('SELECT id, email, name, password_hash FROM users WHERE email = ?')
      .get(body.email) as
      | { id: string; email: string; name: string; password_hash: string }
      | undefined;
    // Same message for "no such user" and "wrong password" so attackers learn nothing.
    if (!user || !bcrypt.compareSync(body.password, user.password_hash)) {
      res.status(401).json({ error: 'Wrong email or password' });
      return;
    }
    const { token, expiresAt } = createSession(db, user.id);
    setCookie(res, token, expiresAt);
    res.json({ id: user.id, email: user.email, name: user.name });
  });

  router.post('/logout', (req, res) => {
    const token = req.cookies?.[COOKIE_NAME];
    if (token) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
      hub.closeSession(token); // end live connections opened with this session
    }
    res.clearCookie(COOKIE_NAME);
    res.json({ ok: true });
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json(req.user);
  });

  return router;
}
