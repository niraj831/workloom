import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../src/errors';
import { sendInviteEmail, type InviteEmailMessage } from '../src/invite-email';
import { makeEnv, setupWorkspace } from './helpers';

describe('email invitations', () => {
  let env: ReturnType<typeof makeEnv>;
  let sentMessages: InviteEmailMessage[];

  beforeEach(() => {
    vi.stubEnv('APP_BASE_URL', 'https://workloom.example');
    sentMessages = [];
    env = makeEnv(async (message) => {
      sentMessages.push(message);
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('sends the invite link to the normalized target email and accepts it for that account', async () => {
    const workspace = await setupWorkspace(env);
    const response = await workspace.owner.agent
      .post(`/api/workspaces/${workspace.workspaceId}/invites`)
      .send({ role: 'member', email: 'person@example.com' });

    expect(response.status).toBe(201);
    expect(response.body.sent).toBe(true);
    expect(response.body.email).toBe('person@example.com');
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0].to).toBe('person@example.com');
    expect(sentMessages[0].workspaceName).toBe('Acme');
    expect(sentMessages[0].inviteUrl).toBe(
      `https://workloom.example/?invite=${encodeURIComponent(response.body.token)}`,
    );

    const recipient = request.agent(env.app);
    const signup = await recipient
      .post('/api/auth/signup')
      .send({ email: 'person@example.com', name: 'Invitee', password: 'password123' });
    expect(signup.status).toBe(201);
    const accepted = await recipient.post(`/api/invites/${response.body.token}/accept`);
    expect(accepted.status).toBe(200);
  });

  it('removes the invite and returns an error when email delivery fails', async () => {
    const failedEnv = makeEnv(async () => {
      throw new HttpError(502, 'The invitation email could not be sent.');
    });
    const workspace = await setupWorkspace(failedEnv);
    const invitesBefore = (failedEnv.db.prepare('SELECT COUNT(*) AS count FROM invites').get() as { count: number }).count;
    const response = await workspace.owner.agent
      .post(`/api/workspaces/${workspace.workspaceId}/invites`)
      .send({ role: 'member', email: 'person@example.com' });

    expect(response.status).toBe(502);
    expect(response.body.error).toBe('The invitation email could not be sent.');
    expect(failedEnv.db.prepare('SELECT COUNT(*) AS count FROM invites').get()).toEqual({ count: invitesBefore });
  });

  it('does not create an email invite when the public app URL is missing', async () => {
    vi.stubEnv('APP_BASE_URL', '');
    const workspace = await setupWorkspace(env);
    const invitesBefore = (env.db.prepare('SELECT COUNT(*) AS count FROM invites').get() as { count: number }).count;
    const response = await workspace.owner.agent
      .post(`/api/workspaces/${workspace.workspaceId}/invites`)
      .send({ role: 'member', email: 'person@example.com' });

    expect(response.status).toBe(503);
    expect(response.body.error).toContain('APP_BASE_URL');
    expect(sentMessages).toHaveLength(0);
    expect(env.db.prepare('SELECT COUNT(*) AS count FROM invites').get()).toEqual({ count: invitesBefore });
  });

  it('reports missing SMTP configuration instead of attempting delivery', async () => {
    vi.stubEnv('SMTP_HOST', '');
    vi.stubEnv('SMTP_FROM', '');
    await expect(sendInviteEmail({
      to: 'person@example.com',
      workspaceName: 'Acme',
      invitedBy: 'Owner',
      role: 'member',
      inviteUrl: 'https://workloom.example/?invite=token',
      expiresAt: Date.now() + 60_000,
    })).rejects.toMatchObject({ status: 503 });
  });
});
