import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { openDb, type DB } from '../src/db';

type Agent = ReturnType<typeof request.agent>;

let db: DB;
let app: ReturnType<typeof createApp>;

// Each test gets a brand-new empty in-memory database.
beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db);
});

async function signup(name: string): Promise<{ agent: Agent; id: string; email: string }> {
  const agent = request.agent(app); // an agent remembers cookies, like a browser tab
  const email = `${name.toLowerCase()}@test.com`;
  const res = await agent.post('/api/auth/signup').send({ email, name, password: 'password123' });
  expect(res.status).toBe(201);
  return { agent, id: res.body.id, email };
}

// Builds a workspace with one person in every role.
async function setup() {
  const owner = await signup('Owner');
  const ws = await owner.agent.post('/api/workspaces').send({ name: 'Acme' });
  const workspaceId: string = ws.body.id;

  const join = async (name: string, role: 'admin' | 'member' | 'viewer') => {
    const person = await signup(name);
    const invite = await owner.agent
      .post(`/api/workspaces/${workspaceId}/invites`)
      .send({ role });
    expect(invite.status).toBe(201);
    const accepted = await person.agent.post(`/api/invites/${invite.body.token}/accept`);
    expect(accepted.status).toBe(200);
    return person;
  };

  const admin = await join('Admin', 'admin');
  const member = await join('Member', 'member');
  const viewer = await join('Viewer', 'viewer');
  const outsider = await signup('Outsider');
  return { owner, admin, member, viewer, outsider, workspaceId };
}

describe('authentication', () => {
  it('stores passwords hashed, never as plain text', async () => {
    await signup('Alice');
    const row = db.prepare('SELECT password_hash FROM users').get() as { password_hash: string };
    expect(row.password_hash).not.toContain('password123');
    expect(row.password_hash.startsWith('$2')).toBe(true);
  });

  it('rejects wrong passwords and anonymous requests', async () => {
    await signup('Alice');
    const bad = await request(app)
      .post('/api/auth/login')
      .send({ email: 'alice@test.com', password: 'wrong-password' });
    expect(bad.status).toBe(401);
    expect((await request(app).get('/api/workspaces')).status).toBe(401);
  });

  it('logout kills the session', async () => {
    const { agent } = await signup('Alice');
    expect((await agent.get('/api/auth/me')).status).toBe(200);
    await agent.post('/api/auth/logout');
    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });
});

