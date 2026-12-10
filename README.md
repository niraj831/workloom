# workloom

Workloom is a real-time collaborative task board built with TypeScript, Node/Express, SQLite, WebSockets, and a dependency-light browser UI.

## Features

- Email/password signup and login with hashed passwords and hashed, revocable server sessions.
- Workspaces, memberships, owner/admin/member/viewer roles, targeted invites, and immediate HTTP/WebSocket access revocation.
- Boards, lists, cards, labels, assignees, checklists, comments, archive/restore, and card move operations.
- Board-wide WebSocket events, live presence, editing indicators, reconnect resync, and sequence-gap detection.
- Fractional card/list ordering; server-resolved insertion positions prevent local ordering collisions.
- Per-field card revisions prevent same-field lost updates while allowing independent title, description, and due-date changes.
- Browser offline mutation queue in localStorage, reconnect replay, and conflict visibility.

## Run locally

Requirements: Node.js 22+ and npm.

```sh
cd server
npm ci
npm run dev
```

Open `http://localhost:3001`. Set `PORT` or `DB_FILE` to override the default port and SQLite file.

The browser app is in `public/` and is served by the Express server.

## Test

```sh
cd server
npm test
npm run test:load
npm run build
```

The load test uses 50 authenticated users, 50 simultaneous WebSocket subscriptions, and concurrent card mutations on one board. Vitest output reports the measured 50-user wall-clock and event/publish results where the environment runs successfully.

Measured local run (`2026-12-11`):

| Metric | Result |
|---|---:|
| Authenticated users / subscriptions | 50 / 50 |
| Concurrent operations | 50 |
| Successful operations | 50 |
| Same-field edit conflicts | 16 |
| Event messages received across sockets | 1700 |
| Identical snapshot count | 50 / 50 |
| Wall-clock mutation interval | 825 ms |

The load run combined same-card title/due edits, same-card moves across lists, and concurrent card creation. It fetches and compares the board snapshot from every one of the 50 users after all operations; the test requires a single canonical snapshot across all 50.

The browser offline queue is covered in `server/tests/browserOfflineQueue.test.ts`. It uses the same `public/offlineQueue.js` module served by the app, verifies localStorage persistence across a simulated page reload, retains mutations on network failure, and replay-drains them in FIFO order after reconnect.
