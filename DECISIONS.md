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

**Chosen:** HTTP routes perform writes and a server-side WebSocket Hub broadcasts board events. Each board has a monotonically increasing sequence number.
**Rejected:** Allowing clients to write directly over WebSockets.
**Why:** HTTP routes remain one authoritative permission boundary for both normal and live use. Sequence numbers let the client detect resync needs and give events a stable order.

Card fields have independent revisions. An edit is accepted only when that field has not changed since the editor's base revision. Different fields can merge; same-field edits report the winning server value instead of silently overwriting it.

## 5. Card ordering and offline conflict resolution

**Chosen:** Lexicographic fractional positions plus an IndexedDB mutation queue in the React client.
**Rejected:** Sending array indexes or storing a single global sort integer for every card.
**Why:** Fractional positions create a stable position between neighbouring cards without rewriting an entire list. This reduces collisions during concurrent reordering.

Offline create, edit, and move mutations are stored in arrival order and replayed in that order after reconnection. Failed stale edits are surfaced as conflicts; the server remains authoritative and the UI asks the user to resolve same-field conflicts rather than pretending replay succeeded.
