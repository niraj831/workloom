import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listen, makeEnv, readBoard, setupBoard, sleep, type Env } from './helpers';

let env: Env;
let server: Awaited<ReturnType<typeof listen>>;

beforeEach(async () => {
  env = makeEnv();
  server = await listen(env);
});
afterEach(async () => {
  await server.close();
});

async function cardWithWatchers() {
  const s = await setupBoard(env);
  const list = await s.mkList('Todo');
  const card = await s.mkCard(list, 'Original');
  const watchers = [];
  for (const p of [s.owner, s.admin, s.member, s.viewer]) {
    const sock = await server.connect(p);
    await sock.subscribe(s.boardId);
    watchers.push(sock);
  }
  const detail = (await s.owner.agent.get(`/api/cards/${card}`)).body;
  return { s, list, card, rev: detail.updatedAt && (await s.owner.agent.get(`/api/boards/${s.boardId}`)).body.lists[0].cards[0].rev, watchers };
}

// The title every watcher ends up with after the dust settles.
const finalTitles = (watchers: Awaited<ReturnType<typeof cardWithWatchers>>['watchers'], cardId: string) =>
  watchers.map((w) => {
    const last = w.events('upsert').filter((e) => e.ev.id === cardId).pop();
    return last?.ev.data.title;
  });

