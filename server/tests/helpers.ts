import request from 'supertest';
import { expect } from 'vitest';
import { createApp } from '../src/app';
import { openDb } from '../src/db';

export type Agent = ReturnType<typeof request.agent>;
export type Person = { agent: Agent; id: string; email: string };

// A brand-new empty in-memory database and app, for one test.
export function makeEnv() {
  const db = openDb(':memory:');
  return { db, app: createApp(db) };
}
export type Env = ReturnType<typeof makeEnv>;

export async function signup(env: Env, name: string): Promise<Person> {
  const agent = request.agent(env.app); // an agent remembers cookies, like a browser tab
  const email = `${name.toLowerCase()}@test.com`;
  const res = await agent.post('/api/auth/signup').send({ email, name, password: 'password123' });
  expect(res.status).toBe(201);
  return { agent, id: res.body.id, email };
}

// A workspace with one person in every role, plus an outsider who belongs to nothing.
export async function setupWorkspace(env: Env) {
  const owner = await signup(env, 'Owner');
  const ws = await owner.agent.post('/api/workspaces').send({ name: 'Acme' });
  const workspaceId: string = ws.body.id;

  const join = async (name: string, role: 'admin' | 'member' | 'viewer') => {
    const person = await signup(env, name);
    const invite = await owner.agent.post(`/api/workspaces/${workspaceId}/invites`).send({ role });
    expect(invite.status).toBe(201);
    const accepted = await person.agent.post(`/api/invites/${invite.body.token}/accept`);
    expect(accepted.status).toBe(200);
    return person;
  };

  const admin = await join('Admin', 'admin');
  const member = await join('Member', 'member');
  const viewer = await join('Viewer', 'viewer');
  const outsider = await signup(env, 'Outsider');
  return { owner, admin, member, viewer, outsider, workspaceId };
}

// A board with two lists and a few cards, created by the owner.
export async function setupBoard(env: Env) {
  const s = await setupWorkspace(env);
  const board = await s.owner.agent.post(`/api/workspaces/${s.workspaceId}/boards`).send({ name: 'Roadmap' });
  expect(board.status).toBe(201);
  const boardId: string = board.body.id;
  const mkList = async (name: string) =>
    (await s.owner.agent.post(`/api/boards/${boardId}/lists`).send({ name })).body.id as string;
  const mkCard = async (listId: string, title: string) =>
    (await s.owner.agent.post(`/api/lists/${listId}/cards`).send({ title })).body.id as string;
  return { ...s, boardId, mkList, mkCard };
}

// Reads a board back as { listName: [card titles in order] }, the way a user would see it.
export async function readBoard(agent: Agent, boardId: string) {
  const res = await agent.get(`/api/boards/${boardId}`);
  expect(res.status).toBe(200);
  const out: Record<string, string[]> = {};
  for (const list of res.body.lists) out[list.name] = list.cards.map((c: any) => c.title);
  return { summary: out, raw: res.body };
}
