export type User = { id: string; email: string; name: string }
export type Workspace = { id: string; name: string; role: string }
export const issueTypes = ['task', 'story', 'bug', 'epic'] as const
export type IssueType = (typeof issueTypes)[number]
export const priorities = ['highest', 'high', 'medium', 'low', 'lowest'] as const
export type Priority = (typeof priorities)[number]
export type Sprint = {
  id: string
  boardId: string
  name: string
  goal: string
  status: 'planned' | 'active' | 'completed'
  startsAt: number | null
  endsAt: number | null
  createdAt: number
}
export type Card = {
  id: string
  listId: string
  rev: number
  title: string
  issueType: IssueType
  priority: Priority
  storyPoints: number | null
  sprintId: string | null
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
  issueType: IssueType
  priority: Priority
  storyPoints: number | null
  sprintId: string | null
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
  sprints: Sprint[]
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
