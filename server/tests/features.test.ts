import { beforeEach, describe, expect, it } from 'vitest';
import { makeEnv, setupBoard, type Env } from './helpers';

let env: Env;

beforeEach(() => {
  env = makeEnv();
});

describe('activity, undo, search and notifications', () => {
  it('records card history and only allows the actor to undo their latest change', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const card = await s.mkCard(list, 'Before');
    const baseRev = (await s.owner.agent.get(`/api/boards/${s.boardId}`)).body.lists[0].cards[0].rev;

    await s.owner.agent.patch(`/api/cards/${card}`).send({ baseRev, title: 'After' });
    const activity = await s.owner.agent.get(`/api/boards/${s.boardId}/activity`);
    expect(activity.status).toBe(200);
    expect(activity.body.some((row: { action: string }) => row.action === 'create-card')).toBe(true);
    const rename = activity.body.find((row: { action: string }) => row.action === 'rename-card');
    expect(rename).toBeTruthy();

    const cardHistory = await s.owner.agent.get(`/api/cards/${card}/activity`);
    expect(cardHistory.body.some((row: { action: string }) => row.action === 'rename-card')).toBe(true);
    await s.member.agent.post(`/api/boards/${s.boardId}/activity/${rename.id}/undo`).expect(403);

    const undo = await s.owner.agent
      .post(`/api/boards/${s.boardId}/activity/${rename.id}/undo`);
    expect(undo.status).toBe(200);
    expect((await s.owner.agent.get(`/api/cards/${card}`)).body.title).toBe('Before');
  });

  it('refuses to undo a card change after that card has changed again', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const card = await s.mkCard(list, 'Before');
    const baseRev = (await s.owner.agent.get(`/api/cards/${card}`)).body.rev;
    await s.owner.agent.patch(`/api/cards/${card}`).send({ baseRev, title: 'After' }).expect(200);
    const activity = await s.owner.agent.get(`/api/boards/${s.boardId}/activity`);
    const rename = activity.body.find((row: { action: string }) => row.action === 'rename-card');
    const memberRev = (await s.member.agent.get(`/api/cards/${card}`)).body.rev;
    await s.member.agent.patch(`/api/cards/${card}`)
      .send({ baseRev: memberRev, description: 'A later update' }).expect(200);
    await s.owner.agent.post(`/api/boards/${s.boardId}/activity/${rename.id}/undo`).expect(409);
  });

  it('creates and reads assignment notifications', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const card = await s.mkCard(list, 'Task');

    const assigned = await s.owner.agent
      .post(`/api/cards/${card}/assignees`)
      .send({ userId: s.member.id });
    expect(assigned.status).toBe(201);

    const notifications = await s.member.agent.get('/api/notifications');
    expect(notifications.status).toBe(200);
    expect(notifications.body[0].message).toContain('Task');
    expect((await s.member.agent.post(`/api/notifications/${notifications.body[0].id}/read`)).status).toBe(200);
  });

  it('notifies a workspace member mentioned in a comment', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const card = await s.mkCard(list, 'Task');
    await s.owner.agent.post(`/api/cards/${card}/comments`).send({ body: 'Please review this, @Member.' }).expect(201);
    const notifications = await s.member.agent.get('/api/notifications');
    expect(notifications.body.some((n: { message: string }) => n.message.includes('mentioned you'))).toBe(true);
  });

  it('sends each assignee one reminder when a card is due within 24 hours', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const card = await s.mkCard(list, 'Task');
    await s.owner.agent.post(`/api/cards/${card}/assignees`).send({ userId: s.member.id }).expect(201);
    const dueAt = Date.now() + 60 * 60 * 1000;
    const rev = (await s.owner.agent.get(`/api/cards/${card}`)).body.rev;
    await s.owner.agent.patch(`/api/cards/${card}`).send({ baseRev: rev, dueAt }).expect(200);

    expect(env.hub.checkDueNotifications()).toBe(1);
    expect(env.hub.checkDueNotifications()).toBe(0);
    const notifications = await s.member.agent.get('/api/notifications');
    expect(notifications.body.filter((n: { message: string }) => n.message.includes('due within 24 hours'))).toHaveLength(1);
  });
});
