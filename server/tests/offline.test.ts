import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fromSnapshot } from '../src/shared/boardState';
import { listen, makeEnv, setupBoard, sleep, type Env } from './helpers';

let env: Env;
let server: Awaited<ReturnType<typeof listen>>;

beforeEach(async () => {
  env = makeEnv();
  server = await listen(env);
});

afterEach(async () => {
  await server.close();
});

describe('offline replay and reconnect resync', () => {
  it('replays ordered mutations after disconnect and reconnects to the same snapshot', async () => {
    const s = await setupBoard(env);
    const todo = await s.mkList('Todo');
    const done = await s.mkList('Done');
    const original = await s.mkCard(todo, 'Offline original');

    const disconnected = await server.connect(s.member);
    disconnected.ws.terminate();
    await disconnected.waitClosed();

    const queue: Array<() => Promise<any>> = [];
    queue.push(() => s.member.agent.patch(`/api/cards/${original}`).send({
      baseRev: 1,
      title: 'Offline renamed',
    }));
    queue.push(() => s.member.agent.post(`/api/cards/${original}/comments`).send({
      body: 'Queued while offline',
    }));
    queue.push(() => s.member.agent.patch(`/api/cards/${original}/move`).send({
      listId: done,
      afterId: null,
    }));

    const replayed = [];
    for (const operation of queue) replayed.push(await operation());
    expect(replayed.map((response) => response.status)).toEqual([200, 201, 200]);

    const reconnected = await server.connect(s.member);
    const subscribed = await reconnected.subscribe(s.boardId);
    const snapshot = (await s.member.agent.get(`/api/boards/${s.boardId}`)).body;
    expect(snapshot.seq).toBe(subscribed.seq);
    expect(fromSnapshot(snapshot).board.deleted).not.toBe(true);
    expect(
      snapshot.lists.find((list: any) => list.id === done).cards
        .find((card: any) => card.id === original),
    ).toMatchObject({ title: 'Offline renamed' });

    const liveCard = await s.owner.agent.post(`/api/lists/${todo}/cards`).send({
      title: 'After reconnect',
    });
    expect(liveCard.status).toBe(201);
    await reconnected.waitFor((message) =>
      message.t === 'event' &&
      message.seq === subscribed.seq + 1 &&
      message.ev.entity === 'card',
    );

    await sleep(50);
    const truth = (await s.viewer.agent.get(`/api/boards/${s.boardId}`)).body;
    expect(truth.seq).toBe(subscribed.seq + 1);
  }, 10_000);
});