describe('permissions for each role', () => {
  it('every member can read the member list; outsiders cannot', async () => {
    const s = await setup();
    for (const who of [s.owner, s.admin, s.member, s.viewer]) {
      const res = await who.agent.get(`/api/workspaces/${s.workspaceId}/members`);
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(4);
    }
    // Outsider gets 404, so they cannot even learn the workspace exists.
    const res = await s.outsider.agent.get(`/api/workspaces/${s.workspaceId}/members`);
    expect(res.status).toBe(404);
  });

  it('only owner and admin can create invites (viewer blocked even with a hand-made request)', async () => {
    const s = await setup();
    const url = `/api/workspaces/${s.workspaceId}/invites`;
    expect((await s.owner.agent.post(url).send({ role: 'member' })).status).toBe(201);
    expect((await s.admin.agent.post(url).send({ role: 'member' })).status).toBe(201);
    expect((await s.member.agent.post(url).send({ role: 'viewer' })).status).toBe(403);
    expect((await s.viewer.agent.post(url).send({ role: 'viewer' })).status).toBe(403);
    expect((await s.outsider.agent.post(url).send({ role: 'viewer' })).status).toBe(404);
  });

  it('an admin cannot invite another admin, only the owner can', async () => {
    const s = await setup();
    const url = `/api/workspaces/${s.workspaceId}/invites`;
    expect((await s.admin.agent.post(url).send({ role: 'admin' })).status).toBe(403);
    expect((await s.owner.agent.post(url).send({ role: 'admin' })).status).toBe(201);
  });

  it('members and viewers cannot change roles', async () => {
    const s = await setup();
    const url = `/api/workspaces/${s.workspaceId}/members/${s.viewer.id}`;
    expect((await s.member.agent.patch(url).send({ role: 'admin' })).status).toBe(403);
    expect((await s.viewer.agent.patch(url).send({ role: 'admin' })).status).toBe(403);
    expect((await s.outsider.agent.patch(url).send({ role: 'admin' })).status).toBe(404);
  });

  it('owner can change roles; admin can only manage members and viewers', async () => {
    const s = await setup();
    const base = `/api/workspaces/${s.workspaceId}/members`;
    expect((await s.owner.agent.patch(`${base}/${s.member.id}`).send({ role: 'admin' })).status).toBe(200);
    // Member is now an admin, so the original admin cannot touch them.
    expect((await s.admin.agent.patch(`${base}/${s.member.id}`).send({ role: 'viewer' })).status).toBe(403);
    // Admin can change a viewer to member, but cannot promote anyone to admin.
    expect((await s.admin.agent.patch(`${base}/${s.viewer.id}`).send({ role: 'member' })).status).toBe(200);
    expect((await s.admin.agent.patch(`${base}/${s.viewer.id}`).send({ role: 'admin' })).status).toBe(403);
  });

  it('nobody can touch the owner or grant ownership', async () => {
    const s = await setup();
    const base = `/api/workspaces/${s.workspaceId}/members`;
    expect((await s.admin.agent.patch(`${base}/${s.owner.id}`).send({ role: 'viewer' })).status).toBe(403);
    expect((await s.admin.agent.delete(`${base}/${s.owner.id}`)).status).toBe(403);
    expect((await s.owner.agent.patch(`${base}/${s.member.id}`).send({ role: 'owner' })).status).toBe(400);
  });

  it('removing members: admin can remove a viewer, a member cannot remove anyone', async () => {
    const s = await setup();
    const base = `/api/workspaces/${s.workspaceId}/members`;
    expect((await s.member.agent.delete(`${base}/${s.viewer.id}`)).status).toBe(403);
    expect((await s.admin.agent.delete(`${base}/${s.viewer.id}`)).status).toBe(200);
    // The removed viewer immediately loses access to the workspace.
    expect((await s.viewer.agent.get(base)).status).toBe(404);
  });

  it('a member can leave on their own, but the owner cannot', async () => {
    const s = await setup();
    const base = `/api/workspaces/${s.workspaceId}/members`;
    expect((await s.member.agent.delete(`${base}/${s.member.id}`)).status).toBe(200);
    expect((await s.owner.agent.delete(`${base}/${s.owner.id}`)).status).toBe(400);
  });

  it("a user never sees another workspace in their list", async () => {
    const s = await setup();
    const mine = await s.outsider.agent.get('/api/workspaces');
    expect(mine.body).toEqual([]);
  });
});

describe('invites', () => {
  it('an invite works only once', async () => {
    const s = await setup();
    const invite = await s.owner.agent
      .post(`/api/workspaces/${s.workspaceId}/invites`)
      .send({ role: 'member' });
    const first = await s.outsider.agent.post(`/api/invites/${invite.body.token}/accept`);
    expect(first.status).toBe(200);
    const other = await signup('Other');
    const second = await other.agent.post(`/api/invites/${invite.body.token}/accept`);
    expect(second.status).toBe(410);
  });

  it('an expired invite is refused', async () => {
    const s = await setup();
    const invite = await s.owner.agent
      .post(`/api/workspaces/${s.workspaceId}/invites`)
      .send({ role: 'member' });
    db.prepare('UPDATE invites SET expires_at = ?').run(Date.now() - 1000);
    const res = await s.outsider.agent.post(`/api/invites/${invite.body.token}/accept`);
    expect(res.status).toBe(410);
  });

  it('an invite for one email cannot be used by another account', async () => {
    const s = await setup();
    const invite = await s.owner.agent
      .post(`/api/workspaces/${s.workspaceId}/invites`)
      .send({ role: 'member', email: 'someone.else@test.com' });
    const res = await s.outsider.agent.post(`/api/invites/${invite.body.token}/accept`);
    expect(res.status).toBe(403);
  });

  it('the database stores only a hash of the invite token', async () => {
    const s = await setup();
    const invite = await s.owner.agent
      .post(`/api/workspaces/${s.workspaceId}/invites`)
      .send({ role: 'member' });
    const rows = db.prepare('SELECT token_hash FROM invites').all() as { token_hash: string }[];
    expect(rows.some((r) => r.token_hash === invite.body.token)).toBe(false);
  });
});