describe('two people editing the same card at the same moment', () => {
  it('stores issue metadata and broadcasts it to every board watcher', async () => {
    const { s, card, rev, watchers } = await cardWithWatchers();
    const initial = await s.owner.agent.get(`/api/cards/${card}`);
    expect(initial.body).toMatchObject({
      issueType: 'task',
      priority: 'medium',
      storyPoints: null,
    });

    const update = await s.member.agent.patch(`/api/cards/${card}`).send({
      baseRev: rev,
      issueType: 'bug',
      priority: 'high',
      storyPoints: 5,
    });
    expect(update.body.applied).toEqual(['issueType', 'priority', 'storyPoints']);
    expect(update.body.conflicts).toEqual([]);

    const detail = (await s.viewer.agent.get(`/api/cards/${card}`)).body;
    expect(detail).toMatchObject({ issueType: 'bug', priority: 'high', storyPoints: 5 });
    await Promise.all(watchers.map((watcher) =>
      watcher.waitFor((message) => message.t === 'event' && message.ev.entity === 'card' && message.ev.id === card),
    ));
    for (const watcher of watchers) {
      const event = watcher.events('upsert').filter((item) => item.ev.id === card).pop();
      expect(event?.ev.data).toMatchObject({ issueType: 'bug', priority: 'high', storyPoints: 5 });
    }

    const summary = (await s.owner.agent.get(`/api/boards/${s.boardId}`)).body;
    expect(summary.lists.flatMap((list: any) => list.cards).find((item: any) => item.id === card))
      .toMatchObject({ issueType: 'bug', priority: 'high', storyPoints: 5 });
  });

  it('merges concurrent metadata changes but rejects a stale edit to the same field', async () => {
    const { s, card, rev } = await cardWithWatchers();
    const [typeEdit, priorityEdit] = await Promise.all([
      s.owner.agent.patch(`/api/cards/${card}`).send({ baseRev: rev, issueType: 'story' }),
      s.member.agent.patch(`/api/cards/${card}`).send({ baseRev: rev, priority: 'highest' }),
    ]);
    expect(typeEdit.body.conflicts).toEqual([]);
    expect(priorityEdit.body.conflicts).toEqual([]);

    const stale = await s.admin.agent.patch(`/api/cards/${card}`)
      .send({ baseRev: rev, issueType: 'bug' });
    expect(stale.body.conflicts).toEqual([{ field: 'issueType', current: 'story' }]);
    expect((await s.viewer.agent.get(`/api/cards/${card}`)).body)
      .toMatchObject({ issueType: 'story', priority: 'highest' });

    expect((await s.owner.agent.patch(`/api/cards/${card}`)
      .send({ baseRev: stale.body.rev, issueType: 'unknown' })).status).toBe(400);
    expect((await s.owner.agent.patch(`/api/cards/${card}`)
      .send({ baseRev: stale.body.rev, storyPoints: 101 })).status).toBe(400);
  });

  it('editing the SAME field: exactly one wins, the other is told and gets the current value back', async () => {
    const { s, card, rev, watchers } = await cardWithWatchers();
    const [a, b] = await Promise.all([
      s.owner.agent.patch(`/api/cards/${card}`).send({ baseRev: rev, title: 'Alice title' }),
      s.member.agent.patch(`/api/cards/${card}`).send({ baseRev: rev, title: 'Bob title' }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const results = [a.body, b.body];
    const winners = results.filter((r) => r.applied.includes('title'));
    const losers = results.filter((r) => r.conflicts.length > 0);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);

    // The loser is NOT silently overwritten or lost: they are told the field and its current value.
    const winningTitle = a.body.applied.includes('title') ? 'Alice title' : 'Bob title';
    expect(losers[0].conflicts).toEqual([{ field: 'title', current: winningTitle }]);

    // Everyone, including both editors, ends with the same title and the same card.
    await sleep(100);
    expect(finalTitles(watchers, card)).toEqual(Array(4).fill(winningTitle));
    const detail = await s.viewer.agent.get(`/api/cards/${card}`);
    expect(detail.body.title).toBe(winningTitle);
  });

  it('editing DIFFERENT fields: both changes are kept', async () => {
    const { s, card, rev, watchers } = await cardWithWatchers();
    const [a, b, c] = await Promise.all([
      s.owner.agent.patch(`/api/cards/${card}`).send({ baseRev: rev, title: 'New title' }),
      s.member.agent.patch(`/api/cards/${card}`).send({ baseRev: rev, dueAt: 1800000000000 }),
      s.admin.agent.patch(`/api/cards/${card}`).send({ baseRev: rev, description: 'New description' }),
    ]);
    for (const r of [a, b, c]) expect(r.body.conflicts).toEqual([]);
    await sleep(100);
    const detail = (await s.viewer.agent.get(`/api/cards/${card}`)).body;
    expect(detail).toMatchObject({ title: 'New title', dueAt: 1800000000000, description: 'New description' });
    // Watchers converge on the same summary.
    const last = watchers.map((w) => w.events('upsert').filter((e) => e.ev.id === card).pop().ev.data);
    for (const d of last) expect(d).toMatchObject({ title: 'New title', dueAt: 1800000000000, rev: 4 });
  });

  it('a conflict on one field does not block the other fields in the same request', async () => {
    const { s, card, rev } = await cardWithWatchers();
    await s.owner.agent.patch(`/api/cards/${card}`).send({ baseRev: rev, title: 'Alice title' });
    const res = await s.member.agent
      .patch(`/api/cards/${card}`)
      .send({ baseRev: rev, title: 'Bob title', dueAt: 1800000000000 });
    expect(res.body.applied).toEqual(['dueAt']);
    expect(res.body.conflicts).toEqual([{ field: 'title', current: 'Alice title' }]);
    const detail = (await s.owner.agent.get(`/api/cards/${card}`)).body;
    expect(detail.title).toBe('Alice title');
    expect(detail.dueAt).toBe(1800000000000);
  });

  it('after seeing the latest revision, a person can edit again without conflict', async () => {
    const { s, card, rev } = await cardWithWatchers();
    const first = await s.owner.agent.patch(`/api/cards/${card}`).send({ baseRev: rev, title: 'One' });
    const second = await s.owner.agent.patch(`/api/cards/${card}`).send({ baseRev: first.body.rev, title: 'Two' });
    expect(second.body.conflicts).toEqual([]);
    // A stale revision on the same field conflicts, even for the same person.
    const stale = await s.owner.agent.patch(`/api/cards/${card}`).send({ baseRev: rev, title: 'Three' });
    expect(stale.body.conflicts).toEqual([{ field: 'title', current: 'Two' }]);
  });

  it('two people editing the description at once: the loser gets the winning text back', async () => {
    const { s, card, rev } = await cardWithWatchers();
    const [a, b] = await Promise.all([
      s.owner.agent.patch(`/api/cards/${card}`).send({ baseRev: rev, description: 'Alice wrote this' }),
      s.member.agent.patch(`/api/cards/${card}`).send({ baseRev: rev, description: 'Bob wrote this' }),
    ]);
    const loser = [a, b].find((r) => r.body.conflicts.length > 0)!;
    const final = (await s.viewer.agent.get(`/api/cards/${card}`)).body.description;
    expect(loser.body.conflicts[0]).toEqual({ field: 'description', current: final });
    expect(['Alice wrote this', 'Bob wrote this']).toContain(final);
  });

  it('editing while someone else moves the card: both succeed, nothing is lost', async () => {
    const { s, list, card, rev, watchers } = await cardWithWatchers();
    const other = await s.owner.agent.post(`/api/boards/${s.boardId}/lists`).send({ name: 'Done' });
    const [edit, move] = await Promise.all([
      s.owner.agent.patch(`/api/cards/${card}`).send({ baseRev: rev, title: 'Renamed' }),
      s.member.agent.patch(`/api/cards/${card}/move`).send({ listId: other.body.id, afterId: null }),
    ]);
    expect(edit.body.conflicts).toEqual([]);
    expect(move.status).toBe(200);
    await sleep(100);
    const { summary } = await readBoard(s.viewer.agent, s.boardId);
    expect(summary).toEqual({ Todo: [], Done: ['Renamed'] });
    expect(list).toBeTruthy();
    expect(finalTitles(watchers, card)).toEqual(Array(4).fill('Renamed'));
  });

  it('editing a card that was deleted meanwhile gives a clear 404', async () => {
    const { s, card, rev } = await cardWithWatchers();
    await s.admin.agent.delete(`/api/cards/${card}`);
    const res = await s.member.agent.patch(`/api/cards/${card}`).send({ baseRev: rev, title: 'Too late' });
    expect(res.status).toBe(404);
  });

  it('rejects an empty edit', async () => {
    const { s, card, rev } = await cardWithWatchers();
    expect((await s.owner.agent.patch(`/api/cards/${card}`).send({ baseRev: rev })).status).toBe(400);
  });
});
