import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listen, makeEnv, setupBoard, signup, sleep, TestSocket, type Env } from './helpers';

let env: Env;
let server: Awaited<ReturnType<typeof listen>>;

beforeEach(async () => {
  env = makeEnv();
  server = await listen(env);
});
afterEach(async () => {
  await server.close();
});

describe('connecting', () => {
  it('refuses connections without a login', async () => {
    await expect(TestSocket.connect(server.port, null)).rejects.toThrow('HTTP 401');
    await expect(TestSocket.connect(server.port, 'sid=not-a-real-session')).rejects.toThrow('HTTP 401');
  });

  it('refuses connections that come from another website', async () => {
    const s = await setupBoard(env);
    await expect(
      TestSocket.connect(server.port, s.owner.cookie, 'https://evil.example.com'),
    ).rejects.toThrow('HTTP 403');
    // The app's own origin is fine.
    const ok = await TestSocket.connect(server.port, s.owner.cookie, `http://127.0.0.1:${server.port}`);
    ok.ws.terminate();
  });

  it('rejects garbage and unknown messages without crashing', async () => {
    const s = await setupBoard(env);
    const sock = await server.connect(s.member);
    sock.send('this is not json');
    await sock.waitFor((m) => m.t === 'error' && m.code === 400);
    sock.send({ t: 'deleteEverything' });
    sock.send({ t: 'createCard', title: 'sneaky' }); // there is no write message at all
    await sleep(50);
    expect(sock.messages.filter((m) => m.t === 'error')).toHaveLength(3);
    // The server is still fine afterwards.
    const sub = await sock.subscribe(s.boardId);
    expect(sub.t).toBe('subscribed');
  });
});

describe('subscribing is permission-checked on the server', () => {
  it('members and viewers can watch a board; outsiders are refused', async () => {
    const s = await setupBoard(env);
    for (const person of [s.owner, s.admin, s.member, s.viewer]) {
      const sock = await server.connect(person);
      const answer = await sock.subscribe(s.boardId);
      expect(answer.t).toBe('subscribed');
    }
    const out = await server.connect(s.outsider);
    const answer = await out.subscribe(s.boardId);
    expect(answer).toMatchObject({ t: 'error', code: 404 });
    // A board that does not exist looks exactly the same.
    out.send({ t: 'subscribe', boardId: 'does-not-exist' });
    const missing = await out.waitFor((m) => m.t === 'error' && m.boardId === 'does-not-exist');
    expect(missing).toMatchObject({ code: 404, message: answer.message });
  });

  it('an outsider receives nothing, even while others make changes', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const out = await server.connect(s.outsider);
    await out.subscribe(s.boardId);
    await s.owner.agent.post(`/api/lists/${list}/cards`).send({ title: 'Secret' });
    await sleep(100);
    expect(out.events()).toHaveLength(0);
    expect(JSON.stringify(out.messages)).not.toContain('Secret');
  });

  it('a user in another workspace never receives this workspace\'s changes', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const other = await setupBoard(env, 'B-'); // a second, unrelated workspace
    const sock = await server.connect(other.owner);
    await sock.subscribe(other.boardId);
    await s.owner.agent.post(`/api/lists/${list}/cards`).send({ title: 'Not yours' });
    await sleep(100);
    expect(sock.events()).toHaveLength(0);
  });
});

describe('live updates', () => {
  it('a change reaches every watcher within a second, in order, with consecutive sequence numbers', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const watchers = [];
    for (const p of [s.owner, s.admin, s.viewer]) {
      const sock = await server.connect(p);
      watchers.push({ sock, start: (await sock.subscribe(s.boardId)).seq });
    }
    const t0 = Date.now();
    const a = await s.member.agent.post(`/api/lists/${list}/cards`).send({ title: 'One' });
    await s.member.agent.patch(`/api/cards/${a.body.id}`).send({ title: 'One!' });
    await s.member.agent.post(`/api/cards/${a.body.id}/comments`).send({ body: 'hi' });

    for (const w of watchers) {
      await w.sock.waitFor((m) => m.t === 'event' && m.seq === w.start + 3, 1000);
      const evs = w.sock.events();
      expect(evs.map((e) => e.seq)).toEqual([w.start + 1, w.start + 2, w.start + 3]);
      expect(evs[0].ev).toMatchObject({ type: 'upsert', entity: 'card', data: { title: 'One' } });
      expect(evs[1].ev.data.title).toBe('One!');
      expect(evs[2].ev).toMatchObject({ detailChanged: true, data: { commentCount: 1 } });
      expect(evs[0].ev.actor).toEqual({ id: s.member.id, name: 'Member' });
    }
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it('the snapshot sequence number lines up with live events', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    await s.mkCard(list, 'A');
    const sock = await server.connect(s.viewer);
    const sub = await sock.subscribe(s.boardId);
    const snap = await s.viewer.agent.get(`/api/boards/${s.boardId}`);
    expect(snap.body.seq).toBe(sub.seq);
    await s.mkCard(list, 'B');
    const ev = await sock.waitFor((m) => m.t === 'event');
    expect(ev.seq).toBe(snap.body.seq + 1);
  });

  it('deleting a board tells watchers and drops them', async () => {
    const s = await setupBoard(env);
    const sock = await server.connect(s.viewer);
    await sock.subscribe(s.boardId);
    await s.owner.agent.delete(`/api/boards/${s.boardId}`);
    const ev = await sock.waitFor((m) => m.t === 'event' && m.ev.entity === 'board');
    expect(ev.ev.type).toBe('remove');
  });
});

