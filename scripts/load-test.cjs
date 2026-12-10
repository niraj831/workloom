const { performance } = require('node:perf_hooks');
const WebSocket = require('../server/node_modules/ws');

const base = process.env.BASE_URL || 'http://127.0.0.1:3001';
const wsBase = process.env.WS_URL || 'ws://127.0.0.1:3001';
const users = Number(process.env.USERS || 50);

async function signedRequest(email, name, password = 'loadtest123') {
  const response = await fetch(`${base}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, name, password }),
  });
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `Signup failed (${response.status})`);
  return { cookie, id: body.id, name: body.name };
}

async function request(cookie, path, options = {}) {
  const start = performance.now();
  const response = await fetch(`${base}/api${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', Cookie: cookie, ...options.headers },
  });
  const body = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, body, ms: performance.now() - start };
}

async function main() {
  const owner = await signedRequest(`load-owner-${Date.now()}@test.com`, 'Load Owner');
  const workspace = await request(owner.cookie, '/workspaces', {
    method: 'POST',
    body: JSON.stringify({ name: 'Load Test Workspace' }),
  });
  if (!workspace.ok) throw new Error(JSON.stringify(workspace.body));

  const board = await request(owner.cookie, `/workspaces/${workspace.body.id}/boards`, {
    method: 'POST',
    body: JSON.stringify({ name: 'Load Test Board' }),
  });
  const list = await request(owner.cookie, `/boards/${board.body.id}/lists`, {
    method: 'POST',
    body: JSON.stringify({ name: 'Load Test List' }),
  });

  const members = [];
  for (let i = 0; i < users - 1; i++) {
    const invite = await request(owner.cookie, `/workspaces/${workspace.body.id}/invites`, {
      method: 'POST',
      body: JSON.stringify({ role: 'member' }),
    });
    const member = await signedRequest(`load-${i}-${Date.now()}@test.com`, `Load User ${i}`);
    await request(member.cookie, `/invites/${invite.body.token}/accept`, { method: 'POST' });
    members.push(member);
  }

  const sockets = [];
  const allUsers = [owner, ...members];
  await Promise.all(allUsers.map((user) => new Promise((resolve, reject) => {
    const socket = new WebSocket(`${wsBase}/ws`, {
      headers: { Cookie: user.cookie },
    });
    socket.once('open', () => {
      sockets.push(socket);
      socket.send(JSON.stringify({ t: 'subscribe', boardId: board.body.id }));
      resolve();
    });
    socket.once('error', reject);
  })));

  const runs = await Promise.all(allUsers.map((user, index) =>
    request(user.cookie, `/lists/${list.body.id}/cards`, {
      method: 'POST',
      body: JSON.stringify({ title: `Concurrent card ${index + 1}` }),
    }),
  ));

  await new Promise((resolve) => setTimeout(resolve, 300));
  const failed = runs.filter((run) => !run.ok);
  const durations = runs.map((run) => run.ms).sort((a, b) => a - b);
  const p50 = durations[Math.floor(durations.length * 0.50)] || 0;
  const p95 = durations[Math.floor(durations.length * 0.95)] || 0;
  const max = durations[durations.length - 1] || 0;

  console.log(JSON.stringify({
    concurrentUsers: allUsers.length,
    successfulWrites: runs.length - failed.length,
    failedWrites: failed.length,
    p50Ms: Math.round(p50),
    p95Ms: Math.round(p95),
    maxMs: Math.round(max),
  }, null, 2));

  sockets.forEach((socket) => socket.close());
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
