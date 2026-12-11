import http from 'node:http';
import request from 'supertest';
import { expect } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app';
import { openDb } from '../src/db';
import type { InviteEmailSender } from '../src/invite-email';
import { Hub } from '../src/realtime';

export type Agent = ReturnType<typeof request.agent>;
export type Person = { agent: Agent; id: string; email: string; name: string; cookie: string };

// A brand-new empty in-memory database and app, for one test.
export function makeEnv(inviteEmailSender?: InviteEmailSender) {
  const db = openDb(':memory:');
  const hub = new Hub(db);
  return { db, hub, app: createApp(db, hub, inviteEmailSender) };
}
export type Env = ReturnType<typeof makeEnv>;

// Starts a real HTTP + WebSocket server on a free port (for live-connection tests).
export async function listen(env: Env) {
  const server = http.createServer(env.app);
  env.hub.attach(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const sockets: TestSocket[] = [];
  return {
    port,
    async connect(person: Person, origin?: string) {
      const sock = await TestSocket.connect(port, person.cookie, origin);
      sockets.push(sock);
      return sock;
    },
    async close() {
      for (const s of sockets) s.ws.terminate();
      env.hub.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

// A small WebSocket client for tests: remembers every message it receives.
export class TestSocket {
  messages: any[] = [];
  closeCode: number | null = null;
  constructor(public ws: WebSocket) {
    ws.on('message', (data) => this.messages.push(JSON.parse(data.toString())));
    ws.on('close', (code) => (this.closeCode = code));
  }

  static connect(port: number, cookie: string | null, origin?: string): Promise<TestSocket> {
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = {};
      if (cookie) headers.Cookie = cookie;
      if (origin) headers.Origin = origin;
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
      const sock = new TestSocket(ws);
      ws.on('open', () => resolve(sock));
      ws.on('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
      ws.on('error', () => {}); // rejection is handled above
    });
  }

  send(message: unknown) {
    this.ws.send(typeof message === 'string' ? message : JSON.stringify(message));
  }

  async waitFor<T = any>(predicate: (m: any) => boolean, ms = 2000): Promise<T> {
    const start = Date.now();
    while (Date.now() - start < ms) {
      const found = this.messages.find(predicate);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`Timed out waiting for a message. Received: ${JSON.stringify(this.messages).slice(0, 600)}`);
  }

  async waitClosed(ms = 2000): Promise<number> {
    const start = Date.now();
    while (Date.now() - start < ms) {
      if (this.closeCode !== null) return this.closeCode;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('Socket was not closed');
  }

  // Subscribes and waits for the server's answer.
  async subscribe(boardId: string) {
    this.send({ t: 'subscribe', boardId });
    return this.waitFor((m) => (m.t === 'subscribed' || m.t === 'error') && m.boardId === boardId);
  }

  events(type?: string) {
    return this.messages.filter((m) => m.t === 'event' && (!type || m.ev.type === type));
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function signup(env: Env, name: string): Promise<Person> {
  const agent = request.agent(env.app); // an agent remembers cookies, like a browser tab
  const email = `${name.toLowerCase()}@test.com`;
  const res = await agent.post('/api/auth/signup').send({ email, name, password: 'password123' });
  expect(res.status).toBe(201);
  const cookie = String(res.headers['set-cookie'][0]).split(';')[0];
  return { agent, id: res.body.id, email, name, cookie };
}

// A workspace with one person in every role, plus an outsider who belongs to nothing.
// `prefix` lets a test build a second, unrelated workspace with different people.
export async function setupWorkspace(env: Env, prefix = '') {
  const owner = await signup(env, `${prefix}Owner`);
  const ws = await owner.agent.post('/api/workspaces').send({ name: 'Acme' });
  const workspaceId: string = ws.body.id;

  const join = async (name: string, role: 'admin' | 'member' | 'viewer') => {
    const person = await signup(env, `${prefix}${name}`);
    const invite = await owner.agent.post(`/api/workspaces/${workspaceId}/invites`).send({ role });
    expect(invite.status).toBe(201);
    const accepted = await person.agent.post(`/api/invites/${invite.body.token}/accept`);
    expect(accepted.status).toBe(200);
    return person;
  };

  const admin = await join('Admin', 'admin');
  const member = await join('Member', 'member');
  const viewer = await join('Viewer', 'viewer');
  const outsider = await signup(env, `${prefix}Outsider`);
  return { owner, admin, member, viewer, outsider, workspaceId };
}

// A board with two lists and a few cards, created by the owner.
export async function setupBoard(env: Env, prefix = '') {
  const s = await setupWorkspace(env, prefix);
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
