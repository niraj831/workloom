import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, type BoardSnapshot, type User, type Workspace } from './api'
import { pendingCount, queueMutation, replayMutations } from './offline'
import './App.css'

type WorkspaceMember = { id: string; name: string; email: string; role: string }
type PresenceUser = { id: string; name: string; editingCardId: string | null }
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
  const [boards, setBoards] = useState<{ id: string; name: string }[]>([])
  const [board, setBoard] = useState<BoardSnapshot | null>(null)
  const [online, setOnline] = useState(navigator.onLine)
  const [pending, setPending] = useState(0)
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')
  const [dueOnly, setDueOnly] = useState(false)
  const [notifications, setNotifications] = useState<{ id: string; message: string; isRead: number }[]>([])
  const [activity, setActivity] = useState<{ id: string; actorName: string; summary: string; undo_type: string | null }[]>([])
  const [members, setMembers] = useState<WorkspaceMember[]>([])
  const [teamOpen, setTeamOpen] = useState(false)
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState('member')
  const [inviteLink, setInviteLink] = useState('')
  const [presence, setPresence] = useState<PresenceUser[]>([])
  const socketRef = useRef<WebSocket | null>(null)

  const refreshPending = async () => setPending(await pendingCount())

  const replay = async () => {
    if (!navigator.onLine) return
    const conflicts = await replayMutations()
    await refreshPending()
    if (conflicts.length) {
      setNotice(`Sync needs attention: ${conflicts.map((item) => item.message).join('; ')}`)
    } else if (pending > 0) {
      setNotice('Offline changes synced.')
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
    api<{ id: string; name: string }[]>(`/workspaces/${workspace.id}/boards`)
      .then(setBoards)
      .catch((error) => setNotice(error.message))
  }, [workspace])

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
      .catch(() => undefined)
  }, [user])

  useEffect(() => {
    if (!board) {
      setActivity([])
      return
    }
    api<typeof activity>(`/boards/${board.board.id}/activity`)
      .then(setActivity)
      .catch(() => setActivity([]))
  }, [board?.board.id])

  useEffect(() => {
    setPresence([])
    if (!board) {
      socketRef.current = null
      return
    }
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(`${protocol}//${location.host}/ws`)
    socketRef.current = socket
    socket.onopen = () => socket.send(JSON.stringify({ t: 'subscribe', boardId: board.board.id }))
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data)
      if ((message.t === 'subscribed' || message.t === 'presence') && message.boardId === board.board.id) {
        setPresence(message.presence ?? message.users)
      }
      if (message.t === 'event') {
        api<BoardSnapshot>(`/boards/${board.board.id}`).then(setBoard).catch(() => undefined)
      }
      if (message.t === 'role' && message.boardId === board.board.id) {
        setWorkspace((current) => current && current.id === board.board.workspaceId
          ? { ...current, role: message.role }
          : current)
      }
      if (message.t === 'revoked') {
        setBoard(null)
        setNotice('Your access to this board was revoked.')
      }
    }
    return () => {
      socketRef.current = null
      socket.close()
    }
  }, [board?.board.id])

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
  }

  const createWorkspace = async () => {
    const title = window.prompt('Workspace name')
    if (!title) return
    try {
      const created = await api<Workspace>('/workspaces', { method: 'POST', body: JSON.stringify({ name: title }) })
      setWorkspaces((current) => [...current, created])
      setWorkspace(created)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not create workspace')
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
      const invite = await api<{ token: string }>(`/workspaces/${workspace.id}/invites`, {
        method: 'POST',
        body: JSON.stringify({
          role: inviteRole,
          ...(inviteEmail.trim() ? { email: inviteEmail.trim() } : {}),
        }),
      })
      setInviteLink(`${location.origin}/?invite=${encodeURIComponent(invite.token)}`)
      setInviteEmail('')
      setNotice('Invite link created. Share it with the invited person.')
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
      setBoard(await api<BoardSnapshot>(`/boards/${boardId}`))
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not open board')
    }
  }

  const createBoard = async () => {
    if (!workspace) return
    const title = window.prompt('Board name')
    if (!title) return
    try {
      const created = await api<{ id: string }>(`/workspaces/${workspace.id}/boards`, {
        method: 'POST',
        body: JSON.stringify({ name: title }),
      })
      setBoards((current) => [...current, { id: created.id, name: title }])
      await openBoard(created.id)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not create board')
    }
  }

  const createList = async () => {
    if (!board) return
    const title = window.prompt('List name')
    if (!title) return
    try {
      await api(`/boards/${board.board.id}/lists`, { method: 'POST', body: JSON.stringify({ name: title }) })
      setBoard(await api<BoardSnapshot>(`/boards/${board.board.id}`))
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not create list')
    }
  }

  const createCard = async (listId: string) => {
    const title = window.prompt('Card title')
    if (!title) return
    const mutation = {
      method: 'POST' as const,
      path: `/lists/${listId}/cards`,
      body: { title },
    }
    if (!navigator.onLine) {
      await queueMutation(mutation)
      await refreshPending()
      setNotice('Card queued for sync.')
      return
    }
    try {
      await api(mutation.path, { method: mutation.method, body: JSON.stringify(mutation.body) })
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not create card')
    }
  }

  const editCard = async (cardId: string, rev: number, currentTitle: string) => {
    const socket = socketRef.current
    const canEdit = workspace?.role !== 'viewer'
    if (canEdit && socket?.readyState === WebSocket.OPEN && board) {
      socket.send(JSON.stringify({ t: 'editing', boardId: board.board.id, cardId }))
    }
    const title = window.prompt('Edit card title', currentTitle)
    if (canEdit && socket?.readyState === WebSocket.OPEN && board) {
      socket.send(JSON.stringify({ t: 'editing', boardId: board.board.id, cardId: null }))
    }
    if (!title || title === currentTitle) return
    const mutation = {
      method: 'PATCH' as const,
      path: `/cards/${cardId}`,
      body: { baseRev: rev, title },
      baseRev: rev,
    }
    if (!navigator.onLine) {
      await queueMutation(mutation)
      await refreshPending()
      setNotice('Edit queued for sync.')
      return
    }
    try {
      const result = await api<{ conflicts: { field: string; current: unknown }[] }>(mutation.path, {
        method: mutation.method,
        body: JSON.stringify(mutation.body),
      })
      if (result.conflicts.length) {
        setNotice(`Conflict detected: ${result.conflicts.map((item) => `${item.field} is now ${String(item.current)}`).join('; ')}`)
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not edit card')
    }
  }

  const moveCard = async (cardId: string, listId: string) => {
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
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not move card')
    }
  }

  const undoActivity = async (activityId: string) => {
    if (!board) return
    try {
      await api(`/boards/${board.board.id}/activity/${activityId}/undo`, { method: 'POST' })
      setNotice('Change undone.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not undo change')
    }
  }

  const markNotificationRead = async (notificationId: string) => {
    await api(`/notifications/${notificationId}/read`, { method: 'POST' }).catch(() => undefined)
    setNotifications((current) => current.map((item) => item.id === notificationId ? { ...item, isRead: 1 } : item))
  }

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
            <button key={item.id} className={workspace?.id === item.id ? 'active' : ''} onClick={() => { setWorkspace(item); setBoard(null) }}>
              {item.name}
            </button>
          ))}
        </div>
        {workspace && (
          <>
            <div className="side-heading"><span>Boards</span><button onClick={createBoard} title="Create board">+</button></div>
            <div className="board-list">
              {boards.map((item) => (
                <button key={item.id} className={board?.board.id === item.id ? 'active' : ''} onClick={() => void openBoard(item.id)}>{item.name}</button>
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
                      placeholder="Email (optional)"
                    />
                    <select value={inviteRole} onChange={(event) => setInviteRole(event.target.value)}>
                      {inviteRoles.map((role) => <option key={role} value={role}>{role}</option>)}
                    </select>
                    <button type="submit">Create invite link</button>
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
            <span className={online ? 'online' : 'offline'}>{online ? 'Online' : 'Offline'}</span>
            <span className="notification-count">{notifications.filter((item) => !item.isRead).length} new</span>
            {pending > 0 && <span className="pending">{pending} queued</span>}
            {pending > 0 && online && <button onClick={() => void replay()}>Sync now</button>}
          </div>
          {board && (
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
          )}
        </header>
        {board && (
          <div className="board-tools">
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search cards" />
            <label><input type="checkbox" checked={dueOnly} onChange={(event) => setDueOnly(event.target.checked)} /> Due date only</label>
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
        {board ? (
          <div className="board">
            {board.lists.map((list) => (
              <section className="list" key={list.id}>
                <header><strong>{list.name}</strong><span>{list.cards.filter((card) =>
                  (!search || card.title.toLowerCase().includes(search.toLowerCase())) &&
                  (!dueOnly || card.dueAt !== null)
                ).length}</span></header>
                <div
                  className="card-list"
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    event.preventDefault()
                    const cardId = event.dataTransfer.getData('text/card-id')
                    if (cardId) void moveCard(cardId, list.id)
                  }}
                >
                  {list.cards.filter((card) =>
                    (!search || card.title.toLowerCase().includes(search.toLowerCase())) &&
                    (!dueOnly || card.dueAt !== null)
                  ).map((card) => (
                    <button
                      className="task-card"
                      draggable
                      key={card.id}
                      onDragStart={(event) => event.dataTransfer.setData('text/card-id', card.id)}
                      onClick={() => void editCard(card.id, card.rev, card.title)}
                    >
                      <strong>{card.title}</strong>
                      <div className="card-meta">
                        {card.dueAt && <span>Due</span>}
                        {card.checklist.total > 0 && <span>{card.checklist.done}/{card.checklist.total}</span>}
                        {card.commentCount > 0 && <span>{card.commentCount} comments</span>}
                      </div>
                    </button>
                  ))}
                </div>
                <button className="add-card" onClick={() => void createCard(list.id)}>+ Add card</button>
              </section>
            ))}
            <button className="add-list" onClick={createList}>+ Add another list</button>
            <aside className="activity-panel">
              <strong>Activity</strong>
              {activity.length === 0 ? <small>No activity yet</small> : activity.slice(0, 12).map((item) => (
                <div key={item.id} className="activity-row">
                  <div><b>{item.actorName}</b> {item.summary}</div>
                  {item.undo_type && <button onClick={() => void undoActivity(item.id)}>Undo</button>}
                </div>
              ))}
            </aside>
          </div>
        ) : (
          <div className="empty"><h2>{workspace ? 'Choose a board' : 'Choose or create a workspace'}</h2><p>Open a board to collaborate in real time.</p></div>
        )}
      </section>
    </main>
  )
}

export default App
