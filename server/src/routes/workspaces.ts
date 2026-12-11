import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { hashToken, requireAuth } from '../auth';
import type { DB } from '../db';
import { getRole, requireRole } from '../permissions';
import type { Hub } from '../realtime';
import { isRole, rank, type Role } from '../roles';
import { createInviteUrl, sendInviteEmail, type InviteEmailSender } from '../invite-email';


const createWorkspaceSchema = z.object({ name: z.string().trim().min(1).max(80) });
const roleSchema = z.object({ role: z.string() });
const inviteSchema = z.object({
  role: z.enum(['admin', 'member', 'viewer']),
  email: z.string().trim().toLowerCase().pipe(z.email()).optional(),
  expiresInHours: z.number().int().min(1).max(24 * 30).default(48),
});

export function workspaceRoutes(
  db: DB,
  hub: Hub,
  inviteEmailSender: InviteEmailSender = sendInviteEmail,
): Router {
  const router = Router();
  router.use(requireAuth);

  // ---- Workspaces ----------------------------------------------------------

  router.post('/workspaces', (req, res) => {
    const { name } = createWorkspaceSchema.parse(req.body);
    const id = crypto.randomUUID();
    const now = Date.now();
    db.transaction(() => {
      db.prepare('INSERT INTO workspaces (id, name, created_by, created_at) VALUES (?, ?, ?, ?)').run(
        id,
        name,
        req.user!.id,
        now,
      );
      db.prepare(
        'INSERT INTO memberships (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)',
      ).run(id, req.user!.id, 'owner', now);
    })();
    res.status(201).json({ id, name, role: 'owner' });
  });

  router.get('/workspaces', (req, res) => {
    const rows = db
      .prepare(
        `SELECT w.id, w.name, m.role FROM memberships m
         JOIN workspaces w ON w.id = m.workspace_id
         WHERE m.user_id = ? ORDER BY w.created_at`,
      )
      .all(req.user!.id);
    res.json(rows);
  });

  // ---- Members -------------------------------------------------------------

  router.get('/workspaces/:workspaceId/members', requireRole(db, 'viewer'), (req, res) => {
    const rows = db
      .prepare(
        `SELECT u.id, u.name, u.email, m.role FROM memberships m
         JOIN users u ON u.id = m.user_id
         WHERE m.workspace_id = ? ORDER BY m.joined_at`,
      )
      .all(req.params.workspaceId);
    res.json(rows);
  });

  // Rule used for BOTH changing a role and removing someone:
  // you may only act on people who rank strictly below you.
  router.patch(
    '/workspaces/:workspaceId/members/:userId',
    requireRole(db, 'admin'),
    (req, res) => {
      const { workspaceId, userId } = req.params;
      const { role: newRole } = roleSchema.parse(req.body);
      if (!isRole(newRole) || newRole === 'owner') {
        res.status(400).json({ error: 'Role must be admin, member or viewer' });
        return;
      }
      const actorRole = req.role!;
      const targetRole = getRole(db, String(userId), String(workspaceId));
      if (!targetRole) {
        res.status(404).json({ error: 'Member not found' });
        return;
      }
      if (rank(actorRole) <= rank(targetRole) || rank(actorRole) <= rank(newRole)) {
        res.status(403).json({ error: 'You can only manage people ranked below you' });
        return;
      }
      db.prepare('UPDATE memberships SET role = ? WHERE workspace_id = ? AND user_id = ?').run(
        newRole,
        workspaceId,
        userId,
      );
      hub.roleChanged(String(workspaceId), String(userId), newRole);
      hub.workspaceChanged(String(workspaceId));
      res.json({ userId, role: newRole });
    },
  );

  router.delete(
    '/workspaces/:workspaceId/members/:userId',
    requireRole(db, 'viewer'),
    (req, res) => {
      const { workspaceId, userId } = req.params;
      const actorRole = req.role!;
      const isSelf = userId === req.user!.id;

      if (isSelf) {
        if (actorRole === 'owner') {
          res.status(400).json({ error: 'The owner cannot leave their own workspace' });
          return;
        }
      } else {
        const targetRole = getRole(db, String(userId), String(workspaceId));
        if (!targetRole) {
          res.status(404).json({ error: 'Member not found' });
          return;
        }
        if (rank(actorRole) < rank('admin') || rank(actorRole) <= rank(targetRole)) {
          res.status(403).json({ error: 'You can only remove people ranked below you' });
          return;
        }
      }
      db.prepare('DELETE FROM memberships WHERE workspace_id = ? AND user_id = ?').run(
        workspaceId,
        userId,
      );
      // Cut their live connections off immediately, without waiting for a refresh.
      hub.revokeUser(String(workspaceId), String(userId));
      hub.workspaceChanged(String(workspaceId));
      res.json({ ok: true });
    },
  );

  // ---- Invites -------------------------------------------------------------

  router.post('/workspaces/:workspaceId/invites', requireRole(db, 'admin'), async (req, res) => {
    const body = inviteSchema.parse(req.body);
    // You can only invite people into a role below your own.
    if (rank(body.role) >= rank(req.role!)) {
      res.status(403).json({ error: 'You can only invite people into a role below your own' });
      return;
    }
    const token = crypto.randomBytes(24).toString('base64url');
    const expiresAt = Date.now() + body.expiresInHours * 60 * 60 * 1000;
    const workspaceId = String(req.params.workspaceId);
    const inviteId = crypto.randomUUID();
    const workspace = db.prepare('SELECT name FROM workspaces WHERE id = ?').get(workspaceId) as
      | { name: string }
      | undefined;
    if (!workspace) {
      res.status(404).json({ error: 'Workspace not found' });
      return;
    }

    const inviteUrl = body.email ? createInviteUrl(token) : undefined;
    db.prepare(
      `INSERT INTO invites (id, workspace_id, token_hash, email, role, created_by, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      inviteId,
      workspaceId,
      hashToken(token),
      body.email ?? null,
      body.role,
      req.user!.id,
      expiresAt,
    );
    if (body.email && inviteUrl) {
      try {
        await inviteEmailSender({
          to: body.email,
          workspaceName: workspace.name,
          invitedBy: req.user!.name,
          role: body.role,
          inviteUrl,
          expiresAt,
        });
      } catch (error) {
        db.prepare('DELETE FROM invites WHERE id = ?').run(inviteId);
        throw error;
      }
    }
    // The raw token is shown only now. The database keeps just its hash.
    res.status(201).json({
      token,
      role: body.role,
      email: body.email ?? null,
      sent: Boolean(body.email),
      ...(inviteUrl ? { inviteUrl } : {}),
      expiresAt,
    });
  });

  type InviteRow = {
    id: string;
    workspace_id: string;
    workspace_name: string;
    email: string | null;
    role: Role;
    expires_at: number;
    used_at: number | null;
  };

  const findInvite = (token: string) =>
    db
      .prepare(
        `SELECT i.id, i.workspace_id, w.name AS workspace_name, i.email, i.role, i.expires_at, i.used_at
         FROM invites i JOIN workspaces w ON w.id = i.workspace_id
         WHERE i.token_hash = ?`,
      )
      .get(hashToken(token)) as InviteRow | undefined;

  router.get('/invites/:token', (req, res) => {
    const invite = findInvite(String(req.params.token));
    if (!invite) {
      res.status(404).json({ error: 'Invite not found' });
      return;
    }
    res.json({
      workspaceName: invite.workspace_name,
      role: invite.role,
      expired: invite.expires_at <= Date.now(),
      used: invite.used_at !== null,
    });
  });

  router.post('/invites/:token/accept', (req, res) => {
    const user = req.user!;
    const invite = findInvite(String(req.params.token));
    if (!invite) {
      res.status(404).json({ error: 'Invite not found' });
      return;
    }
    if (invite.used_at !== null || invite.expires_at <= Date.now()) {
      res.status(410).json({ error: 'This invite has expired or was already used' });
      return;
    }
    if (invite.email && invite.email !== user.email) {
      res.status(403).json({ error: 'This invite was sent to a different email address' });
      return;
    }
    if (getRole(db, user.id, invite.workspace_id)) {
      res.status(409).json({ error: 'You are already a member of this workspace' });
      return;
    }
    // One transaction: joining and burning the invite happen together or not at all.
    db.transaction(() => {
      db.prepare(
        'INSERT INTO memberships (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)',
      ).run(invite.workspace_id, user.id, invite.role, Date.now());
      db.prepare('UPDATE invites SET used_at = ? WHERE id = ?').run(Date.now(), invite.id);
    })();
    hub.workspaceChanged(invite.workspace_id);
    res.json({ workspaceId: invite.workspace_id, role: invite.role });
  });

  return router;
}
