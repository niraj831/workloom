import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeEnv, readBoard, setupBoard, signup, type Env } from './helpers';

let env: Env;
beforeEach(() => {
  env = makeEnv();
});

describe('permissions on boards, lists and cards', () => {
  it('viewers can read everything but change nothing, even with hand-made requests', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const card = await s.mkCard(list, 'Task');
    const v = s.viewer.agent;

    expect((await v.get(`/api/boards/${s.boardId}`)).status).toBe(200);
    expect((await v.get(`/api/cards/${card}`)).status).toBe(200);

    const blocked = [
      v.post(`/api/workspaces/${s.workspaceId}/boards`).send({ name: 'x' }),
      v.patch(`/api/boards/${s.boardId}`).send({ name: 'x' }),
      v.post(`/api/boards/${s.boardId}/archive`),
      v.delete(`/api/boards/${s.boardId}`),
      v.post(`/api/boards/${s.boardId}/lists`).send({ name: 'x' }),
      v.patch(`/api/lists/${list}`).send({ name: 'x' }),
      v.patch(`/api/lists/${list}/move`).send({ afterId: null }),
      v.delete(`/api/lists/${list}`),
      v.post(`/api/lists/${list}/cards`).send({ title: 'x' }),
      v.patch(`/api/cards/${card}`).send({ title: 'x' }),
      v.patch(`/api/cards/${card}/move`).send({ listId: list, afterId: null }),
      v.post(`/api/cards/${card}/archive`),
      v.delete(`/api/cards/${card}`),
      v.post(`/api/cards/${card}/comments`).send({ body: 'x' }),
      v.post(`/api/cards/${card}/checklist`).send({ text: 'x' }),
      v.post(`/api/cards/${card}/assignees`).send({ userId: s.owner.id }),
      v.post(`/api/boards/${s.boardId}/labels`).send({ name: 'x', color: '#ff0000' }),
    ];
    for (const res of await Promise.all(blocked)) expect(res.status).toBe(403);

    // Nothing changed.
    const { summary } = await readBoard(s.owner.agent, s.boardId);
    expect(summary).toEqual({ Todo: ['Task'] });
  });

  it('members can edit content but only admins can delete a board', async () => {
    const s = await setupBoard(env);
    const m = s.member.agent;
    const list = await m.post(`/api/boards/${s.boardId}/lists`).send({ name: 'Mine' });
    expect(list.status).toBe(201);
    const card = await m.post(`/api/lists/${list.body.id}/cards`).send({ title: 'Card' });
    expect(card.status).toBe(201);
    expect((await m.patch(`/api/cards/${card.body.id}`).send({ title: 'Renamed' })).status).toBe(200);
    expect((await m.delete(`/api/boards/${s.boardId}`)).status).toBe(403);
    expect((await s.admin.agent.delete(`/api/boards/${s.boardId}`)).status).toBe(200);
    expect((await s.owner.agent.get(`/api/boards/${s.boardId}`)).status).toBe(404);
  });

  it('outsiders get 404 on every board, list and card (no data leaks)', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const card = await s.mkCard(list, 'Secret task');
    const o = s.outsider.agent;
    const responses = await Promise.all([
      o.get(`/api/boards/${s.boardId}`),
      o.get(`/api/workspaces/${s.workspaceId}/boards`),
      o.get(`/api/cards/${card}`),
      o.patch(`/api/cards/${card}`).send({ title: 'hacked' }),
      o.patch(`/api/cards/${card}/move`).send({ listId: list, afterId: null }),
      o.post(`/api/lists/${list}/cards`).send({ title: 'x' }),
      o.delete(`/api/lists/${list}`),
    ]);
    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain('Secret');
    }
  });

  it('anonymous requests are rejected', async () => {
    const s = await setupBoard(env);
    const res = await request(env.app).get(`/api/boards/${s.boardId}`);
    expect(res.status).toBe(401);
  });

  it('a card cannot be moved into a list on a different board', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const card = await s.mkCard(list, 'Task');
    const other = await s.owner.agent.post(`/api/workspaces/${s.workspaceId}/boards`).send({ name: 'Other' });
    const otherList = await s.owner.agent.post(`/api/boards/${other.body.id}/lists`).send({ name: 'Elsewhere' });
    const res = await s.owner.agent
      .patch(`/api/cards/${card}/move`)
      .send({ listId: otherList.body.id, afterId: null });
    expect(res.status).toBe(404);
  });
});

