import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listen, makeEnv, setupBoard, type Env } from './helpers';

let env: Env;
let server: Awaited<ReturnType<typeof listen>>;

beforeEach(async () => {
  env = makeEnv();
  server = await listen(env);
});
afterEach(async () => {
  await server.close();
});

describe('backlog and sprint planning', () => {
  it('creates, starts, completes, and deletes sprints with safe issue assignments', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('To do');
    const card = await s.mkCard(list, 'Backlog issue');
    const create = (name: string) => s.owner.agent
      .post(`/api/boards/${s.boardId}/sprints`)
      .send({ name });
    const first = await create('Sprint 1').expect(201);
    const planned = await create('Sprint 2').expect(201);
    expect(first.body).toMatchObject({ name: 'Sprint 1', status: 'planned', goal: '' });
    await s.owner.agent.patch(`/api/boards/${s.boardId}/sprints/${first.body.id}`)
      .send({ name: 'Sprint One', goal: 'Deliver the first slice' }).expect(200);

    await s.owner.agent.patch(`/api/cards/${card}/sprint`)
      .send({ sprintId: first.body.id }).expect(200);
    const snapshot = await s.viewer.agent.get(`/api/boards/${s.boardId}`).expect(200);
    expect(snapshot.body.sprints).toHaveLength(2);
    expect(snapshot.body.sprints.find((sprint: any) => sprint.id === first.body.id))
      .toMatchObject({ name: 'Sprint One', goal: 'Deliver the first slice' });
    expect(snapshot.body.lists[0].cards[0].sprintId).toBe(first.body.id);

    const started = await s.owner.agent.post(`/api/boards/${s.boardId}/sprints/${first.body.id}/start`).expect(200);
    expect(started.body.endsAt - started.body.startsAt).toBe(14 * 24 * 60 * 60 * 1000);
    await s.owner.agent.patch(`/api/boards/${s.boardId}/sprints/${first.body.id}`)
      .send({ goal: 'Too late' }).expect(409);
    await s.owner.agent.post(`/api/boards/${s.boardId}/sprints/${planned.body.id}/start`)
      .expect(409);
    await s.owner.agent.post(`/api/boards/${s.boardId}/sprints/${first.body.id}/complete`).expect(200);
    await s.owner.agent.patch(`/api/cards/${card}/sprint`)
      .send({ sprintId: first.body.id }).expect(409);
    await s.owner.agent.patch(`/api/cards/${card}/sprint`)
      .send({ sprintId: null }).expect(200);

    const plannedCard = await s.mkCard(list, 'Planned issue');
    await s.owner.agent.patch(`/api/cards/${plannedCard}/sprint`)
      .send({ sprintId: planned.body.id }).expect(200);
    await s.owner.agent.delete(`/api/boards/${s.boardId}/sprints/${planned.body.id}`).expect(200);
    const finalSnapshot = await s.viewer.agent.get(`/api/boards/${s.boardId}`).expect(200);
    expect(finalSnapshot.body.sprints).toHaveLength(1);
    expect(finalSnapshot.body.lists[0].cards.find((item: any) => item.id === plannedCard).sprintId)
      .toBeNull();
  });

  it('enforces board membership, sprint state, and sprint board boundaries', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('To do');
    const card = await s.mkCard(list, 'Issue');
    const sprint = await s.owner.agent.post(`/api/boards/${s.boardId}/sprints`)
      .send({ name: 'Planned' }).expect(201);
    await s.viewer.agent.post(`/api/boards/${s.boardId}/sprints`)
      .send({ name: 'Forbidden' }).expect(403);

    const other = await setupBoard(env, 'Other');
    const otherSprint = await other.owner.agent.post(`/api/boards/${other.boardId}/sprints`)
      .send({ name: 'Other board sprint' }).expect(201);
    await s.owner.agent.patch(`/api/cards/${card}/sprint`)
      .send({ sprintId: otherSprint.body.id }).expect(404);

    await s.owner.agent.post(`/api/boards/${s.boardId}/sprints/${sprint.body.id}/complete`)
      .expect(409);
    await s.owner.agent.delete(`/api/boards/${s.boardId}/sprints/${sprint.body.id}`)
      .expect(200);
    await s.owner.agent.post(`/api/boards/${s.boardId}/sprints/${sprint.body.id}/start`)
      .expect(404);
  });

  it('announces sprint planning and issue assignment over the live board socket', async () => {
    const s = await setupBoard(env);
    const list = await s.mkList('To do');
    const card = await s.mkCard(list, 'Live issue');
    const watcher = await server.connect(s.viewer);
    const subscription = await watcher.subscribe(s.boardId);

    const sprint = await s.owner.agent.post(`/api/boards/${s.boardId}/sprints`)
      .send({ name: 'Live sprint' }).expect(201);
    const sprintEvent = await watcher.waitFor((message) =>
      message.t === 'event' && message.seq === subscription.seq + 1,
    );
    expect(sprintEvent.ev.type).toBe('resync');

    await s.member.agent.patch(`/api/cards/${card}/sprint`)
      .send({ sprintId: sprint.body.id }).expect(200);
    const cardEvent = await watcher.waitFor((message) =>
      message.t === 'event' && message.ev.entity === 'card' && message.ev.id === card,
    );
    expect(cardEvent.ev.data.sprintId).toBe(sprint.body.id);
  });
});
