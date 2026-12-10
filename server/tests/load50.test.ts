import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listen, makeEnv, setupBoard, signup, type Env } from './helpers';

describe('50-user same-board load', () => {
  let env: Env;
  let server: Awaited<ReturnType<typeof listen>>;

  beforeAll(async () => {
    env = makeEnv();
    server = await listen(env);
  });

  afterAll(async () => {
    await server.close();
  });

  it('connects 50 users and converges one board under concurrent writes', async () => {
    const setup = await setupBoard(env);
    const list = await setup.mkList('Load');
    const card = await setup.mkCard(list, 'Shared');
    const users = [setup.owner];

    for (let i = 1; i <= 49; i++) {
      const person = await signup(env, `LoadUser${i}`);
      const invite = await setup.owner.agent
        .post(`/api/workspaces/${setup.workspaceId}/invites`)
        .send({ role: 'member' });
      expect(invite.status).toBe(201);
      await person.agent.post(`/api/invites/${invite.body.token}/accept`);
      users.push(person);
    }

    const sockets = await Promise.all(users.map((person) => server.connect(person)));
    await Promise.all(sockets.map(async (socket) => {
      socket.send({ t: 'subscribe', boardId: setup.boardId });
      await socket.waitFor((message) => message.t === 'subscribed' && message.boardId === setup.boardId);
    }));

    const started = performance.now();
    const writes = await Promise.all(users.map((person, i) =>
      person.agent.patch(`/api/cards/${card}`).send({
        baseRev: 1,
        title: `Shared ${i}`,
        dueAt: i,
      }),
    ));
    const elapsedMs = performance.now() - started;
    const successes = writes.filter((response) => response.status < 300).length;
    const conflicts = writes.filter((response) => response.status === 200 && response.body.conflicts.length > 0).length;

    await new Promise((resolve) => setTimeout(resolve, 250));
    const snapshot = await setup.owner.agent.get(`/api/boards/${setup.boardId}`);
    expect(snapshot.status).toBe(200);

    const finalEventCount = sockets.reduce(
      (total, socket) => total + socket.messages.filter((message) => message.t === 'event').length,
      0,
    );

    console.log(JSON.stringify({
      users: users.length,
      wallClockMs: Math.round(elapsedMs),
      successfulResponses: successes,
      sameFieldConflicts: conflicts,
      eventMessagesSeenAcrossSockets: finalEventCount,
      finalCardTitle: snapshot.body.lists[0].cards[0].title,
      finalCardRev: snapshot.body.lists[0].cards[0].rev,
    }, null, 2));

    expect(users).toHaveLength(50);
    expect(sockets).toHaveLength(50);
    expect(successes).toBeGreaterThanOrEqual(1);
    expect(snapshot.body.lists.flatMap((list: any) => list.cards)).toHaveLength(1);
  }, 120_000);
});
