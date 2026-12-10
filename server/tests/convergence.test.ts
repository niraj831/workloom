import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fromSnapshot } from '../src/shared/boardState';
import { Client, rng, view } from './clientSim';
import { listen, makeEnv, setupBoard, signup, sleep, type Env, type Person } from './helpers';

let env: Env;
let server: Awaited<ReturnType<typeof listen>>;
beforeEach(async () => {
  env = makeEnv();
  server = await listen(env);
});
afterEach(async () => {
  await server.close();
});

describe.each([1, 2, 3])('many people changing one board at once (seed %i)', (seed) => {
  it('every client ends with exactly the same board as the server', async () => {
    const random = rng(seed * 7919);
    const pick = <T,>(items: T[]): T => items[Math.floor(random() * items.length)];

    const s = await setupBoard(env);
    const extra = [];
    for (const name of ['Erin', 'Frank']) {
      const person = await signup(env, name);
      const invite = await s.owner.agent.post(`/api/workspaces/${s.workspaceId}/invites`).send({ role: 'member' });
      await person.agent.post(`/api/invites/${invite.body.token}/accept`);
      extra.push(person);
    }
    const everyone = [s.owner, s.admin, s.member, s.viewer, ...extra];
    const writers = [s.owner, s.admin, s.member, ...extra]; // the viewer only watches

    // Some starting content.
    const l1 = await s.mkList('Todo');
    const l2 = await s.mkList('Doing');
    for (const t of ['A', 'B', 'C']) await s.mkCard(l1, t);
    await s.mkCard(l2, 'D');

    const clients: Client[] = [];
    for (const p of everyone) {
      const c = new Client(p, await server.connect(p), s.boardId);
      await c.init();
      clients.push(c);
    }

    const checklistItems: string[] = [];
    const comments: string[] = [];
    let succeeded = 0;
    const base = `/api`;

    const randomOp = async (actor: Person, pools: any) => {
      const a = actor.agent;
      const { lists, cards, labels, archivedLists, archivedCards } = pools;
      const roll = random();
      let res;
      if (roll < 0.14 && lists.length) res = a.post(`${base}/lists/${pick<any>(lists).id}/cards`).send({ title: `New ${Math.floor(random() * 1000)}`, ...(random() < 0.5 && cards.length ? { afterId: pick<any>(cards).id } : {}) });
      else if (roll < 0.34 && cards.length && lists.length) res = a.patch(`${base}/cards/${pick<any>(cards).id}/move`).send({ listId: pick<any>(lists).id, afterId: random() < 0.25 ? null : pick<any>(cards).id });
      else if (roll < 0.42 && cards.length) res = a.patch(`${base}/cards/${pick<any>(cards).id}`).send({ title: `Renamed ${Math.floor(random() * 1000)}` });
      else if (roll < 0.46 && cards.length) res = a.post(`${base}/cards/${pick<any>(cards).id}/archive`);
      else if (roll < 0.50 && archivedCards.length) res = a.post(`${base}/cards/${pick<any>(archivedCards).id}/restore`);
      else if (roll < 0.53 && cards.length) res = a.delete(`${base}/cards/${pick<any>(cards).id}`);
      else if (roll < 0.57) res = a.post(`${base}/boards/${s.boardId}/lists`).send({ name: `List ${Math.floor(random() * 1000)}` });
      else if (roll < 0.62 && lists.length) res = a.patch(`${base}/lists/${pick<any>(lists).id}/move`).send({ afterId: random() < 0.3 ? null : pick<any>(lists).id });
      else if (roll < 0.65 && lists.length) res = a.patch(`${base}/lists/${pick<any>(lists).id}`).send({ name: `Renamed list ${Math.floor(random() * 1000)}` });
      else if (roll < 0.67 && lists.length > 2) res = a.post(`${base}/lists/${pick<any>(lists).id}/archive`);
      else if (roll < 0.69 && archivedLists.length) res = a.post(`${base}/lists/${pick<any>(archivedLists).id}/restore`);
      else if (roll < 0.70 && lists.length > 2) res = a.delete(`${base}/lists/${pick<any>(lists).id}`);
      else if (roll < 0.75 && cards.length) res = a.post(`${base}/cards/${pick<any>(cards).id}/assignees`).send({ userId: pick(everyone).id });
      else if (roll < 0.77 && cards.length) res = a.delete(`${base}/cards/${pick<any>(cards).id}/assignees/${pick(everyone).id}`);
      else if (roll < 0.80) res = a.post(`${base}/boards/${s.boardId}/labels`).send({ name: `Label ${Math.floor(random() * 100)}`, color: '#aa00ff' });
      else if (roll < 0.84 && cards.length && labels.length) res = a.post(`${base}/cards/${pick<any>(cards).id}/labels`).send({ labelId: pick<any>(labels).id });
      else if (roll < 0.86 && cards.length && labels.length) res = a.delete(`${base}/cards/${pick<any>(cards).id}/labels/${pick<any>(labels).id}`);
      else if (roll < 0.87 && labels.length) res = a.delete(`${base}/labels/${pick<any>(labels).id}`);
      else if (roll < 0.91 && cards.length) {
        res = a.post(`${base}/cards/${pick<any>(cards).id}/checklist`).send({ text: 'step' });
        res.then((r: any) => r.status === 201 && checklistItems.push(r.body.id));
      } else if (roll < 0.93 && checklistItems.length) res = a.patch(`${base}/checklist/${pick(checklistItems)}`).send({ done: random() < 0.5 });
      else if (roll < 0.94 && checklistItems.length) res = a.delete(`${base}/checklist/${pick(checklistItems)}`);
      else if (roll < 0.97 && cards.length) {
        res = a.post(`${base}/cards/${pick<any>(cards).id}/comments`).send({ body: 'hello' });
        res.then((r: any) => r.status === 201 && comments.push(r.body.id));
      } else if (roll < 0.98 && comments.length) res = a.delete(`${base}/comments/${pick(comments)}`);
      else if (roll < 0.99) res = a.patch(`${base}/boards/${s.boardId}`).send({ name: `Board ${Math.floor(random() * 100)}` });
      else res = a.post(`${base}/lists/${pick<any>(lists.length ? lists : [{ id: l1 }]).id}/cards`).send({ title: 'extra' });
      const r = await res;
      if (r.status < 300) succeeded++;
    };

    // 25 waves; in each wave 8 changes from different people run at the same moment.
    for (let wave = 0; wave < 25; wave++) {
      const snap = (await s.owner.agent.get(`${base}/boards/${s.boardId}`)).body;
      const archive = (await s.owner.agent.get(`${base}/boards/${s.boardId}/archive`)).body;
      const pools = {
        lists: snap.lists,
        cards: snap.lists.flatMap((l: any) => l.cards),
        labels: snap.labels,
        archivedLists: archive.lists,
        archivedCards: archive.cards,
      };
      await Promise.all(Array.from({ length: 8 }, () => randomOp(pick(writers), pools)));
      await Promise.all(clients.map((c) => c.sync())); // clients keep up as they go
    }
    expect(succeeded).toBeGreaterThan(80); // the test really did change a lot

    // Let every client catch up, then compare.
    const server_ = (await s.owner.agent.get(`${base}/boards/${s.boardId}`)).body;
    for (let i = 0; i < 100; i++) {
      await Promise.all(clients.map((c) => c.sync()));
      if (clients.every((c) => c.state.seq === server_.seq)) break;
      await sleep(20);
    }
    const truth = view(fromSnapshot(server_));
    for (const c of clients) {
      expect(c.state.seq).toBe(server_.seq);
      expect(view(c.state), `client of ${c.person.id} differs from the server`).toEqual(truth);
    }
    // And a brand-new tab joining now also sees the same thing.
    const late = new Client(s.viewer, await server.connect(s.viewer), s.boardId);
    await late.init();
    expect(view(late.state)).toEqual(truth);
  }, 30_000);
});
