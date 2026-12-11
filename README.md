# Workloom

Workloom is a real-time collaborative task board built with React, TypeScript, Express, WebSockets, and SQLite.

## Live demo

[Open Workloom](https://workloom-production-52c09b3a.up.railway.app/)

## Features

- Email/password signup and login with secure HTTP-only sessions
- Workspaces, role-based access, invitations, and instant access revocation
- Full card details: descriptions, assignees, labels, due dates, checklists, and comments
- Jira-lite issue metadata: task/story/bug/epic types, five priority levels, story points, and type/priority filters
- Backlog and sprint planning with issue assignment, sprint goals, single-active-sprint enforcement, and real-time updates
- Board/list/card archive and restore, list reordering, and assignee/label/due-date filters
- Board and per-card activity history with safe undo for the actor's latest unchanged card action
- Assignment, comment mention, and due-within-24-hours notifications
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

Build the client and server, then run `npm --prefix server start`. When `client/dist` is present, the server serves the React app and API from one origin, including WebSocket connections. The included Dockerfile builds both apps into one production image.

For a single-service Railway deployment, deploy the repository root; Railway will use the Dockerfile. Attach a persistent volume mounted at `/data`, and set:

```text
DB_FILE=/data/workloom.db
NODE_ENV=production
```

Set the health-check path to `/api/health`. Railway provides the `PORT` value automatically. The app uses SQLite, so the persistent volume is required to retain data across deployments and restarts.

### Email invitations

Inviting by email requires SMTP settings in Railway's service variables. Set `APP_BASE_URL` to the public Workloom URL (for example, `https://your-app.up.railway.app`), then configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, and `SMTP_FROM`. If your provider requires authentication, also set `SMTP_USER` and `SMTP_PASS`. Use a sender address verified with your provider, and store credentials as Railway secrets rather than in source control. Port 465 normally uses `SMTP_SECURE=true`; port 587 normally uses `false`.

Without valid email settings, email invitations return a clear error and are not saved as usable invites. Invites created without an email continue to work as shareable links.

## Submission documents

- [Technical decisions](DECISIONS.md)
- [Evaluation and verification](EVALUATION.md)
- [AI assistance log](AI_USAGE.md)
- [Demo video script](DEMO_VIDEO.md)

The 50-user load test is documented in [EVALUATION.md](EVALUATION.md). SQLite is suitable for a single-server demonstration deployment; PostgreSQL would be used for a horizontally scaled production deployment.
