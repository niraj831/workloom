import path from 'node:path';
import { describe, expect, it } from 'vitest';

const nativeRequire = eval('require') as (id: string) => any;
const modulePath = path.resolve(process.cwd(), '../public/offlineQueue.js');
const { createOfflineQueue } = nativeRequire(modulePath) as {
  createOfflineQueue: (storage: StorageLike, key?: string) => OfflineQueue;
};

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface Mutation {
  path: string;
  options: { method?: string; body?: string };
}

interface OfflineQueue {
  read(): Mutation[];
  replace(mutations: Mutation[]): Mutation[];
  enqueue(path: string, options: Mutation['options']): Mutation[];
  length(): number;
  drain(replay: (path: string, options: Mutation['options']) => Promise<unknown>): Promise<{ replayed: number; remaining: number }>;
}

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

describe('browser localStorage offline queue', () => {
  it('persists disconnect mutations and replays them in order after reconnect', async () => {
    const storage = memoryStorage();
    const key = 'workloom.browser.offline.test';
    const offlineQueue = createOfflineQueue(storage, key);

    offlineQueue.enqueue('/api/cards/card-1', {
      method: 'PATCH',
      body: JSON.stringify({ baseRev: 1, title: 'Queued title' }),
    });
    offlineQueue.enqueue('/api/cards/card-1/comments', {
      method: 'POST',
      body: JSON.stringify({ body: 'Queued comment' }),
    });

    expect(offlineQueue.length()).toBe(2);

    const pageReloadedQueue = createOfflineQueue(storage, key);
    expect(pageReloadedQueue.read()).toHaveLength(2);

    let networkAvailable = false;
    const attempts: string[] = [];
    await expect(pageReloadedQueue.drain(async (path) => {
      attempts.push(path);
      if (!networkAvailable) throw Object.assign(new Error('Offline'), { status: 0 });
      return { ok: true };
    })).rejects.toThrow('Offline');
    expect(pageReloadedQueue.read()).toHaveLength(2);

    networkAvailable = true;
    const replayed: string[] = [];
    const result = await pageReloadedQueue.drain(async (path) => {
      replayed.push(path);
      return { ok: true };
    });

    expect(result).toEqual({ replayed: 2, remaining: 0 });
    expect(replayed).toEqual([
      '/api/cards/card-1',
      '/api/cards/card-1/comments',
    ]);
    expect(attempts).toEqual(['/api/cards/card-1']);
    expect(pageReloadedQueue.read()).toEqual([]);
  });

  it('discards a persisted HTTP 4xx mutation instead of replaying it forever', async () => {
    const storage = memoryStorage();
    const queue = createOfflineQueue(storage);
    queue.enqueue('/api/cards/missing/move', {
      method: 'PATCH',
      body: JSON.stringify({ listId: 'gone', afterId: null }),
    });

    const result = await queue.drain(async () => {
      throw Object.assign(new Error('Conflict'), { status: 409 });
    });
    expect(result).toEqual({ replayed: 0, remaining: 0 });
    expect(queue.read()).toEqual([]);
  });
});
