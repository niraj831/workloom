import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client, view } from './clientSim';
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

// One by one, we perform EVERY kind of change the API offers. After each single
// change, a watching client must (a) have received an event for it and (b) now show
// exactly what the server shows. A route that forgets to announce its change fails here.
describe('every kind of change is announced to watchers', () => {
  it('keeps a watching client identical to the server after each step', async () => {
    const s = await setupBoard(env);
    const o = s.owner.agent;
    const watcher = new Client(s.viewer, await server.connect(s.viewer), s.boardId);
    await watcher.init();

    let lastSeq = watcher.state.seq;
    let lastEvent: any = null;
    const step = async (name: string, action: () => Promise<{ status: number } | any>, opts: { detail?: boolean } = {}) => {
      const res = await action();
      expect(res.status, `${name}: request failed`).toBeLessThan(300);
      for (let i = 0; i < 100; i++) {
        await watcher.sync();
        if (watcher.state.seq > lastSeq) break;
        await sleep(10);
      }
      expect(watcher.state.seq, `${name}: no live event was sent`).toBeGreaterThan(lastSeq);
      const events = watcher.sock.messages.filter((m) => m.t === 'event');
      lastEvent = events[events.length - 1];
      if (opts.detail) expect(lastEvent.ev.detailChanged, `${name}: should flag a detail change`).toBe(true);
      lastSeq = watcher.state.seq;
      const truth = fromSnapshot((await o.get(`/api/boards/${s.boardId}`)).body);
      expect(view(watcher.state), `${name}: watcher differs from server`).toEqual(view(truth));
      return res;
    };

    // Boards
    await step('rename board', () => o.patch(`/api/boards/${s.boardId}`).send({ name: 'Renamed board' }));
    await step('archive board', () => o.post(`/api/boards/${s.boardId}/archive`));
    await step('restore board', () => o.post(`/api/boards/${s.boardId}/restore`));

    // Lists
    const l1 = (await step('create list', () => o.post(`/api/boards/${s.boardId}/lists`).send({ name: 'Todo' }))).body.id;
    const l2 = (await step('create second list', () => o.post(`/api/boards/${s.boardId}/lists`).send({ name: 'Done' }))).body.id;
    await step('rename list', () => o.patch(`/api/lists/${l1}`).send({ name: 'To do' }));
    await step('move list', () => o.patch(`/api/lists/${l2}/move`).send({ afterId: null }));

    // Cards
    const c1 = (await step('create card', () => o.post(`/api/lists/${l1}/cards`).send({ title: 'One' }))).body.id;
    const c2 = (await step('create second card', () => o.post(`/api/lists/${l1}/cards`).send({ title: 'Two' }))).body.id;
    const rev = (await o.get(`/api/boards/${s.boardId}`)).body.lists.flatMap((l: any) => l.cards).find((c: any) => c.id === c1).rev;
    await step('edit title', () => o.patch(`/api/cards/${c1}`).send({ baseRev: rev, title: 'One!' }));
    await step('edit due date', () => o.patch(`/api/cards/${c1}`).send({ dueAt: 1800000000000 }));
    await step('edit description', () => o.patch(`/api/cards/${c1}`).send({ description: 'Details' }), { detail: true });
    await step('move card within list', () => o.patch(`/api/cards/${c2}/move`).send({ listId: l1, afterId: null }));
    await step('move card to another list', () => o.patch(`/api/cards/${c1}/move`).send({ listId: l2, afterId: null }));

    // Assignees
    await step('assign', () => o.post(`/api/cards/${c1}/assignees`).send({ userId: s.member.id }), { detail: true });
    await step('unassign', () => o.delete(`/api/cards/${c1}/assignees/${s.member.id}`), { detail: true });

    // Labels
    const label = (await step('create label', () => o.post(`/api/boards/${s.boardId}/labels`).send({ name: 'Bug', color: '#ff0000' }))).body.id;
    await step('attach label', () => o.post(`/api/cards/${c1}/labels`).send({ labelId: label }), { detail: true });
    await step('detach label', () => o.delete(`/api/cards/${c1}/labels/${label}`), { detail: true });
    await step('attach label again', () => o.post(`/api/cards/${c1}/labels`).send({ labelId: label }), { detail: true });
    await step('delete label', () => o.delete(`/api/labels/${label}`));

    // Checklist
    const item = (await step('add checklist item', () => o.post(`/api/cards/${c1}/checklist`).send({ text: 'Step' }), { detail: true })).body.id;
    await step('tick checklist item', () => o.patch(`/api/checklist/${item}`).send({ done: true }), { detail: true });
    await step('delete checklist item', () => o.delete(`/api/checklist/${item}`), { detail: true });

    // Comments
    const comment = (await step('add comment', () => s.member.agent.post(`/api/cards/${c1}/comments`).send({ body: 'Hi' }), { detail: true })).body.id;
    await step('delete comment', () => o.delete(`/api/comments/${comment}`), { detail: true });

    // Archive / restore / delete
    await step('archive card', () => o.post(`/api/cards/${c2}/archive`));
    await step('restore card', () => o.post(`/api/cards/${c2}/restore`));
    await step('delete card', () => o.delete(`/api/cards/${c2}`));
    await step('archive list', () => o.post(`/api/lists/${l2}/archive`));
    await step('restore list', () => o.post(`/api/lists/${l2}/restore`));
    await step('delete list', () => o.delete(`/api/lists/${l2}`));
  });
});
