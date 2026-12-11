import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, issueTypes, priorities, type ArchivedItems, type BoardSnapshot, type User, type Workspace } from './api'
import { CardDetails } from './CardDetails'
import { Backlog } from './Backlog'
import { pendingCount, queueMutation, replayMutations } from './offline'
import './App.css'

type WorkspaceMember = { id: string; name: string; email: string; role: string }
type PresenceUser = { id: string; name: string; editingCardId: string | null }
type NotificationItem = { id: string; message: string; isRead: number; boardId?: string; cardId?: string; createdAt?: number }
type ActivityItem = { id: string; actorId: string; actorName: string; summary: string; undo_type: string | null }
type DialogState =
  | { kind: 'workspace' }
  | { kind: 'board' }
  | { kind: 'list' }
  | { kind: 'card'; listId: string }
const roleRank: Record<string, number> = { viewer: 0, member: 1, admin: 2, owner: 3 }

function App() {
  const [user, setUser] = useState<User | null>(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login')
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [boards, setBoards] = useState<{ id: string; name: string; archived?: boolean }[]>([])
  const [showArchivedBoards, setShowArchivedBoards] = useState(false)
  const [board, setBoard] = useState<BoardSnapshot | null>(null)
  const [boardView, setBoardView] = useState<'board' | 'backlog'>('board')
  const [archivedItems, setArchivedItems] = useState<ArchivedItems>({ lists: [], cards: [] })
  const [online, setOnline] = useState(navigator.onLine)
  const [pending, setPending] = useState(0)
  const [notice, setNotice] = useState('')
  const [socketConnected, setSocketConnected] = useState(false)
  const [subscribedBoardId, setSubscribedBoardId] = useState<string | null>(null)
  const [dialog, setDialog] = useState<DialogState | null>(null)
  const [dialogValue, setDialogValue] = useState('')
  const [dialogBusy, setDialogBusy] = useState(false)
  const [search, setSearch] = useState('')
  const [dueOnly, setDueOnly] = useState(false)
  const [assigneeFilter, setAssigneeFilter] = useState('')
  const [labelFilter, setLabelFilter] = useState('')
  const [issueTypeFilter, setIssueTypeFilter] = useState('')
  const [priorityFilter, setPriorityFilter] = useState('')
  const [dueFilter, setDueFilter] = useState('all')
  const [notifications, setNotifications] = useState<NotificationItem[]>([])
  const [activity, setActivity] = useState<ActivityItem[]>([])
  const [members, setMembers] = useState<WorkspaceMember[]>([])
  const [teamOpen, setTeamOpen] = useState(false)
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null)
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState('member')
  const [inviteLink, setInviteLink] = useState('')
  const [presence, setPresence] = useState<PresenceUser[]>([])
  const socketRef = useRef<WebSocket | null>(null)
  const activeBoardRef = useRef<BoardSnapshot | null>(null)
  const activeBoardIdRef = useRef<string | null>(null)
  const activeWorkspaceRef = useRef<Workspace | null>(null)
  const selectedBoardId = board?.board.id ?? null
  const userId = user?.id
  const canWrite = workspace !== null && workspace.role !== 'viewer'
  const editingCardId = canWrite && subscribedBoardId === selectedBoardId ? selectedCardId : null

  const refreshPending = async () => setPending(await pendingCount())

  const replay = async () => {
    if (!navigator.onLine) return
    const conflicts = await replayMutations()
    await refreshPending()
    if (activeBoardIdRef.current) await refreshBoardData(activeBoardIdRef.current)
    if (conflicts.length) {
      setNotice(`Sync needs attention: ${conflicts.map((item) => item.message).join('; ')}`)
    } else if (pending > 0) {
      setNotice('Offline changes synced.')
    }
  }

  const refreshBoardData = async (boardId: string) => {
    try {
      const [snapshot, updatedActivity, updatedNotifications] = await Promise.all([
        api<BoardSnapshot>(`/boards/${boardId}`),
        api<ActivityItem[]>(`/boards/${boardId}/activity`),
        api<NotificationItem[]>('/notifications'),
      ])
      if (activeBoardIdRef.current !== boardId) return
      setBoard(snapshot)
      setActivity(updatedActivity)
      setNotifications(updatedNotifications)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not refresh live board data')
    }
  }

  const refreshArchivedItems = async (boardId: string) => {
    try {
      const items = await api<ArchivedItems>(`/boards/${boardId}/archive`)
      if (activeBoardIdRef.current === boardId) setArchivedItems(items)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not load archived items')
    }
  }

  const refreshWorkspaceData = async (workspaceId: string) => {
    try {
      const [updatedMembers, updatedBoards, updatedWorkspaces] = await Promise.all([
        api<WorkspaceMember[]>(`/workspaces/${workspaceId}/members`),
        api<{ id: string; name: string; archived?: boolean }[]>(
          `/workspaces/${workspaceId}/boards${showArchivedBoards ? '?archived=1' : ''}`,
        ),
        api<Workspace[]>('/workspaces'),
      ])
      if (activeWorkspaceRef.current?.id !== workspaceId) return
      setMembers(updatedMembers)
      setBoards(updatedBoards)
      setWorkspaces(updatedWorkspaces)
      const refreshedWorkspace = updatedWorkspaces.find((item) => item.id === workspaceId)
      if (refreshedWorkspace) setWorkspace(refreshedWorkspace)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not refresh workspace data')
    }
  }

  useEffect(() => {
    api<User>('/auth/me').then(setUser).catch(() => setUser(null)).finally(() => setAuthLoading(false))
  }, [])

  useEffect(() => {
    const onOnline = () => { setOnline(true); void replay() }
    const onOffline = () => setOnline(false)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    void refreshPending()
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [])

  useEffect(() => {
    if (!user) return
    api<Workspace[]>('/workspaces').then(setWorkspaces).catch((error) => setNotice(error.message))
  }, [user])

  useEffect(() => {
    if (!workspace) return
    api<{ id: string; name: string; archived?: boolean }[]>(
      `/workspaces/${workspace.id}/boards${showArchivedBoards ? '?archived=1' : ''}`,
    )
      .then(setBoards)
      .catch((error) => setNotice(error.message))
  }, [workspace, showArchivedBoards])

  useEffect(() => {
    if (!workspace) {
      setMembers([])
      return
    }
    api<WorkspaceMember[]>(`/workspaces/${workspace.id}/members`)
      .then(setMembers)
      .catch((error) => setNotice(error.message))
  }, [workspace])

  useEffect(() => {
    if (!user) return
    const token = new URLSearchParams(location.search).get('invite')
    if (!token) return
    api<{ workspaceId: string; role: string }>(`/invites/${encodeURIComponent(token)}/accept`, { method: 'POST' })
      .then(async (accepted) => {
        const updated = await api<Workspace[]>('/workspaces')
        setWorkspaces(updated)
        const joined = updated.find((item) => item.id === accepted.workspaceId) ?? null
        setWorkspace(joined)
        setNotice(joined ? `Joined ${joined.name} as ${accepted.role}.` : 'Invite accepted.')
        history.replaceState(null, '', location.pathname)
      })
      .catch((error) => {
        setNotice(error instanceof Error ? error.message : 'Could not accept invite')
      })
  }, [user])

  useEffect(() => {
    if (!user) return
    api<typeof notifications>('/notifications')
      .then(setNotifications)
      .catch((error) => setNotice(error.message))
  }, [user])

  useEffect(() => {
    activeBoardRef.current = board
  }, [board])

  useEffect(() => {
    activeWorkspaceRef.current = workspace
  }, [workspace])

  useEffect(() => {
    if (!selectedBoardId) return
    api<ActivityItem[]>(`/boards/${selectedBoardId}/activity`)
      .then((updatedActivity) => {
        if (activeBoardIdRef.current === selectedBoardId) setActivity(updatedActivity)
      })
      .catch((error) => setNotice(error.message))
  }, [selectedBoardId])

  useEffect(() => {
    const nextBoardId = selectedBoardId
    const previousBoardId = activeBoardIdRef.current
    activeBoardIdRef.current = nextBoardId

    const socket = socketRef.current
    if (socket?.readyState === WebSocket.OPEN && previousBoardId !== nextBoardId) {
      if (previousBoardId) socket.send(JSON.stringify({ t: 'unsubscribe', boardId: previousBoardId }))
      if (nextBoardId) {
        socket.send(JSON.stringify({ t: 'subscribe', boardId: nextBoardId }))
      }
    }
  }, [selectedBoardId])

  useEffect(() => {
    if (!userId) return

    let stopped = false
    let reconnectTimer: number | undefined
    let reconnectAttempt = 0
    let currentSocket: WebSocket | null = null
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'

    const connect = () => {
      if (stopped) return
      const socket = new WebSocket(`${protocol}//${location.host}/ws`)
      currentSocket = socket
      socketRef.current = socket

      socket.onopen = () => {
        reconnectAttempt = 0
        setSocketConnected(true)
        const activeBoard = activeBoardRef.current
        const activeWorkspace = activeWorkspaceRef.current
        if (activeBoard) {
          socket.send(JSON.stringify({ t: 'subscribe', boardId: activeBoard.board.id }))
          void refreshBoardData(activeBoard.board.id)
        } else {
          api<NotificationItem[]>('/notifications').then(setNotifications).catch((error) => setNotice(error.message))
        }
        if (activeWorkspace) void refreshWorkspaceData(activeWorkspace.id)
      }
      socket.onmessage = (event) => {
        let message: any
        try {
          message = JSON.parse(event.data)
        } catch {
          setNotice('Received an unreadable live update. Reconnecting may resolve the issue.')
          return
        }

        const activeBoard = activeBoardRef.current
        if (message.t === 'subscribed' && message.boardId === activeBoard?.board.id) {
          setSubscribedBoardId(message.boardId)
        }
        if ((message.t === 'subscribed' || message.t === 'presence') && message.boardId === activeBoard?.board.id) {
          setPresence(message.presence ?? message.users)
        }
        if (message.t === 'error' && message.boardId === activeBoard?.board.id) {
          if (message.code === 404) {
            setBoard(null)
            setActivity([])
            setPresence([])
            setNotice(message.message ?? 'Live access to this board was lost.')
          } else {
            setNotice(message.message ?? 'The live update could not be applied.')
          }
        }
        if (message.t === 'event' && activeBoard && message.boardId === activeBoard.board.id) {
          if (message.ev?.type === 'remove' && message.ev?.entity === 'board') {
            setBoard(null)
            setActivity([])
            setPresence([])
            setNotice('This board was deleted.')
            return
          }
          void refreshBoardData(activeBoard.board.id)
        }
        if (message.t === 'notification') {
          const incoming = message.notification as NotificationItem
          setNotifications((current) => [
            incoming,
            ...current.filter((item) => item.id !== incoming.id),
          ].slice(0, 50))
        }
        if (message.t === 'notificationRead') {
          setNotifications((current) => current.map((item) =>
            item.id === message.notificationId ? { ...item, isRead: 1 } : item,
          ))
        }
        if (message.t === 'workspaceChanged' && message.workspaceId === activeWorkspaceRef.current?.id) {
          void refreshWorkspaceData(message.workspaceId as string)
        }
        if (message.t === 'workspaceRevoked' && message.workspaceId === activeWorkspaceRef.current?.id) {
          setBoard(null)
          setActivity([])
          setPresence([])
          setMembers([])
          setBoards([])
          setWorkspaces((current) => current.filter((item) => item.id !== message.workspaceId))
          setWorkspace(null)
          setNotice('Your access to this workspace was removed.')
        }
        if (message.t === 'role' && activeBoard && message.boardId === activeBoard.board.id) {
          setWorkspace((current) => current && current.id === activeBoard.board.workspaceId
            ? { ...current, role: message.role }
            : current)
        }
        if (message.t === 'revoked' && message.boardId === activeBoard?.board.id) {
          setBoard(null)
          setActivity([])
          setPresence([])
          setMembers([])
          setBoards([])
          setWorkspaces((current) => current.filter((item) => item.id !== message.workspaceId))
          setWorkspace((current) => current?.id === message.workspaceId ? null : current)
          setNotice('Your access to this board was revoked.')
        }
      }
      socket.onclose = () => {
        if (socketRef.current === socket) socketRef.current = null
        setSocketConnected(false)
        setSubscribedBoardId(null)
        setPresence([])
        if (!stopped) {
          const delay = Math.min(30_000, 1_000 * 2 ** reconnectAttempt)
          reconnectAttempt += 1
          reconnectTimer = window.setTimeout(connect, delay)
        }
      }
      socket.onerror = () => socket.close()
    }

    connect()
    return () => {
      stopped = true
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer)
      if (currentSocket) currentSocket.close()
      if (socketRef.current === currentSocket) socketRef.current = null
      setSocketConnected(false)
    }
  }, [userId])

  useEffect(() => {
    if (!editingCardId || !selectedBoardId || !socketConnected) return
    const updateEditingPresence = () => {
      const socket = socketRef.current
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ t: 'editing', boardId: selectedBoardId, cardId: editingCardId }))
      }
    }
    updateEditingPresence()
    const interval = window.setInterval(updateEditingPresence, 10_000)
    return () => window.clearInterval(interval)
  }, [editingCardId, selectedBoardId, socketConnected])

  const authenticate = async (event: FormEvent) => {
    event.preventDefault()
    try {
      const path = authMode === 'login' ? '/auth/login' : '/auth/signup'
      const body = authMode === 'login'
        ? { email, password }
        : { email, name, password }
      const signedIn = await api<User>(path, { method: 'POST', body: JSON.stringify(body) })
      setUser(signedIn)
      setNotice('')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Authentication failed')
    }
  }

  const logout = async () => {
    await api('/auth/logout', { method: 'POST' })
    setUser(null)
    setWorkspace(null)
    setBoard(null)
    setActivity([])
    setPresence([])
    setSelectedCardId(null)
  }

  const openDialog = (next: DialogState, value = '') => {
    setDialog(next)
    setDialogValue(value)
  }

  const closeDialog = () => {
    setDialog(null)
    setDialogValue('')
  }

  const createWorkspace = () => openDialog({ kind: 'workspace' })

  const submitDialog = async (event: FormEvent) => {
    event.preventDefault()
    if (!dialog || !dialogValue.trim()) return
    const title = dialogValue.trim()
    if (dialog.kind !== 'workspace' && !canWrite) {
      setNotice('Your current role does not allow changes here.')
      closeDialog()
      return
    }
    setDialogBusy(true)
    try {
      if (dialog.kind === 'workspace') {
        const created = await api<Workspace>('/workspaces', { method: 'POST', body: JSON.stringify({ name: title }) })
        setWorkspaces((current) => [...current, created])
        setWorkspace(created)
        setBoard(null)
        setActivity([])
        setPresence([])
      } else if (dialog.kind === 'board') {
        if (!workspace) throw new Error('Choose a workspace before creating a board.')
        const created = await api<{ id: string }>(`/workspaces/${workspace.id}/boards`, {
          method: 'POST',
          body: JSON.stringify({ name: title }),
        })
        setBoards((current) => current.some((item) => item.id === created.id)
          ? current
          : [...current, { id: created.id, name: title }])
        await openBoard(created.id)
      } else if (dialog.kind === 'list') {
        if (!board) throw new Error('Choose a board before creating a list.')
        await api(`/boards/${board.board.id}/lists`, { method: 'POST', body: JSON.stringify({ name: title }) })
        await refreshBoardData(board.board.id)
      } else if (dialog.kind === 'card') {
        const mutation = { method: 'POST' as const, path: `/lists/${dialog.listId}/cards`, body: { title } }
        if (!navigator.onLine) {
          await queueMutation(mutation)
          await refreshPending()
          setNotice('Card queued for sync.')
        } else {
          await api(mutation.path, { method: mutation.method, body: JSON.stringify(mutation.body) })
          if (activeBoardIdRef.current) await refreshBoardData(activeBoardIdRef.current)
        }
      }
      closeDialog()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not save changes')
    } finally {
      setDialogBusy(false)
    }
  }

  const inviteRoles = workspace?.role === 'owner' ? ['admin', 'member', 'viewer'] : ['member', 'viewer']
  useEffect(() => {
    if (!inviteRoles.includes(inviteRole)) setInviteRole(inviteRoles[0])
  }, [workspace?.id, workspace?.role])

  const canManageMember = (member: WorkspaceMember) => {
    if (!workspace || member.role === 'owner') return false
    return workspace.role === 'owner' || (
      workspace.role === 'admin' && (roleRank[member.role] ?? 0) < roleRank.admin
    )
  }

  const createInvite = async (event: FormEvent) => {
    event.preventDefault()
    if (!workspace) return
    try {
      const invite = await api<{ token: string; email: string | null; sent: boolean; inviteUrl?: string }>(
        `/workspaces/${workspace.id}/invites`,
        {
          method: 'POST',
          body: JSON.stringify({
            role: inviteRole,
            ...(inviteEmail.trim() ? { email: inviteEmail.trim() } : {}),
          }),
        },
      )
      setInviteLink(invite.inviteUrl ?? `${location.origin}/?invite=${encodeURIComponent(invite.token)}`)
      setInviteEmail('')
      setNotice(invite.sent && invite.email
        ? `Invitation email sent to ${invite.email}. You can also copy the link.`
        : 'Invite link created. Share it with the invited person.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not create invite')
    }
  }

  const copyInviteLink = async () => {
    try {
      await navigator.clipboard.writeText(inviteLink)
      setNotice('Invite link copied.')
    } catch {
      setNotice('Copy failed. Select and copy the invite link manually.')
    }
  }

  const updateMemberRole = async (memberId: string, role: string) => {
    if (!workspace) return
    try {
      await api(`/workspaces/${workspace.id}/members/${memberId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      })
      setMembers(await api<WorkspaceMember[]>(`/workspaces/${workspace.id}/members`))
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not update role')
    }
  }

  const removeMember = async (member: WorkspaceMember) => {
    if (!workspace || !user) return
    const self = member.id === user.id
    const action = self ? 'leave this workspace' : `remove ${member.name} from this workspace`
    if (!window.confirm(`Are you sure you want to ${action}?`)) return
    try {
      await api(`/workspaces/${workspace.id}/members/${member.id}`, { method: 'DELETE' })
      if (self) {
        setWorkspaces((current) => current.filter((item) => item.id !== workspace.id))
        setWorkspace(null)
        setBoard(null)
        setActivity([])
        setPresence([])
        setTeamOpen(false)
      } else {
        setMembers(await api<WorkspaceMember[]>(`/workspaces/${workspace.id}/members`))
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not remove member')
    }
  }

  const openBoard = async (boardId: string) => {
    try {
      const opened = await api<BoardSnapshot>(`/boards/${boardId}`)
      setActivity([])
      setPresence([])
      setSelectedCardId(null)
      setArchivedItems({ lists: [], cards: [] })
      setBoard(opened)
      setBoardView('board')
      activeBoardIdRef.current = boardId
      await refreshArchivedItems(boardId)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not open board')
    }
  }

  const createBoard = () => {
    if (!workspace || !canWrite) return
    openDialog({ kind: 'board' })
  }

  const createList = () => {
    if (!board || !canWrite) return
    openDialog({ kind: 'list' })
  }

  const createCard = (listId: string) => {
    if (!canWrite) return
    openDialog({ kind: 'card', listId })
  }

  const openCard = (cardId: string) => {
    setSelectedCardId(cardId)
  }

  const moveCard = async (cardId: string, listId: string) => {
    if (!canWrite) return
    const mutation = {
      method: 'PATCH' as const,
      path: `/cards/${cardId}/move`,
      body: { listId, afterId: null },
    }
    if (!navigator.onLine) {
      await queueMutation(mutation)
      await refreshPending()
      setNotice('Move queued for sync.')
      return
    }
    try {
      await api(mutation.path, { method: mutation.method, body: JSON.stringify(mutation.body) })
      if (activeBoardIdRef.current) await refreshBoardData(activeBoardIdRef.current)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not move card')
    }
  }

  const undoActivity = async (activityId: string) => {
    if (!board) return
    try {
      await api(`/boards/${board.board.id}/activity/${activityId}/undo`, { method: 'POST' })
      await refreshBoardData(board.board.id)
      setNotice('Change undone.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not undo change')
    }
  }

  const markNotificationRead = async (notificationId: string) => {
    try {
      await api(`/notifications/${notificationId}/read`, { method: 'POST' })
      setNotifications((current) => current.map((item) => item.id === notificationId ? { ...item, isRead: 1 } : item))
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not mark notification as read')
    }
  }

  const renameBoard = async () => {
    if (!board || !canWrite) return
    const name = window.prompt('Board name', board.board.name)
    if (!name?.trim()) return
    try {
      await api(`/boards/${board.board.id}`, { method: 'PATCH', body: JSON.stringify({ name: name.trim() }) })
      await refreshBoardData(board.board.id)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not rename board')
    }
  }

  const archiveBoard = async () => {
    if (!board || !canWrite || !window.confirm(`Archive "${board.board.name}"?`)) return
    const boardId = board.board.id
    try {
      await api(`/boards/${boardId}/archive`, { method: 'POST' })
      setBoard(null)
      setShowArchivedBoards(true)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not archive board')
    }
  }

  const restoreBoard = async (boardId: string) => {
    try {
      await api(`/boards/${boardId}/restore`, { method: 'POST' })
      setShowArchivedBoards(false)
      await openBoard(boardId)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not restore board')
    }
  }

  const deleteBoard = async () => {
    if (!board || workspace?.role === 'member' || workspace?.role === 'viewer') return
    if (!window.confirm(`Permanently delete board "${board.board.name}" and all its data?`)) return
    try {
      await api(`/boards/${board.board.id}`, { method: 'DELETE' })
      setBoard(null)
      setActivity([])
      setSelectedCardId(null)
      if (workspace) await refreshWorkspaceData(workspace.id)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not delete board')
    }
  }

  const renameList = async (listId: string, currentName: string) => {
    const name = window.prompt('List name', currentName)
    if (!name?.trim()) return
    try {
      await api(`/lists/${listId}`, { method: 'PATCH', body: JSON.stringify({ name: name.trim() }) })
      if (board) await refreshBoardData(board.board.id)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not rename list')
    }
  }

  const archiveList = async (listId: string, listName: string) => {
    if (!window.confirm(`Archive list "${listName}"? Its cards will be hidden until the list is restored.`)) return
    try {
      await api(`/lists/${listId}/archive`, { method: 'POST' })
      if (board) {
        await refreshBoardData(board.board.id)
        await refreshArchivedItems(board.board.id)
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not archive list')
    }
  }

  const restoreList = async (listId: string) => {
    try {
      await api(`/lists/${listId}/restore`, { method: 'POST' })
      if (board) {
        await refreshBoardData(board.board.id)
        await refreshArchivedItems(board.board.id)
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not restore list')
    }
  }

  const restoreCard = async (cardId: string) => {
    try {
      await api(`/cards/${cardId}/restore`, { method: 'POST' })
      if (board) {
        await refreshBoardData(board.board.id)
        await refreshArchivedItems(board.board.id)
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not restore card')
    }
  }

  const moveList = async (listId: string, afterId: string | null) => {
    if (!canWrite || listId === afterId) return
    try {
      await api(`/lists/${listId}/move`, { method: 'PATCH', body: JSON.stringify({ afterId }) })
      if (board) await refreshBoardData(board.board.id)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not reorder list')
    }
  }

  const cardMatchesFilters = (card: BoardSnapshot['lists'][number]['cards'][number]) => {
    if (search && !card.title.toLowerCase().includes(search.toLowerCase())) return false
    if (dueOnly && card.dueAt === null) return false
    if (assigneeFilter && !card.assigneeIds.includes(assigneeFilter)) return false
    if (labelFilter && !card.labelIds.includes(labelFilter)) return false
    if (issueTypeFilter && card.issueType !== issueTypeFilter) return false
    if (priorityFilter && card.priority !== priorityFilter) return false
    if (dueFilter !== 'all') {
      if (dueFilter === 'none' && card.dueAt !== null) return false
      if (dueFilter !== 'none') {
        if (card.dueAt === null) return false
        const now = new Date()
        const dueDate = new Date(card.dueAt)
        const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
        const tomorrow = dayStart + 24 * 60 * 60 * 1000
        const weekEnd = dayStart + 7 * 24 * 60 * 60 * 1000
        if (dueFilter === 'overdue' && card.dueAt >= Date.now()) return false
        if (dueFilter === 'today' && (card.dueAt < dayStart || card.dueAt >= tomorrow)) return false
        if (dueFilter === 'week' && (card.dueAt < Date.now() || card.dueAt >= weekEnd)) return false
        if (Number.isNaN(dueDate.getTime())) return false
      }
    }
    return true
  }

  const dialogTitle = dialog ? {
    workspace: 'Create a workspace',
    board: 'Create a board',
    list: 'Create a list',
    card: 'Add a card',
  }[dialog.kind] : ''

  if (authLoading) return <main className="loading">Loading Workloom...</main>

  if (!user) {
    return (
      <main className="auth-shell">
        <form className="auth-card" onSubmit={authenticate}>
          <div className="brand-mark">W</div>
          <h1>Workloom</h1>
          <p>{authMode === 'login' ? 'Sign in to your boards' : 'Create your Workloom account'}</p>
          {authMode === 'signup' && (
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" required />
          )}
          <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email" required />
          <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Password (8+ characters)" required minLength={8} />
          {notice && <div className="notice">{notice}</div>}
          <button type="submit">{authMode === 'login' ? 'Sign in' : 'Create account'}</button>
          <button type="button" className="text-button" onClick={() => setAuthMode(authMode === 'login' ? 'signup' : 'login')}>
            {authMode === 'login' ? 'Create an account' : 'Already have an account?'}
          </button>
        </form>
      </main>
    )
  }

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand"><div className="brand-mark">W</div><strong>Workloom</strong></div>
        <div className="side-heading"><span>Workspaces</span><button onClick={createWorkspace} title="Create workspace">+</button></div>
        <div className="workspace-list">
          {workspaces.map((item) => (
            <button key={item.id} className={workspace?.id === item.id ? 'active' : ''} onClick={() => { setWorkspace(item); setBoard(null); setActivity([]); setPresence([]); setSelectedCardId(null); setShowArchivedBoards(false) }}>
              {item.name}
            </button>
          ))}
        </div>
        {workspace && (
          <>
            <div className="side-heading">
              <span>{showArchivedBoards ? 'Archived boards' : 'Boards'}</span>
              <button
                type="button"
                className="archive-toggle"
                title={showArchivedBoards ? 'Show active boards' : 'Show archived boards'}
                onClick={() => setShowArchivedBoards((value) => !value)}
              >{showArchivedBoards ? '↩' : '…'}</button>
              <button onClick={createBoard} disabled={!canWrite} title={canWrite ? 'Create board' : 'Viewers cannot create boards'}>+</button>
            </div>
            <div className="board-list">
              {boards.map((item) => (
                <div className="board-nav-entry" key={item.id}>
                  <button className={board?.board.id === item.id ? 'active' : ''} onClick={() => void openBoard(item.id)}>{item.name}</button>
                  {item.archived && canWrite && <button type="button" className="restore-nav" onClick={() => void restoreBoard(item.id)}>Restore</button>}
                </div>
              ))}
            </div>
            <button className={`team-toggle${teamOpen ? ' active' : ''}`} onClick={() => setTeamOpen((open) => !open)}>
              Team & invites <span>{members.length}</span>
            </button>
            {teamOpen && (
              <section className="team-panel">
                <strong>Workspace members</strong>
                <div className="member-list">
                  {members.map((member) => {
                    const self = member.id === user.id
                    const mayManage = canManageMember(member)
                    const mayLeave = self && workspace.role !== 'owner'
                    const manageableRoles = ['viewer', 'member', 'admin'].filter((role) =>
                      (roleRank[role] ?? 0) < (roleRank[workspace.role] ?? 0),
                    )
                    return (
                      <div className="member-row" key={member.id}>
                        <div className="member-info">
                          <b>{member.name}{self ? ' (you)' : ''}</b>
                          <small>{member.email}</small>
                        </div>
                        {mayManage ? (
                          <select
                            aria-label={`Role for ${member.name}`}
                            value={member.role}
                            onChange={(event) => void updateMemberRole(member.id, event.target.value)}
                          >
                            {manageableRoles.map((role) => <option key={role} value={role}>{role}</option>)}
                          </select>
                        ) : <span className="member-role">{member.role}</span>}
                        {(mayManage || mayLeave) && (
                          <button
                            className="remove-member"
                            aria-label={self ? 'Leave workspace' : `Remove ${member.name}`}
                            onClick={() => void removeMember(member)}
                          >{self ? 'Leave' : '×'}</button>
                        )}
                      </div>
                    )
                  })}
                </div>
                {(workspace.role === 'owner' || workspace.role === 'admin') && (
                  <form className="invite-form" onSubmit={createInvite}>
                    <strong>Invite someone</strong>
                    <input
                      type="email"
                      value={inviteEmail}
                      onChange={(event) => setInviteEmail(event.target.value)}
                      placeholder="Email to invite (optional)"
                    />
                    <select value={inviteRole} onChange={(event) => setInviteRole(event.target.value)}>
                      {inviteRoles.map((role) => <option key={role} value={role}>{role}</option>)}
                    </select>
                    <button type="submit">{inviteEmail.trim() ? 'Send email invite' : 'Create invite link'}</button>
                    {inviteLink && (
                      <div className="invite-link">
                        <input aria-label="Invite link" readOnly value={inviteLink} onFocus={(event) => event.currentTarget.select()} />
                        <button type="button" onClick={() => void copyInviteLink()}>Copy</button>
                      </div>
                    )}
                  </form>
                )}
              </section>
            )}
          </>
        )}
        <div className="profile">
          <div className="avatar">{user.name.charAt(0).toUpperCase()}</div>
          <div><strong>{user.name}</strong><small>{workspace?.role ?? 'Member'}</small></div>
          <button className="text-button" onClick={logout}>Logout</button>
        </div>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div>
            <strong>{board?.board.name ?? workspace?.name ?? 'Welcome to Workloom'}</strong>
            {workspace && <small>{workspace.name}</small>}
          </div>
          <div className="status">
            <span className={!online ? 'offline' : socketConnected ? 'online' : 'pending'}>
              {!online ? 'Offline' : socketConnected ? 'Live' : 'Connecting…'}
            </span>
            <span className="notification-count">{notifications.filter((item) => !item.isRead).length} new</span>
            {pending > 0 && <span className="pending">{pending} queued</span>}
            {pending > 0 && online && <button onClick={() => void replay()}>Sync now</button>}
          </div>
          {board && (
            <nav className="board-view-tabs" aria-label="Board views">
              <button type="button" className={boardView === 'board' ? 'active' : ''} onClick={() => setBoardView('board')}>Board</button>
              <button type="button" className={boardView === 'backlog' ? 'active' : ''} onClick={() => setBoardView('backlog')}>Backlog &amp; sprints</button>
            </nav>
          )}
          {board && boardView === 'board' && (
            <div className="board-header-tools">
              <div className="board-actions">
                {canWrite && <button type="button" onClick={() => void renameBoard()}>Rename board</button>}
                {canWrite && (board.board.archived
                  ? <button type="button" onClick={() => void restoreBoard(board.board.id)}>Restore board</button>
                  : <button type="button" onClick={() => void archiveBoard()}>Archive board</button>)}
                {(workspace?.role === 'owner' || workspace?.role === 'admin') && (
                  <button type="button" className="danger-button" onClick={() => void deleteBoard()}>Delete board</button>
                )}
              </div>
              <div className="presence-list" title={presence.map((person) => person.name).join(', ')}>
                <span>{presence.length} viewing</span>
                <div className="presence-avatars">
                  {presence.slice(0, 5).map((person) => (
                    <span className={person.editingCardId ? 'presence-avatar editing' : 'presence-avatar'} key={person.id} title={`${person.name}${person.editingCardId ? ' is editing' : ''}`}>
                      {person.name.charAt(0).toUpperCase()}
                    </span>
                  ))}
                  {presence.length > 5 && <span className="presence-more">+{presence.length - 5}</span>}
                </div>
                {presence.some((person) => person.editingCardId) && (
                  <small>{presence.filter((person) => person.editingCardId).map((person) => person.name).join(', ')} editing</small>
                )}
              </div>
            </div>
          )}
        </header>
        {board && (
          <div className="board-tools">
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search cards" />
            <label><input type="checkbox" checked={dueOnly} onChange={(event) => setDueOnly(event.target.checked)} /> Due date only</label>
            <label>Assignee
              <select aria-label="Filter by assignee" value={assigneeFilter} onChange={(event) => setAssigneeFilter(event.target.value)}>
                <option value="">All</option>
                {members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
              </select>
            </label>
            <label>Label
              <select aria-label="Filter by label" value={labelFilter} onChange={(event) => setLabelFilter(event.target.value)}>
                <option value="">All</option>
                {board.labels.map((label) => <option key={label.id} value={label.id}>{label.name}</option>)}
              </select>
            </label>
            <label>Type
              <select aria-label="Filter by issue type" value={issueTypeFilter} onChange={(event) => setIssueTypeFilter(event.target.value)}>
                <option value="">All</option>
                {issueTypes.map((value) => <option key={value} value={value}>{value[0].toUpperCase() + value.slice(1)}</option>)}
              </select>
            </label>
            <label>Priority
              <select aria-label="Filter by priority" value={priorityFilter} onChange={(event) => setPriorityFilter(event.target.value)}>
                <option value="">All</option>
                {priorities.map((value) => <option key={value} value={value}>{value[0].toUpperCase() + value.slice(1)}</option>)}
              </select>
            </label>
            <label>Due
              <select aria-label="Filter by due date" value={dueFilter} onChange={(event) => setDueFilter(event.target.value)}>
                <option value="all">Any</option><option value="overdue">Overdue</option>
                <option value="today">Today</option><option value="week">Next 7 days</option><option value="none">No date</option>
              </select>
            </label>
            <details className="notifications">
              <summary>Notifications ({notifications.filter((item) => !item.isRead).length})</summary>
              <div>
                {notifications.length === 0 ? <small>No notifications</small> : notifications.slice(0, 8).map((item) => (
                  <button key={item.id} className={item.isRead ? '' : 'unread'} onClick={() => void markNotificationRead(item.id)}>{item.message}</button>
                ))}
              </div>
            </details>
          </div>
        )}
        {notice && <div className="notice banner">{notice}<button onClick={() => setNotice('')}>×</button></div>}
        {board && workspace?.role === 'viewer' && (
          <div className="read-only-note" role="status">
            View-only access. Ask a workspace admin to change your role to create or edit cards.
          </div>
        )}
        {board && boardView === 'backlog' ? (
          <Backlog
            board={board}
            canWrite={canWrite}
            onChanged={() => refreshBoardData(board.board.id)}
            onOpenCard={openCard}
          />
        ) : board ? (
          <div className="board">
            {board.lists.map((list, listIndex) => {
              const previousAfterId = listIndex <= 1 ? null : board.lists[listIndex - 2].id
              const nextListId = board.lists[listIndex + 1]?.id
              return (
              <section
                className="list"
                key={list.id}
              >
                <header>
                  <strong>{list.name}</strong>
                  <span>{list.cards.filter(cardMatchesFilters).length}</span>
                  {canWrite && !board.board.archived && <>
                    <button
                      type="button"
                      aria-label={`Move ${list.name} left`}
                      title="Move list left"
                      disabled={listIndex === 0}
                      onClick={() => void moveList(list.id, previousAfterId)}
                    >←</button>
                    <button
                      type="button"
                      aria-label={`Move ${list.name} right`}
                      title="Move list right"
                      disabled={!nextListId}
                      onClick={() => nextListId && void moveList(list.id, nextListId)}
                    >→</button>
                    <button type="button" aria-label={`Rename ${list.name}`} onClick={() => void renameList(list.id, list.name)}>Edit</button>
                    <button type="button" aria-label={`Archive ${list.name}`} onClick={() => void archiveList(list.id, list.name)}>Archive</button>
                  </>}
                </header>
                <div
                  className="card-list"
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    event.preventDefault()
                    if (!canWrite) return
                    const cardId = event.dataTransfer.getData('text/card-id')
                    if (cardId) void moveCard(cardId, list.id)
                  }}
                >
                  {list.cards.filter(cardMatchesFilters).map((card) => (
                    <button
                      className="task-card"
                      draggable={canWrite && !board.board.archived}
                      key={card.id}
                      onDragStart={(event) => event.dataTransfer.setData('text/card-id', card.id)}
                      onClick={() => openCard(card.id)}
                    >
                      <strong>{card.title}</strong>
                      <div className="card-meta">
                        <span className="issue-type">{card.issueType}</span>
                        <span className={`issue-priority ${card.priority}`}>{card.priority}</span>
                        {card.storyPoints !== null && <span>{card.storyPoints} pts</span>}
                        {card.dueAt && <span>Due {new Date(card.dueAt).toLocaleDateString()}</span>}
                        {card.checklist.total > 0 && <span>{card.checklist.done}/{card.checklist.total}</span>}
                        {card.commentCount > 0 && <span>{card.commentCount} comments</span>}
                        {card.labelIds.map((labelId) => {
                          const label = board.labels.find((item) => item.id === labelId)
                          return label && <span key={label.id} style={{ borderLeft: `3px solid ${label.color}` }}>{label.name}</span>
                        })}
                      </div>
                    </button>
                  ))}
                </div>
                <button
                  className="add-card"
                  disabled={!canWrite || board.board.archived}
                  title={canWrite ? 'Add a card' : 'Viewers cannot add cards'}
                  onClick={() => void createCard(list.id)}
                >+ Add card</button>
              </section>
              )
            })}
            <button className="add-list" disabled={!canWrite || board.board.archived} onClick={createList}>
              + Add another list
            </button>
            <details className="archive-panel">
              <summary>Archived items ({archivedItems.lists.length + archivedItems.cards.length})</summary>
              {archivedItems.lists.map((item) => (
                <div className="archive-row" key={item.id}>
                  <span>List: {item.name}</span>
                  {canWrite && <button type="button" onClick={() => void restoreList(item.id)}>Restore</button>}
                </div>
              ))}
              {archivedItems.cards.map((item) => (
                <div className="archive-row" key={item.id}>
                  <button type="button" className="archive-card-link" onClick={() => openCard(item.id)}>Card: {item.title}</button>
                  {canWrite && <button type="button" onClick={() => void restoreCard(item.id)}>Restore</button>}
                </div>
              ))}
              {archivedItems.lists.length + archivedItems.cards.length === 0 && <small>No archived cards or lists.</small>}
            </details>
            <aside className="activity-panel">
              <strong>Activity</strong>
              {activity.length === 0 ? <small>No activity yet</small> : activity.slice(0, 12).map((item) => (
                <div key={item.id} className="activity-row">
                  <div><b>{item.actorName}</b> {item.summary}</div>
                  {item.undo_type && item.actorId === user.id && canWrite && <button onClick={() => void undoActivity(item.id)}>Undo</button>}
                </div>
              ))}
            </aside>
          </div>
        ) : (
          <div className="empty"><h2>{workspace ? 'Choose a board' : 'Choose or create a workspace'}</h2><p>Open a board to collaborate in real time.</p></div>
        )}
      </section>
      {dialog && (
        <div className="dialog-backdrop">
          <form
            className="dialog-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="dialog-title"
            onSubmit={submitDialog}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !dialogBusy) closeDialog()
            }}
          >
            <h2 id="dialog-title">{dialogTitle}</h2>
            <label htmlFor="dialog-value">{dialogTitle}</label>
            <input
              id="dialog-value"
              autoFocus
              required
              value={dialogValue}
              onChange={(event) => setDialogValue(event.target.value)}
              placeholder="Enter a name"
            />
            <div className="dialog-actions">
              <button type="button" disabled={dialogBusy} onClick={closeDialog}>Cancel</button>
              <button type="submit" disabled={dialogBusy || !dialogValue.trim()}>
                {dialogBusy ? 'Saving…' : 'Create'}
              </button>
            </div>
          </form>
        </div>
      )}
      {board && selectedCardId && (
        <CardDetails
          cardId={selectedCardId}
          boardId={board.board.id}
          members={members}
          labels={board.labels}
          userId={user.id}
          canWrite={canWrite && !board.board.archived}
          canAdmin={workspace?.role === 'owner' || workspace?.role === 'admin'}
          onClose={() => setSelectedCardId(null)}
          onChanged={async () => {
            await Promise.all([refreshBoardData(board.board.id), refreshArchivedItems(board.board.id)])
          }}
        />
      )}
    </main>
  )
}

export default App
