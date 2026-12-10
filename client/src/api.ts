export type User = { id: string; email: string; name: string }
export type Workspace = { id: string; name: string; role: string }
export type Card = {
  id: string
  listId: string
  rev: number
  title: string
  position: string
  dueAt: number | null
  assigneeIds: string[]
  labelIds: string[]
  checklist: { done: number; total: number }
  commentCount: number
}
export type BoardList = { id: string; name: string; position: string; cards: Card[] }
export type BoardSnapshot = {
  seq: number
  board: { id: string; workspaceId: string; name: string; archived: boolean }
  lists: BoardList[]
  labels: { id: string; name: string; color: string }[]
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...options,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...options.headers },
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`)
  return body as T
}
