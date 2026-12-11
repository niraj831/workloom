import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ZodError } from 'zod';
import { loadUser } from './auth';
import type { DB } from './db';
import { HttpError } from './errors';
import { authRoutes } from './routes/auth';
import { boardRoutes } from './routes/boards';
import { cardRoutes } from './routes/cards';
import { Hub } from './realtime';
import { workspaceRoutes } from './routes/workspaces';
import { featureRoutes } from './routes/features';
import { sendInviteEmail, type InviteEmailSender } from './invite-email';

// A function that BUILDS the app, so tests can give it a throwaway in-memory database.
export function createApp(
  db: DB,
  hub: Hub = new Hub(db),
  inviteEmailSender: InviteEmailSender = sendInviteEmail,
) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use(loadUser(db));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });
  app.use('/api/auth', authRoutes(db, hub));
  app.use('/api', workspaceRoutes(db, hub, inviteEmailSender));
  app.use('/api', boardRoutes(db, hub));
  app.use('/api', cardRoutes(db, hub));
  app.use('/api', featureRoutes(db, hub));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  const clientBuild = resolve(__dirname, '../../../client/dist');
  const clientEntry = join(clientBuild, 'index.html');
  if (existsSync(clientEntry)) {
    app.use(express.static(clientBuild));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || !req.accepts('html')) return next();
      res.sendFile(clientEntry, (error) => {
        if (error) next(error);
      });
    });
  }

  // Last line of defence: never leak stack traces, never hang the request.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof ZodError) {
      res.status(400).json({ error: 'Invalid input', details: err.issues });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  });

  return app;
}
