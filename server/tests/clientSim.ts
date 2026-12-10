import { applyEvent, fromSnapshot, orderedCards, orderedLists, type BoardState } from '../src/shared/boardState';
import type { Person, TestSocket } from './helpers';

// A tiny seeded random generator, so a failing run can be repeated exactly.
export function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// What a user would actually see, in a form that can be compared.
export const view = (state: BoardState) => ({
  board: { name: state.board.name, archived: state.board.archived },
  labels: Object.values(state.labels).sort((a, b) => (a.id < b.id ? -1 : 1)),
  lists: orderedLists(state).map((l) => ({ ...l, cards: orderedCards(state, l.id) })),
});

// A simulated browser tab: a WebSocket plus the board state built from events.
export class Client {
  state!: BoardState;
  private processed = 0;
  resyncs = 0;
  constructor(
    public person: Person,
    public sock: TestSocket,
    public boardId: string,
  ) {}

  async init() {
    await this.sock.subscribe(this.boardId); // 1. subscribe  2. snapshot
    await this.refetch();
  }
  async refetch() {
    this.state = fromSnapshot((await this.person.agent.get(`/api/boards/${this.boardId}`)).body);
  }
  async sync() {
    while (this.processed < this.sock.messages.length) {
      const m = this.sock.messages[this.processed++];
      if (m.t !== 'event') continue;
      const result = applyEvent(this.state, m);
      if (result.resync) {
        this.resyncs++;
        await this.refetch();
      } else {
        this.state = result.state;
      }
    }
  }
}

