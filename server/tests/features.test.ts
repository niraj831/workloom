import { beforeEach, describe, expect, it } from 'vitest';
import { makeEnv, setupBoard, type Env } from './helpers';

let env: Env;

beforeEach(() => {
  env = makeEnv();
});

describe('activity, undo, search and notifications', () => {
  it('records card renames and allows a member to undo them', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('Todo');
    const card = await s.mkCard(list, 'Before');
    const detail = await s.owner.agent.get(`/api/cards/${card}`);
    const baseRev = (await s.owner.agent.get(`/api/boards/${s.boardId}`)).body.lists[0].cards[0].rev;

    await s.owner.agent.patch(`/api/cards/${card}`).send({ baseRev, title: 'After' });
    const activity = await s.owner.agent.get(`/api/boards/${s.boardId}/activity`);
    expect(activity.status).toBe(200);
    expect(activity.body.some((row: { action: string }) => row.action === 'create-card')).toBe(true);
    const rename = activity.body.find((row: { action: string }) => row.action === 'rename-card');
    expect(rename).toBeTruthy();

    const undo = await s.member.agent
      .post(`/api/boards/${s.boardId}/activity/${rename.id}/undo`);
    expect(undo.status).toBe(200);
    expect((await s.owner.agent.get(`/api/cards/${card}`)).body.title).toBe('Before');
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
});
