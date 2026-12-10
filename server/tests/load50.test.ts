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
    const todo = await setup.mkList('Load');
    const done = await setup.mkList('Done');
    const shared = await setup.mkCard(todo, 'Shared');
    await setup.mkCard(todo, 'Movable');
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
    const writes = await Promise.all(users.map((person, i) => {
      if (i % 3 === 0) {
        return person.agent.patch(`/api/cards/${shared}`).send({
          baseRev: 1,
          title: `Shared ${i}`,
          dueAt: i,
        });
      }
      if (i % 3 === 1) {
        return person.agent.patch(`/api/cards/${shared}/move`).send({
          listId: i % 6 === 1 ? todo : done,
          afterId: null,
        });
      }
      return person.agent.post(`/api/lists/${todo}/cards`).send({
        title: `Concurrent ${i}`,
      });
    }));
    const elapsedMs = performance.now() - started;
    const successes = writes.filter((response) => response.status < 300).length;
    const sameFieldConflicts = writes.filter((response) =>
      response.status === 200 &&
      Array.isArray(response.body.conflicts) &&
      response.body.conflicts.length > 0,
    ).length;

    await new Promise((resolve) => setTimeout(resolve, 250));
    const snapshots = await Promise.all(users.map((person) =>
      person.agent.get(`/api/boards/${setup.boardId}`),
    ));
    for (const snapshot of snapshots) expect(snapshot.status).toBe(200);

    const canonical = (body: any) => JSON.stringify({
      seq: body.seq,
      board: body.board,
      lists: body.lists,
      labels: body.labels,
    });
    const truths = snapshots.map((snapshot) => canonical(snapshot.body));
    expect(new Set(truths).size).toBe(1);

    const finalEventCount = sockets.reduce(
      (total, socket) => total + socket.messages.filter((message) => message.t === 'event').length,
      0,
    );
    const snapshot = snapshots[0];
    const finalCard = snapshot.body.lists
      .flatMap((list: any) => list.cards)
      .find((card: any) => card.id === shared);

    console.log(JSON.stringify({
      users: users.length,
      wallClockMs: Math.round(elapsedMs),
      successfulResponses: successes,
      sameFieldConflicts,
      eventMessagesSeenAcrossSockets: finalEventCount,
      identicalSnapshotCount: truths.filter((truth) => truth === truths[0]).length,
      finalCardTitle: finalCard.title,
      finalCardRev: finalCard.rev,
      finalCardListId: finalCard.listId,
    }, null, 2));

    expect(users).toHaveLength(50);
    expect(sockets).toHaveLength(50);
    expect(successes).toBe(50);
    expect(sameFieldConflicts).toBeGreaterThanOrEqual(1);
    expect(truths.filter((truth) => truth === truths[0])).toHaveLength(50);
    expect(snapshot.body.lists.flatMap((list: any) => list.cards).length).toBe(18);
  }, 120_000);
});
