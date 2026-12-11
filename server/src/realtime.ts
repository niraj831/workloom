import crypto from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Request } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import { COOKIE_NAME, userFromToken, type AuthUser } from './auth';
import type { DB } from './db';
import { loadCard, loadList } from './events';
import { getRole } from './permissions';
import { atLeast, type Role } from './roles';
import type { Actor, BoardEvent } from './shared/boardState';

export const actorOf = (req: Request): Actor => ({ id: req.user!.id, name: req.user!.name });

// What a browser may send over the live connection. Anything else is refused.
// Note there is deliberately NO "change data" message: all writes go through the
// normal HTTP routes (same permission checks), and this connection only pushes
// changes out and shares presence.
const clientMessage = z.discriminatedUnion('t', [
  z.object({ t: z.literal('subscribe'), boardId: z.string() }),
  z.object({ t: z.literal('unsubscribe'), boardId: z.string() }),
  z.object({ t: z.literal('editing'), boardId: z.string(), cardId: z.string().nullable() }),
  z.object({ t: z.literal('ping') }),
]);

const MAX_SUBSCRIPTIONS = 20;
const MAX_MESSAGES_PER_10S = 200;
const EDITING_TTL_MS = 30_000; // clients re-send "editing" every ~10s
const MAX_BUFFERED_BYTES = 1_000_000; // a client this far behind gets dropped and will resync

