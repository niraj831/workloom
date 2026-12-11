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
export type CardDetail = {
  id: string
  listId: string
  boardId: string
  title: string
  description: string
  dueAt: number | null
  archived: boolean
  rev: number
  assignees: { id: string; name: string }[]
  labels: { id: string; name: string; color: string }[]
  checklist: { id: string; text: string; done: boolean }[]
  comments: { id: string; userId: string; userName: string; body: string; createdAt: number }[]
}
export type CardActivity = {
  id: string
  action: string
  summary: string
  undo_type: string | null
  createdAt: number
  actorId: string
  actorName: string
}
export type ArchivedItems = {
  lists: { id: string; name: string }[]
  cards: { id: string; title: string; listId: string }[]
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
