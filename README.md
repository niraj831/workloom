# Workloom

Workloom is a real-time collaborative task board built with React, TypeScript, Express, WebSockets, and SQLite.

## Features

- Email/password signup and login with secure HTTP-only sessions
- Workspaces, role-based access, invitations, and instant access revocation
- Boards, lists, cards, labels, assignees, checklists, comments, and archive/restore
- Fractional card ordering and field-level conflict handling
- Reconnecting WebSockets with live board, activity, notification, and workspace updates
- WebSocket presence and editing indicators, including live member and board-list changes
- Role-aware read-only controls and in-app forms for creating and editing workspace content
- Workspace member and role management, invite links, and visible board presence
- IndexedDB mutation queue for create, edit, and move operations while offline
- Responsive React interface and production service-worker asset cache

## Run locally

Requirements: Node.js 20 or newer.

```powers
cd server
npm install
npm run dev
```

In a second terminal:

```powers
cd client
npm install
npm run dev
```

Open `http://localhost:5173`. The React development server proxies `/api` and `/ws` to port `3001`.

Copy `server/.env.example` to `server/.env` when environment variables are needed.

## Verify

```powers
npm --prefix server test
npm --prefix server run build
npm --prefix client run build
```

## Production

Build both applications, serve `client/dist` with the host's static-file support, and run `npm --prefix server start`. The server expects Node.js and a persistent SQLite volume for `workloom.db`.

## Submission documents

- [Technical decisions](DECISIONS.md)
- [Evaluation and verification](EVALUATION.md)
- [AI assistance log](AI_USAGE.md)
- [Demo video script](DEMO_VIDEO.md)

The 50-user load test is documented in [EVALUATION.md](EVALUATION.md). SQLite is suitable for a single-server demonstration deployment; PostgreSQL would be used for a horizontally scaled production deployment.
