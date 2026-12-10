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

**Chosen:** HTTP routes remain the only write API; WebSocket connections publish committed snapshots and sequence numbers. Each board has a monotonic database sequence, and clients apply events only in order or refetch on gaps.
**Rejected:** Accepting mutations directly over WebSockets and merging independent WebSocket state in the browser.
**Why:** Reusing HTTP routes ensures that every normal and live-client mutation goes through the same authentication and server-side role checks. The sequence/gap protocol lets clients detect missed or buffered updates, while subscriptions and presence are isolated from mutation authorization.
**Trade-offs:** This is a single-process hub and SQLite is not designed for a horizontally scaled fan-out deployment. The protocol requires a resync when a client misses a sequence or receives a large change such as a restore.

## 5. Card ordering and offline conflict resolution

**Chosen:** Fractional `position` strings plus the server-resolved `afterId` neighbor contract. Card field edits use per-field revisions and preserve independent changes to title, description, and due date.
**Rejected:** Renumbering whole lists, Last-Write-Wins for all card fields, and client-generated final positions.
**Why:** Concurrent insertions after the same item receive distinct server-computed positions, and deterministic `(position, id)` sorting makes all snapshots converge without rewriting neighbors. Revisions prevent silent lost updates: conflicts return the current field value instead of overwriting it, while unrelated fields remain mergeable.
**Offline behavior:** The browser queues mutations in localStorage while offline and retries them in order on reconnect. It refetches the board after reconnecting and after sequence gaps, and any HTTP conflict is surfaced to the user instead of silently discarding server state.