describe('live notifications', () => {
  it('delivers assignment notifications to connected users without a board subscription', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const card = await s.mkCard(list, 'Task');
    const member = await server.connect(s.member);

    await s.owner.agent.post(`/api/cards/${card}/assignees`).send({ userId: s.member.id }).expect(201);

    const message = await member.waitFor((item) => item.t === 'notification');
    expect(message.notification).toMatchObject({
      boardId: s.boardId,
      cardId: card,
      message: 'You were assigned to "Task"',
      isRead: 0,
    });

    await s.member.agent.post(`/api/notifications/${message.notification.id}/read`).expect(200);
    await member.waitFor((item) =>
      item.t === 'notificationRead' && item.notificationId === message.notification.id,
    );
  });
});

describe('live workspace updates', () => {
  it('updates connected workspace members when an invite is accepted', async () => {
    const s = await setupBoard(env);
    const owner = await server.connect(s.owner);
    const invite = await s.owner.agent
      .post(`/api/workspaces/${s.workspaceId}/invites`)
      .send({ role: 'member' })
      .expect(201);

    await s.outsider.agent.post(`/api/invites/${invite.body.token}/accept`).expect(200);

    const message = await owner.waitFor((item) =>
      item.t === 'workspaceChanged' && item.workspaceId === s.workspaceId,
    );
    expect(message.workspaceId).toBe(s.workspaceId);
  });
});

describe('presence', () => {
  it('shows who is viewing and updates when people join and leave', async () => {
    const s = await setupBoard(env);
    const a = await server.connect(s.owner);
    const sub = await a.subscribe(s.boardId);
    expect(sub.presence.map((u: any) => u.name)).toEqual(['Owner']);

    const b = await server.connect(s.viewer);
    await b.subscribe(s.boardId);
    const joined = await a.waitFor((m) => m.t === 'presence' && m.users.length === 2);
    expect(joined.users.map((u: any) => u.name)).toEqual(['Owner', 'Viewer']);

    b.ws.close();
    await a.waitFor((m) => m.t === 'presence' && m.users.length === 1 && m.users[0].name === 'Owner' && a.messages.indexOf(m) > a.messages.indexOf(joined));
  });

  it('two tabs of the same person count as one viewer', async () => {
    const s = await setupBoard(env);
    const watcher = await server.connect(s.owner);
    await watcher.subscribe(s.boardId);
    const tab1 = await server.connect(s.member);
    const tab2 = await server.connect(s.member);
    await tab1.subscribe(s.boardId);
    await tab2.subscribe(s.boardId);
    await sleep(100);
    const last = watcher.messages.filter((m) => m.t === 'presence').pop();
    expect(last.users.map((u: any) => u.name)).toEqual(['Member', 'Owner']);
  });

  it('shows which card someone is editing, and clears it', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const card = await s.mkCard(list, 'Task');
    const watcher = await server.connect(s.owner);
    await watcher.subscribe(s.boardId);
    const editor = await server.connect(s.member);
    await editor.subscribe(s.boardId);

    editor.send({ t: 'editing', boardId: s.boardId, cardId: card });
    await watcher.waitFor((m) => m.t === 'presence' && m.users.some((u: any) => u.name === 'Member' && u.editingCardId === card));

    editor.send({ t: 'editing', boardId: s.boardId, cardId: null });
    await watcher.waitFor((m) => m.t === 'presence' && m.users.every((u: any) => u.editingCardId === null) && watcher.messages.filter((x) => x.t === 'presence').length >= 3);
  });

  it('closing the browser clears the "editing" status too', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const card = await s.mkCard(list, 'Task');
    const watcher = await server.connect(s.owner);
    await watcher.subscribe(s.boardId);
    const editor = await server.connect(s.member);
    await editor.subscribe(s.boardId);
    editor.send({ t: 'editing', boardId: s.boardId, cardId: card });
    await watcher.waitFor((m) => m.t === 'presence' && m.users.some((u: any) => u.editingCardId === card));
    editor.ws.terminate();
    await watcher.waitFor((m) => m.t === 'presence' && m.users.length === 1 && watcher.messages.filter((x) => x.t === 'presence').length >= 3);
  });

  it('viewers cannot claim to be editing', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const card = await s.mkCard(list, 'Task');
    const viewer = await server.connect(s.viewer);
    await viewer.subscribe(s.boardId);
    viewer.send({ t: 'editing', boardId: s.boardId, cardId: card });
    const err = await viewer.waitFor((m) => m.t === 'error' && m.code === 403);
    expect(err.message).toMatch(/Viewers/);
    const last = viewer.messages.filter((m) => m.t === 'presence').pop();
    expect(last.users.every((u: any) => u.editingCardId === null)).toBe(true);
  });

  it('cannot mark editing on a card from another board, or on a board you did not subscribe to', async () => {
    const s = await setupBoard(env);
    const other = await setupBoard(env, 'B-');
    const otherList = await other.mkList('X');
    const foreignCard = await other.mkCard(otherList, 'Foreign');
    const sock = await server.connect(s.member);
    await sock.subscribe(s.boardId);
    sock.send({ t: 'editing', boardId: s.boardId, cardId: foreignCard });
    await sock.waitFor((m) => m.t === 'error' && m.code === 404);
    sock.send({ t: 'editing', boardId: other.boardId, cardId: foreignCard });
    await sock.waitFor((m) => m.t === 'error' && m.boardId === other.boardId);
  });
});

