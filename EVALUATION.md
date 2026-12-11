# Evaluation

## Core deliverables

| Area | Implementation | Evidence |
|---|---|---|
| Authentication | HTTP-only cookie sessions, bcrypt password hashes | `server/src/routes/auth.ts`, authentication tests |
| Workspaces and permissions | Four roles, invite links, server-side role middleware | `server/src/routes/workspaces.ts`, permissions tests |
| Board collaboration | Card descriptions, assignees, labels, due dates, checklists, comments; board/list/card archive and restore; list ordering and assignee/label/date filters | `server/src/routes/boards.ts`, `server/src/routes/cards.ts`, `client/src/App.tsx`, `client/src/CardDetails.tsx` |
| Jira-lite issue metadata | Issue type, priority, story-point estimate, type/priority filters, and concurrent field conflict handling | Card APIs, issue detail form, live board snapshots, and metadata conflict tests |
| Backlog and sprints | Planned/active/completed sprints, sprint goals, issue assignment, one active sprint per board, and live resynchronization | Sprint APIs, backlog view, and sprint planning tests |
| Team and presence UI | Invite acceptance, role/removal controls, live viewer and editing indicators | Workspace sidebar and WebSocket presence messages |
| Real-time sync | WebSocket subscriptions, presence, board sequence numbers | `server/src/realtime.ts`, realtime tests |
| Offline behavior | IndexedDB mutation queue and replay | `client/src/offline.ts` |
| Conflict handling | Independent field revisions and conflict responses | card edit route and conflict tests |
| Activity and notifications | Board and card history; undo restricted to the actor's latest unchanged card action; assignment, @mention, and due-within-24-hours notifications | `server/src/routes/features.ts`, `server/src/routes/cards.ts`, `server/src/realtime.ts` |

## Verification

Run:

```powershell
npm --prefix server test
npm --prefix server run build
npm --prefix client run build
```

The automated suite covers authentication, role boundaries, board CRUD, ordering, WebSocket permissions, presence, revocation, conflict handling, offline simulation, activity, and notifications.

## 50-user load test

Start the server, then run:

```powershell
npm --prefix server run load-test
```

Set `USERS=50`, `BASE_URL`, or `WS_URL` to override defaults. The script signs up users, creates one workspace and board, accepts invites, opens WebSocket subscriptions, and submits concurrent card writes. Capture the JSON metrics and include the result in the submission.

## Recorded local result

The script was run locally on 2026-12-11 against the Workloom server:

```json
{
  "concurrentUsers": 50,
  "successfulWrites": 50,
  "failedWrites": 0,
  "p50Ms": 514,
  "p95Ms": 1045,
  "maxMs": 1067
}
```
