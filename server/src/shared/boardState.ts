// ---------------------------------------------------------------------------
// The client-side view of one board, and the rules for keeping it up to date.
//
// This file has NO imports on purpose: the server tests, the load test and the
// React app all use this exact code, so they cannot disagree about how an
// event changes the board.
//
// How a client stays in sync:
//   1. Subscribe over the WebSocket (events start arriving, each with a `seq`).
//   2. Download a snapshot (GET /api/boards/:id), which also carries a `seq`.
//   3. Apply buffered events whose seq is higher than the snapshot's.
//   4. If an event's seq skips a number, something was missed: download again.
// ---------------------------------------------------------------------------

export interface CardItem {
  id: string;
  listId: string;
  title: string;
  issueType: IssueType;
  priority: Priority;
  storyPoints: number | null;
  sprintId: string | null;
  position: string;
  dueAt: number | null;
  rev: number;
  assigneeIds: string[];
  labelIds: string[];
  checklist: { done: number; total: number };
  commentCount: number;
}
export const ISSUE_TYPES = ['task', 'story', 'bug', 'epic'] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];
export const PRIORITIES = ['highest', 'high', 'medium', 'low', 'lowest'] as const;
export type Priority = (typeof PRIORITIES)[number];

export interface ListItem {
  id: string;
  name: string;
  position: string;
}
export interface SprintItem {
  id: string;
  boardId: string;
  name: string;
  goal: string;
  status: 'planned' | 'active' | 'completed';
  startsAt: number | null;
  endsAt: number | null;
  createdAt: number;
}
export interface LabelItem {
  id: string;
  name: string;
  color: string;
}
export interface BoardInfo {
  id: string;
  workspaceId: string;
  name: string;
  archived: boolean;
  deleted?: boolean;
}
export interface BoardState {
  seq: number;
  board: BoardInfo;
  lists: Record<string, ListItem>;
  cards: Record<string, CardItem>;
  labels: Record<string, LabelItem>;
  sprints: Record<string, SprintItem>;
}

export interface Actor {
  id: string;
  name: string;
}
export interface BoardEvent {
  type: 'upsert' | 'remove' | 'resync';
  entity?: 'board' | 'list' | 'card' | 'label';
  id?: string;
  data?: any;
  // True when the card's details (description, checklist, comments...) changed.
  detailChanged?: boolean;
  actor?: Actor;
}
export interface EventMessage {
  t: 'event';
  boardId: string;
  seq: number;
  ev: BoardEvent;
}

// The JSON that GET /api/boards/:id returns.
export interface Snapshot {
  seq: number;
  board: BoardInfo;
  lists: (ListItem & { cards: CardItem[] })[];
  labels: LabelItem[];
  sprints: SprintItem[];
}

export function fromSnapshot(snap: Snapshot): BoardState {
  const state: BoardState = {
    seq: snap.seq,
    board: snap.board,
    lists: {},
    cards: {},
    labels: {},
    sprints: Object.fromEntries((snap.sprints ?? []).map((sprint) => [sprint.id, sprint])),
  };
  for (const list of snap.lists) {
    state.lists[list.id] = { id: list.id, name: list.name, position: list.position };
    for (const card of list.cards) state.cards[card.id] = { ...card, listId: list.id };
  }
  for (const label of snap.labels) state.labels[label.id] = label;
  return state;
}

// Items are always shown sorted by (position, id). Every client uses this same
// comparison, which is why everyone sees the same order.
export const byPosition = (a: { position: string; id: string }, b: { position: string; id: string }): number =>
  a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

export const orderedLists = (state: BoardState): ListItem[] => Object.values(state.lists).sort(byPosition);

export const orderedCards = (state: BoardState, listId: string): CardItem[] =>
  Object.values(state.cards)
    .filter((c) => c.listId === listId)
    .sort(byPosition);

// Applies one event. Returns the new state, or `resync: true` when the client
// must download a fresh snapshot (a gap, or a change too big to patch).
export function applyEvent(state: BoardState, msg: EventMessage): { state: BoardState; resync: boolean } {
  if (msg.seq <= state.seq) return { state, resync: false }; // already have it
  if (msg.seq !== state.seq + 1) return { state, resync: true }; // we missed something
  const { ev } = msg;
  const next: BoardState = { ...state, seq: msg.seq };

  if (ev.type === 'resync') return { state: next, resync: true };

  if (ev.type === 'upsert') {
    if (ev.entity === 'board') next.board = { ...state.board, ...ev.data };
    if (ev.entity === 'list') next.lists = { ...state.lists, [ev.id!]: ev.data };
    if (ev.entity === 'card') {
      next.cards = { ...state.cards };
      // A card whose list is archived (or unknown) is not part of the visible board.
      if (state.lists[ev.data.listId]) next.cards[ev.id!] = ev.data;
      else delete next.cards[ev.id!];
    }
    if (ev.entity === 'label') next.labels = { ...state.labels, [ev.id!]: ev.data };
    return { state: next, resync: false };
  }

  // remove
  if (ev.entity === 'board') {
    next.board = { ...state.board, deleted: true };
  } else if (ev.entity === 'list') {
    next.lists = { ...state.lists };
    delete next.lists[ev.id!];
    next.cards = Object.fromEntries(Object.entries(state.cards).filter(([, c]) => c.listId !== ev.id));
  } else if (ev.entity === 'card') {
    next.cards = { ...state.cards };
    delete next.cards[ev.id!];
  } else if (ev.entity === 'label') {
    next.labels = { ...state.labels };
    delete next.labels[ev.id!];
    next.cards = Object.fromEntries(
      Object.entries(state.cards).map(([id, c]) => [
        id,
        c.labelIds.includes(ev.id!) ? { ...c, labelIds: c.labelIds.filter((l) => l !== ev.id) } : c,
      ]),
    );
  }
  return { state: next, resync: false };
}
