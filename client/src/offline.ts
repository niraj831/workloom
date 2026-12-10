import Dexie, { type EntityTable } from 'dexie'

export type QueuedMutation = {
  id?: number
  method: 'POST' | 'PATCH' | 'DELETE'
  path: string
  body?: unknown
  createdAt: number
  baseRev?: number
}

const db = new Dexie('workloom-offline') as Dexie & {
  mutations: EntityTable<QueuedMutation, 'id'>
}
db.version(1).stores({ mutations: '++id, createdAt' })

export async function queueMutation(mutation: Omit<QueuedMutation, 'id' | 'createdAt'>) {
  await db.mutations.add({ ...mutation, createdAt: Date.now() })
}

export async function pendingCount() {
  return db.mutations.count()
}

export async function replayMutations() {
  const mutations = await db.mutations.orderBy('id').toArray()
  const conflicts: { mutation: QueuedMutation; message: string }[] = []

  for (const mutation of mutations) {
    try {
      const response = await fetch(`/api${mutation.path}`, {
        method: mutation.method,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: mutation.body === undefined ? undefined : JSON.stringify(mutation.body),
      })
      const body = await response.json().catch(() => ({}))

      if (!response.ok) {
        if (mutation.baseRev !== undefined && body.conflicts?.length) {
          conflicts.push({ mutation, message: body.conflicts.map((c: { field: string }) => c.field).join(', ') })
        } else {
          conflicts.push({ mutation, message: body.error ?? `Request failed (${response.status})` })
        }
        continue
      }

      if (body.conflicts?.length) {
        conflicts.push({
          mutation,
          message: body.conflicts.map((c: { field: string; current: unknown }) => `${c.field} changed to ${String(c.current)}`).join('; '),
        })
      }
      await db.mutations.delete(mutation.id!)
    } catch {
      break
    }
  }

  return conflicts
}