describe('create, rename, archive, restore and delete', () => {
  it('walks a card through its whole life', async () => {
    const s = await setupBoard(env);
    const o = s.owner.agent;
    const todo = await s.mkList('Todo');
    const a = await s.mkCard(todo, 'A');
    await s.mkCard(todo, 'B');

    expect((await o.patch(`/api/cards/${a}`).send({ title: 'A2' })).status).toBe(200);
    expect((await readBoard(o, s.boardId)).summary).toEqual({ Todo: ['A2', 'B'] });

    await o.post(`/api/cards/${a}/archive`);
    expect((await readBoard(o, s.boardId)).summary).toEqual({ Todo: ['B'] });
    const archive = await o.get(`/api/boards/${s.boardId}/archive`);
    expect(archive.body.cards.map((c: any) => c.title)).toEqual(['A2']);

    // Restoring puts it back exactly where it was.
    await o.post(`/api/cards/${a}/restore`);
    expect((await readBoard(o, s.boardId)).summary).toEqual({ Todo: ['A2', 'B'] });

    await o.delete(`/api/cards/${a}`);
    expect((await readBoard(o, s.boardId)).summary).toEqual({ Todo: ['B'] });
    expect((await o.get(`/api/cards/${a}`)).status).toBe(404);
  });

  it('archiving a list hides its cards, restoring brings them back, deleting removes them', async () => {
    const s = await setupBoard(env);
    const o = s.owner.agent;
    const todo = await s.mkList('Todo');
    const done = await s.mkList('Done');
    const card = await s.mkCard(todo, 'A');
    await s.mkCard(done, 'Z');

    await o.post(`/api/lists/${todo}/archive`);
    expect((await readBoard(o, s.boardId)).summary).toEqual({ Done: ['Z'] });
    await o.post(`/api/lists/${todo}/restore`);
    expect((await readBoard(o, s.boardId)).summary).toEqual({ Todo: ['A'], Done: ['Z'] });

    await o.delete(`/api/lists/${todo}`);
    expect((await readBoard(o, s.boardId)).summary).toEqual({ Done: ['Z'] });
    expect((await o.get(`/api/cards/${card}`)).status).toBe(404);
  });

  it('boards can be renamed, archived, restored and deleted', async () => {
    const s = await setupBoard(env);
    const o = s.owner.agent;
    await o.patch(`/api/boards/${s.boardId}`).send({ name: 'New name' });
    await o.post(`/api/boards/${s.boardId}/archive`);
    const active = await o.get(`/api/workspaces/${s.workspaceId}/boards`);
    const archived = await o.get(`/api/workspaces/${s.workspaceId}/boards?archived=1`);
    expect(active.body).toEqual([]);
    expect(archived.body.map((b: any) => b.name)).toEqual(['New name']);
    await o.post(`/api/boards/${s.boardId}/restore`);
    expect((await o.get(`/api/workspaces/${s.workspaceId}/boards`)).body).toHaveLength(1);
    expect((await o.delete(`/api/boards/${s.boardId}`)).status).toBe(200);
  });

  it('rejects empty titles and unknown ids', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const o = s.owner.agent;
    expect((await o.post(`/api/lists/${list}/cards`).send({ title: '   ' })).status).toBe(400);
    expect((await o.patch(`/api/cards/nope`).send({ title: 'x' })).status).toBe(404);
    expect((await o.get(`/api/boards/nope`)).status).toBe(404);
  });
});