describe('cutting off access immediately', () => {
  it('removing a member closes their live connection at once and they stop receiving data', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const victim = await server.connect(s.member);
    await victim.subscribe(s.boardId);
    const watcher = await server.connect(s.owner);
    await watcher.subscribe(s.boardId);

    const res = await s.admin.agent.delete(`/api/workspaces/${s.workspaceId}/members/${s.member.id}`);
    expect(res.status).toBe(200);

    // They are told, and the connection is closed, without any refresh.
    await victim.waitFor((m) => m.t === 'revoked' && m.boardId === s.boardId, 500);
    expect(await victim.waitClosed()).toBe(4403);

    // Later changes never reach them, and others see them leave.
    const before = victim.messages.length;
    await s.owner.agent.post(`/api/lists/${list}/cards`).send({ title: 'After removal' });
    await sleep(100);
    expect(victim.messages.length).toBe(before);
    await watcher.waitFor((m) => m.t === 'presence' && m.users.every((u: any) => u.name !== 'Member') && watcher.messages.filter((x) => x.t === 'presence').length >= 2);

    // And they cannot get back in, by socket or by HTTP.
    const again = await server.connect(s.member);
    expect((await again.subscribe(s.boardId)).code).toBe(404);
    expect((await s.member.agent.get(`/api/boards/${s.boardId}`)).status).toBe(404);
  });

  it('removal only affects the removed person\'s connections', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const victim = await server.connect(s.member);
    const bystander = await server.connect(s.viewer);
    await victim.subscribe(s.boardId);
    await bystander.subscribe(s.boardId);
    await s.owner.agent.delete(`/api/workspaces/${s.workspaceId}/members/${s.member.id}`);
    await victim.waitClosed();
    await s.owner.agent.post(`/api/lists/${list}/cards`).send({ title: 'Still flowing' });
    await bystander.waitFor((m) => m.t === 'event' && m.ev.data?.title === 'Still flowing');
  });

  it('leaving a workspace voluntarily also ends the live connection', async () => {
    const s = await setupBoard(env);
    const sock = await server.connect(s.member);
    await sock.subscribe(s.boardId);
    await s.member.agent.delete(`/api/workspaces/${s.workspaceId}/members/${s.member.id}`);
    expect(await sock.waitClosed()).toBe(4403);
  });

  it('demoting someone to viewer stops them editing immediately', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const card = await s.mkCard(list, 'Task');
    const sock = await server.connect(s.member);
    await sock.subscribe(s.boardId);
    sock.send({ t: 'editing', boardId: s.boardId, cardId: card });
    await sock.waitFor((m) => m.t === 'presence' && m.users.some((u: any) => u.editingCardId === card));

    await s.owner.agent.patch(`/api/workspaces/${s.workspaceId}/members/${s.member.id}`).send({ role: 'viewer' });
    await sock.waitFor((m) => m.t === 'role' && m.role === 'viewer');
    await sock.waitFor((m) => m.t === 'presence' && m.users.every((u: any) => u.editingCardId === null));
    sock.send({ t: 'editing', boardId: s.boardId, cardId: card });
    await sock.waitFor((m) => m.t === 'error' && m.code === 403);
    // And the HTTP side agrees.
    expect((await s.member.agent.patch(`/api/cards/${card}`).send({ title: 'x' })).status).toBe(403);
  });

  it('logging out closes that session\'s live connections', async () => {
    const s = await setupBoard(env);
    const sock = await server.connect(s.member);
    await sock.subscribe(s.boardId);
    await s.member.agent.post('/api/auth/logout');
    expect(await sock.waitClosed()).toBe(4401);
  });

  it('an expired or deleted session is cut off on its next message', async () => {
    const s = await setupBoard(env);
    const sock = await server.connect(s.member);
    await sock.subscribe(s.boardId);
    env.db.prepare('DELETE FROM sessions').run();
    sock.send({ t: 'ping' });
    expect(await sock.waitClosed()).toBe(4401);
  });
});

describe('flood protection', () => {
  it('closes a connection that spams messages', async () => {
    const s = await setupBoard(env);
    const sock = await server.connect(s.member);
    for (let i = 0; i < 260; i++) sock.send({ t: 'ping' });
    expect(await sock.waitClosed()).toBe(4429);
  });
});