interface Conn {
  ws: WebSocket;
  user: AuthUser;
  token: string;
  subs: Set<string>;
  editing: Map<string, { cardId: string; expires: number }>;
  alive: boolean;
  windowStart: number;
  windowCount: number;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Browsers always send an Origin header on WebSocket connections. Refusing foreign
// origins stops other websites from using a logged-in visitor's cookie to open a
// live connection on their behalf. Non-browser clients send none, which is fine.
function originAllowed(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true;
  const allowed = (process.env.ALLOWED_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);
  if (allowed.includes(origin)) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export class Hub {
  private wss?: WebSocketServer;
  private conns = new Set<Conn>();
  private boardSubs = new Map<string, Set<Conn>>();
  private userConns = new Map<string, Set<Conn>>();
  private lastPresence = new Map<string, string>();
  private timers: NodeJS.Timeout[] = [];

  private qBoardWorkspace;
  private qNextSeq;
  private qCardOnBoard;

  constructor(private db: DB) {
    this.qBoardWorkspace = db.prepare('SELECT workspace_id FROM boards WHERE id = ?');
    this.qNextSeq = db.prepare('UPDATE boards SET seq = seq + 1 WHERE id = ? RETURNING seq');
    this.qCardOnBoard = db.prepare('SELECT 1 FROM cards WHERE id = ? AND board_id = ?');
  }

  // ---- Server setup ---------------------------------------------------------

  attach(server: Server): void {
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const reject = (status: string) => {
        socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
        socket.destroy();
      };
      if (new URL(req.url ?? '/', 'http://x').pathname !== '/ws') return reject('404 Not Found');
      if (!originAllowed(req.headers.origin, req.headers.host)) return reject('403 Forbidden');
      // Logged-in users only, checked BEFORE the connection is accepted.
      const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
      const user = userFromToken(this.db, token);
      if (!user || !token) return reject('401 Unauthorized');
      this.wss!.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, user, token));
    });
    // Ping everyone every 30s; a client that never answers is dead and gets dropped.
    this.timers.push(
      setInterval(() => {
        for (const c of this.conns) {
          if (!c.alive) {
            c.ws.terminate();
            continue;
          }
          c.alive = false;
          c.ws.ping();
        }
      }, 30_000).unref(),
    );
    // "Editing" status that is no longer refreshed expires after EDITING_TTL_MS.
    this.timers.push(setInterval(() => this.expireEditing(), 5_000).unref());
    this.timers.push(setInterval(() => this.checkDueNotifications(), 60_000).unref());
    this.checkDueNotifications();
  }

  close(): void {
    for (const t of this.timers) clearInterval(t);
    for (const c of this.conns) c.ws.terminate();
    this.wss?.close();
  }

  // ---- Publishing changes (called by the HTTP routes) -----------------------

  // Gives the change the next sequence number for this board and sends it to
  // everyone subscribed. Returns the sequence number.
  publish(boardId: string, ev: BoardEvent, actor: Actor): number | null {
    const row = this.qNextSeq.get(boardId) as { seq: number } | undefined;
    if (!row) return null;
    this.send(
      boardId,
      JSON.stringify({ t: 'event', boardId, seq: row.seq, ev: { ...ev, actor } }),
    );
    return row.seq;
  }

  notifyUser(
    userId: string,
    notification: { id: string; boardId: string; cardId: string; message: string; createdAt: number },
  ): void {
    for (const conn of this.userConns.get(userId) ?? []) {
      this.sendTo(conn, { t: 'notification', notification: { ...notification, isRead: 0 } });
    }
  }

  checkDueNotifications(now = Date.now()): number {
    const dueCards = this.db.prepare(
      `SELECT a.user_id, c.id AS card_id, c.board_id, c.title, c.due_at
       FROM card_assignees a JOIN cards c ON c.id = a.card_id
       JOIN lists l ON l.id = c.list_id JOIN boards b ON b.id = c.board_id
       WHERE c.due_at > ? AND c.due_at <= ? AND c.archived_at IS NULL
         AND l.archived_at IS NULL AND b.archived_at IS NULL
       ORDER BY c.due_at`,
    ).all(now, now + 24 * 60 * 60 * 1000) as {
      user_id: string;
      card_id: string;
      board_id: string;
      title: string;
      due_at: number;
    }[];
    const pending: {
      userId: string;
      notification: { id: string; boardId: string; cardId: string; message: string; createdAt: number };
    }[] = [];

    this.db.transaction(() => {
      for (const card of dueCards) {
        const inserted = this.db.prepare(
          'INSERT OR IGNORE INTO due_notifications_sent (user_id, card_id, due_at) VALUES (?, ?, ?)',
        ).run(card.user_id, card.card_id, card.due_at);
        if (inserted.changes === 0) continue;
        const notification = {
          id: crypto.randomUUID(),
          boardId: card.board_id,
          cardId: card.card_id,
          message: `"${card.title}" is due within 24 hours`,
          createdAt: now,
        };
        this.db.prepare(
          `INSERT INTO notifications (id, user_id, board_id, card_id, message, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(notification.id, card.user_id, card.board_id, card.card_id, notification.message, now);
        pending.push({ userId: card.user_id, notification });
      }
    })();

    for (const item of pending) this.notifyUser(item.userId, item.notification);
    return pending.length;
  }

  notificationRead(userId: string, notificationId: string): void {
    for (const conn of this.userConns.get(userId) ?? []) {
      this.sendTo(conn, { t: 'notificationRead', notificationId });
    }
  }

  workspaceChanged(workspaceId: string): void {
    const members = this.db.prepare('SELECT user_id FROM memberships WHERE workspace_id = ?')
      .all(workspaceId) as { user_id: string }[];
    for (const member of members) {
      for (const conn of this.userConns.get(member.user_id) ?? []) {
        this.sendTo(conn, { t: 'workspaceChanged', workspaceId });
      }
    }
  }

  cardChanged(cardId: string, actor: Actor, detailChanged = false): void {
    const found = loadCard(this.db, cardId);
    if (!found) return;
    if (found.archived) {
      this.publish(found.boardId, { type: 'remove', entity: 'card', id: cardId }, actor);
    } else {
      this.publish(found.boardId, { type: 'upsert', entity: 'card', id: cardId, data: found.card, detailChanged }, actor);
    }
  }

  listChanged(listId: string, actor: Actor): void {
    const found = loadList(this.db, listId);
    if (found) this.publish(found.boardId, { type: 'upsert', entity: 'list', id: listId, data: found.list }, actor);
  }

  boardChanged(boardId: string, actor: Actor): void {
    const row = this.db.prepare('SELECT name, archived_at FROM boards WHERE id = ?').get(boardId) as any;
    if (row) {
      this.publish(boardId, { type: 'upsert', entity: 'board', id: boardId, data: { name: row.name, archived: row.archived_at !== null } }, actor);
    }
  }

  labelChanged(labelId: string, actor: Actor): void {
    const row = this.db.prepare('SELECT id, board_id, name, color FROM labels WHERE id = ?').get(labelId) as any;
    if (row) {
      this.publish(row.board_id, { type: 'upsert', entity: 'label', id: labelId, data: { id: row.id, name: row.name, color: row.color } }, actor);
    }
  }

  removed(boardId: string, entity: 'list' | 'card' | 'label', id: string, actor: Actor): void {
    this.publish(boardId, { type: 'remove', entity, id }, actor);
  }

  // For changes too big to patch (a whole list coming back with its cards).
  resync(boardId: string, actor: Actor): void {
    this.publish(boardId, { type: 'resync' }, actor);
  }

  // The board is about to be deleted: tell watchers, then drop them.
  boardDeleted(boardId: string, actor: Actor): void {
    this.send(boardId, JSON.stringify({ t: 'event', boardId, seq: null, ev: { type: 'remove', entity: 'board', id: boardId, actor } }));
    for (const c of [...(this.boardSubs.get(boardId) ?? [])]) this.leave(c, boardId);
  }

  // ---- Cutting off access ---------------------------------------------------

  // Someone was removed from a workspace: end their live access to all its boards NOW.
  revokeUser(workspaceId: string, userId: string): void {
    for (const c of [...(this.userConns.get(userId) ?? [])]) {
      let revoked = false;
      for (const boardId of [...c.subs]) {
        if (this.workspaceOf(boardId) === workspaceId) {
          this.leave(c, boardId);
          this.sendTo(c, { t: 'revoked', boardId, workspaceId });
          revoked = true;
        }
      }
      this.sendTo(c, { t: 'workspaceRevoked', workspaceId });
      if (revoked && c.subs.size === 0) c.ws.close(4403, 'access revoked');
    }
  }

  // A member's role changed: tell their open connections, and stop "editing" if they can no longer edit.
  roleChanged(workspaceId: string, userId: string, role: Role): void {
    for (const c of this.userConns.get(userId) ?? []) {
      for (const boardId of [...c.subs]) {
        if (this.workspaceOf(boardId) !== workspaceId) continue;
        this.sendTo(c, { t: 'role', boardId, role });
        if (!atLeast(role, 'member') && c.editing.delete(boardId)) this.broadcastPresence(boardId);
      }
    }
  }

  // Logging out ends the live connections that were opened with that session.
  closeSession(token: string): void {
    for (const c of [...this.conns]) if (c.token === token) c.ws.close(4401, 'logged out');
  }

  // ---- Connections ----------------------------------------------------------

  private onConnection(ws: WebSocket, user: AuthUser, token: string): void {
    const conn: Conn = { ws, user, token, subs: new Set(), editing: new Map(), alive: true, windowStart: Date.now(), windowCount: 0 };
    this.conns.add(conn);
    if (!this.userConns.has(user.id)) this.userConns.set(user.id, new Set());
    this.userConns.get(user.id)!.add(conn);

    ws.on('pong', () => (conn.alive = true));
    ws.on('error', () => ws.terminate());
    ws.on('message', (data, isBinary) => this.onMessage(conn, data.toString(), isBinary));
    ws.on('close', () => {
      for (const boardId of [...conn.subs]) this.leave(conn, boardId);
      this.conns.delete(conn);
      this.userConns.get(user.id)?.delete(conn);
      if (this.userConns.get(user.id)?.size === 0) this.userConns.delete(user.id);
    });
  }

  private onMessage(conn: Conn, raw: string, isBinary: boolean): void {
    // Simple flood protection.
    const now = Date.now();
    if (now - conn.windowStart > 10_000) {
      conn.windowStart = now;
      conn.windowCount = 0;
    }
    if (++conn.windowCount > MAX_MESSAGES_PER_10S) {
      conn.ws.close(4429, 'too many messages');
      return;
    }
    // The session must still be valid on every single message (logout, expiry).
    if (!userFromToken(this.db, conn.token)) {
      conn.ws.close(4401, 'session ended');
      return;
    }
    if (isBinary) return this.error(conn, 400, 'Text messages only');

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return this.error(conn, 400, 'Invalid JSON');
    }
    const result = clientMessage.safeParse(parsed);
    if (!result.success) return this.error(conn, 400, 'Unknown or malformed message');
    const msg = result.data;

    if (msg.t === 'ping') return this.sendTo(conn, { t: 'pong' });
    if (msg.t === 'unsubscribe') return this.leave(conn, msg.boardId);

    // Everything below needs the user's CURRENT role in the board's workspace,
    // looked up fresh from the database each time (so removals apply instantly).
    const workspaceId = this.workspaceOf(msg.boardId);
    const role = workspaceId ? getRole(this.db, conn.user.id, workspaceId) : null;

    if (msg.t === 'subscribe') {
      if (!role) return this.error(conn, 404, 'Not found', msg.boardId); // same answer whether it exists or not
      if (conn.subs.has(msg.boardId)) return;
      if (conn.subs.size >= MAX_SUBSCRIPTIONS) return this.error(conn, 429, 'Too many boards open', msg.boardId);
      conn.subs.add(msg.boardId);
      if (!this.boardSubs.has(msg.boardId)) this.boardSubs.set(msg.boardId, new Set());
      this.boardSubs.get(msg.boardId)!.add(conn);
      const seq = (this.db.prepare('SELECT seq FROM boards WHERE id = ?').get(msg.boardId) as { seq: number }).seq;
      this.sendTo(conn, { t: 'subscribed', boardId: msg.boardId, seq, role, presence: this.presence(msg.boardId) });
      this.broadcastPresence(msg.boardId);
      return;
    }

    // msg.t === 'editing'
    if (!role) return this.error(conn, 404, 'Not found', msg.boardId);
    if (!conn.subs.has(msg.boardId)) return this.error(conn, 400, 'Subscribe to the board first', msg.boardId);
    if (!atLeast(role, 'member')) return this.error(conn, 403, 'Viewers cannot edit', msg.boardId);
    if (msg.cardId === null) {
      if (conn.editing.delete(msg.boardId)) this.broadcastPresence(msg.boardId);
      return;
    }
    if (!this.qCardOnBoard.get(msg.cardId, msg.boardId)) return this.error(conn, 404, 'Card not found', msg.boardId);
    conn.editing.set(msg.boardId, { cardId: msg.cardId, expires: Date.now() + EDITING_TTL_MS });
    this.broadcastPresence(msg.boardId);
  }

  // ---- Presence -------------------------------------------------------------

  private presence(boardId: string) {
    const byUser = new Map<string, { id: string; name: string; editingCardId: string | null }>();
    for (const c of this.boardSubs.get(boardId) ?? []) {
      const entry = byUser.get(c.user.id) ?? { id: c.user.id, name: c.user.name, editingCardId: null };
      const editing = c.editing.get(boardId);
      if (editing) entry.editingCardId = editing.cardId;
      byUser.set(c.user.id, entry);
    }
    return [...byUser.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1));
  }

  private broadcastPresence(boardId: string): void {
    const payload = JSON.stringify({ t: 'presence', boardId, users: this.presence(boardId) });
    if (this.lastPresence.get(boardId) === payload) return; // nothing changed
    this.lastPresence.set(boardId, payload);
    this.send(boardId, payload);
  }

  private expireEditing(): void {
    const now = Date.now();
    const changed = new Set<string>();
    for (const c of this.conns) {
      for (const [boardId, e] of c.editing) {
        if (e.expires < now) {
          c.editing.delete(boardId);
          changed.add(boardId);
        }
      }
    }
    for (const boardId of changed) this.broadcastPresence(boardId);
  }

  // ---- Helpers --------------------------------------------------------------

  private leave(conn: Conn, boardId: string): void {
    if (!conn.subs.delete(boardId)) return;
    conn.editing.delete(boardId);
    const subs = this.boardSubs.get(boardId);
    subs?.delete(conn);
    if (subs && subs.size === 0) {
      this.boardSubs.delete(boardId);
      this.lastPresence.delete(boardId);
    } else {
      this.broadcastPresence(boardId);
    }
  }

  private workspaceOf(boardId: string): string | null {
    const row = this.qBoardWorkspace.get(boardId) as { workspace_id: string } | undefined;
    return row?.workspace_id ?? null;
  }

  private send(boardId: string, payload: string): void {
    for (const c of this.boardSubs.get(boardId) ?? []) {
      if (c.ws.readyState !== WebSocket.OPEN) continue;
      if (c.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
        c.ws.terminate(); // too slow to keep up; it will reconnect and download a fresh snapshot
        continue;
      }
      c.ws.send(payload);
    }
  }

  private sendTo(conn: Conn, message: object): void {
    if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(JSON.stringify(message));
  }

  private error(conn: Conn, code: number, message: string, boardId?: string): void {
    this.sendTo(conn, { t: 'error', code, message, boardId });
  }
}