describe('ordering', () => {
  it('moves cards inside a list, between lists, and reorders lists', async () => {
    const s = await setupBoard(env);
    const o = s.owner.agent;
    const todo = await s.mkList('Todo');
    const done = await s.mkList('Done');
    const a = await s.mkCard(todo, 'A');
    const b = await s.mkCard(todo, 'B');
    const c = await s.mkCard(todo, 'C');
    expect((await readBoard(o, s.boardId)).summary.Todo).toEqual(['A', 'B', 'C']);

    // C to the top.
    await o.patch(`/api/cards/${c}/move`).send({ listId: todo, afterId: null });
    expect((await readBoard(o, s.boardId)).summary.Todo).toEqual(['C', 'A', 'B']);
    // A after B.
    await o.patch(`/api/cards/${a}/move`).send({ listId: todo, afterId: b });
    expect((await readBoard(o, s.boardId)).summary.Todo).toEqual(['C', 'B', 'A']);
    // B into the other list.
    await o.patch(`/api/cards/${b}/move`).send({ listId: done, afterId: null });
    expect((await readBoard(o, s.boardId)).summary).toEqual({ Todo: ['C', 'A'], Done: ['B'] });

    // Reorder lists: Done to the front.
    await o.patch(`/api/lists/${done}/move`).send({ afterId: null });
    const names = (await readBoard(o, s.boardId)).raw.lists.map((l: any) => l.name);
    expect(names).toEqual(['Done', 'Todo']);
  });

  it('a stale target gives a clear 409 instead of a wrong order', async () => {
    const s = await setupBoard(env);
    const o = s.owner.agent;
    const todo = await s.mkList('Todo');
    const a = await s.mkCard(todo, 'A');
    const b = await s.mkCard(todo, 'B');
    await o.delete(`/api/cards/${a}`);
    const res = await o.patch(`/api/cards/${b}/move`).send({ listId: todo, afterId: a });
    expect(res.status).toBe(409);
  });

  it('two people inserting after the same card both keep their cards, in one agreed order', async () => {
    const s = await setupBoard(env);
    const todo = await s.mkList('Todo');
    await s.mkCard(todo, 'First');
    await s.mkCard(todo, 'Last');
    const first = (await readBoard(s.owner.agent, s.boardId)).raw.lists[0].cards[0].id;

    const results = await Promise.all([
      s.owner.agent.post(`/api/lists/${todo}/cards`).send({ title: 'From owner', afterId: first }),
      s.admin.agent.post(`/api/lists/${todo}/cards`).send({ title: 'From admin', afterId: first }),
      s.member.agent.post(`/api/lists/${todo}/cards`).send({ title: 'From member', afterId: first }),
    ]);
    for (const r of results) expect(r.status).toBe(201);

    // Everyone sees the same board, no card is lost, and positions are all different.
    const views = await Promise.all(
      [s.owner, s.admin, s.member, s.viewer].map((p) => readBoard(p.agent, s.boardId)),
    );
    for (const v of views) expect(v.summary).toEqual(views[0].summary);
    const cards = views[0].raw.lists[0].cards;
    expect(cards).toHaveLength(5);
    expect(cards[0].title).toBe('First');
    expect(cards[4].title).toBe('Last');
    expect(new Set(cards.map((c: any) => c.position)).size).toBe(5);
  });

  it('two people moving different cards in the same list at the same moment', async () => {
    const s = await setupBoard(env);
    const todo = await s.mkList('Todo');
    const ids: Record<string, string> = {};
    for (const t of ['A', 'B', 'C', 'D', 'E']) ids[t] = await s.mkCard(todo, t);

    const results = await Promise.all([
      s.owner.agent.patch(`/api/cards/${ids.A}/move`).send({ listId: todo, afterId: ids.D }),
      s.member.agent.patch(`/api/cards/${ids.E}/move`).send({ listId: todo, afterId: null }),
      s.admin.agent.patch(`/api/cards/${ids.C}/move`).send({ listId: todo, afterId: ids.D }),
    ]);
    for (const r of results) expect(r.status).toBe(200);

    const views = await Promise.all([s.owner, s.admin, s.member].map((p) => readBoard(p.agent, s.boardId)));
    for (const v of views) expect(v.summary).toEqual(views[0].summary);
    const order = views[0].summary.Todo;
    expect([...order].sort()).toEqual(['A', 'B', 'C', 'D', 'E']); // nothing lost or duplicated
    expect(order[0]).toBe('E');
    expect(new Set(views[0].raw.lists[0].cards.map((c: any) => c.position)).size).toBe(5);
  });

  it('two people moving the SAME card at once: one result, same for everyone', async () => {
    const s = await setupBoard(env);
    const todo = await s.mkList('Todo');
    const done = await s.mkList('Done');
    const a = await s.mkCard(todo, 'A');
    await s.mkCard(todo, 'B');

    await Promise.all([
      s.owner.agent.patch(`/api/cards/${a}/move`).send({ listId: done, afterId: null }),
      s.member.agent.patch(`/api/cards/${a}/move`).send({ listId: todo, afterId: null }),
    ]);
    const views = await Promise.all([s.owner, s.member, s.viewer].map((p) => readBoard(p.agent, s.boardId)));
    for (const v of views) expect(v.summary).toEqual(views[0].summary);
    const all = Object.values(views[0].summary).flat();
    expect(all.filter((t) => t === 'A')).toHaveLength(1); // the card exists exactly once
  });

  it('a long run of random moves keeps every position unique and sorted', async () => {
    const s = await setupBoard(env);
    const todo = await s.mkList('Todo');
    const cardIds: string[] = [];
    for (let i = 0; i < 12; i++) cardIds.push(await s.mkCard(todo, `C${i}`));
    for (let i = 0; i < 150; i++) {
      const mover = cardIds[Math.floor(Math.random() * cardIds.length)];
      const others = cardIds.filter((c) => c !== mover);
      const after = Math.random() < 0.2 ? null : others[Math.floor(Math.random() * others.length)];
      const res = await s.owner.agent.patch(`/api/cards/${mover}/move`).send({ listId: todo, afterId: after });
      expect(res.status).toBe(200);
    }
    const cards = (await readBoard(s.owner.agent, s.boardId)).raw.lists[0].cards;
    expect(cards).toHaveLength(12);
    const positions = cards.map((c: any) => c.position);
    expect(new Set(positions).size).toBe(12);
    expect([...positions].sort()).toEqual(positions);
  });
});

