# Decisions

The most important technical decisions in Workloom, what I rejected, and why.

## 1. SQLite as the database

**Chosen:** SQLite via `better-sqlite3`.
**Rejected:** PostgreSQL.
**Why:** The project runs on one server process, and SQLite needs no separate database server, so setup and tests are simple (tests use an in-memory database). It still persists data across restarts, as the brief requires. Writes are serialized, which also makes ordering and conflict logic easier to reason about.
**Trade-off:** It does not scale across multiple server machines. With more time, or for real traffic, I would move to PostgreSQL.

## 2. Server-side sessions instead of JWTs

**Chosen:** A random session token in an httpOnly cookie. The database stores only a hash of the token.
**Rejected:** Stateless JWTs.
**Why:** Removing a member or logging out must take effect immediately. With a session row on the server I can delete it and the access is gone, while a JWT stays valid until it expires. A leaked database also cannot be used to log in, because only hashes are stored.

## 3. One permission function used everywhere

**Chosen:** A single `getRole` function and a `requireRole` guard. The WebSocket server will reuse the same function.
**Rejected:** Checking roles separately inside each route or message handler.
**Why:** The brief requires the same rules for normal requests and the live connection. One function means the two cannot drift apart. Non-members get a 404 instead of a 403 so they cannot learn that a workspace exists.

## 4. Real-time sync and conflict handling

TODO: write after Stage 3 (WebSocket sync). Cover what I chose, the options I rejected, and why.

## 5. Card ordering and offline conflict resolution

TODO: write after Stage 4. Cover how card order stays identical for every user and how offline changes are merged.