describe('card details', () => {
  it('stores description, due date, assignees, labels, checklist and comments', async () => {
    const s = await setupBoard(env);
    const o = s.owner.agent;
    const todo = await s.mkList('Todo');
    const card = await s.mkCard(todo, 'Task');

    await o.patch(`/api/cards/${card}`).send({ description: '**Bold** plan', dueAt: 1800000000000 });
    expect((await o.post(`/api/cards/${card}/assignees`).send({ userId: s.member.id })).status).toBe(201);
    const label = await o.post(`/api/boards/${s.boardId}/labels`).send({ name: 'Bug', color: '#ff0000' });
    expect((await o.post(`/api/cards/${card}/labels`).send({ labelId: label.body.id })).status).toBe(201);
    const item = await o.post(`/api/cards/${card}/checklist`).send({ text: 'Write tests' });
    await o.patch(`/api/checklist/${item.body.id}`).send({ done: true });
    await s.member.agent.post(`/api/cards/${card}/comments`).send({ body: 'On it' });

    const detail = (await s.viewer.agent.get(`/api/cards/${card}`)).body;
    expect(detail.description).toBe('**Bold** plan');
    expect(detail.dueAt).toBe(1800000000000);
    expect(detail.assignees.map((a: any) => a.name)).toEqual(['Member']);
    expect(detail.labels.map((l: any) => l.name)).toEqual(['Bug']);
    expect(detail.checklist).toEqual([{ id: item.body.id, text: 'Write tests', done: true }]);
    expect(detail.comments.map((c: any) => c.body)).toEqual(['On it']);

    // The board summary carries the counts the UI needs.
    const summary = (await readBoard(o, s.boardId)).raw.lists[0].cards[0];
    expect(summary.assigneeIds).toEqual([s.member.id]);
    expect(summary.checklist).toEqual({ done: 1, total: 1 });
    expect(summary.commentCount).toBe(1);
  });

  it('only workspace members can be assigned, and labels must belong to the same board', async () => {
    const s = await setupBoard(env);
    const o = s.owner.agent;
    const todo = await s.mkList('Todo');
    const card = await s.mkCard(todo, 'Task');
    expect((await o.post(`/api/cards/${card}/assignees`).send({ userId: s.outsider.id })).status).toBe(400);

    const other = await o.post(`/api/workspaces/${s.workspaceId}/boards`).send({ name: 'Other' });
    const foreign = await o.post(`/api/boards/${other.body.id}/labels`).send({ name: 'X', color: '#00ff00' });
    expect((await o.post(`/api/cards/${card}/labels`).send({ labelId: foreign.body.id })).status).toBe(404);
  });

  it('comments can be deleted by their author or an admin, not by other members', async () => {
    const s = await setupBoard(env);
    const todo = await s.mkList('Todo');
    const card = await s.mkCard(todo, 'Task');
    const c1 = await s.member.agent.post(`/api/cards/${card}/comments`).send({ body: 'mine' });
    // A second plain member, to prove other members cannot delete it.
    const second = await signup(env, 'Second');
    const invite = await s.owner.agent.post(`/api/workspaces/${s.workspaceId}/invites`).send({ role: 'member' });
    await second.agent.post(`/api/invites/${invite.body.token}/accept`);

    expect((await second.agent.delete(`/api/comments/${c1.body.id}`)).status).toBe(403);
    expect((await s.admin.agent.delete(`/api/comments/${c1.body.id}`)).status).toBe(200);
    const c2 = await s.member.agent.post(`/api/cards/${card}/comments`).send({ body: 'again' });
    expect((await s.member.agent.delete(`/api/comments/${c2.body.id}`)).status).toBe(200);
  });
});
