import { useState, type FormEvent } from 'react'
import { api, type BoardSnapshot, type Card } from './api'

type Props = {
  board: BoardSnapshot
  canWrite: boolean
  onChanged: () => Promise<void>
  onOpenCard: (cardId: string) => void
}

export function Backlog({ board, canWrite, onChanged, onOpenCard }: Props) {
  const [name, setName] = useState('')
  const [goal, setGoal] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const cards = board.lists.flatMap((list) =>
    list.cards.map((card) => ({ ...card, statusName: list.name })),
  )
  const sprints = board.sprints ?? []
  const backlog = cards.filter((card) => card.sprintId === null)
  const activeSprint = sprints.find((sprint) => sprint.status === 'active')

  const perform = async (action: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await action()
      await onChanged()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not update sprint planning')
    } finally {
      setBusy(false)
    }
  }

  const createSprint = async (event: FormEvent) => {
    event.preventDefault()
    if (!name.trim()) return
    await perform(async () => {
      await api(`/boards/${board.board.id}/sprints`, {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), goal: goal.trim() }),
      })
      setName('')
      setGoal('')
    })
  }

  const assignCard = (cardId: string, sprintId: string) => perform(() =>
    api(`/cards/${cardId}/sprint`, {
      method: 'PATCH',
      body: JSON.stringify({ sprintId: sprintId || null }),
    }),
  )

  const renderCard = (card: Card & { statusName: string }) => {
    const assignedSprint = sprints.find((sprint) => sprint.id === card.sprintId)
    return (
      <article className="backlog-issue" key={card.id}>
        <button type="button" className="backlog-issue-title" onClick={() => onOpenCard(card.id)}>
          <strong>{card.title}</strong>
          <span>{card.issueType} · {card.priority}{card.storyPoints !== null ? ` · ${card.storyPoints} pts` : ''}</span>
        </button>
        <span className="backlog-issue-status">{card.statusName}</span>
        <select
          aria-label={`Sprint for ${card.title}`}
          value={card.sprintId ?? ''}
          disabled={!canWrite || board.board.archived || busy}
          onChange={(event) => void assignCard(card.id, event.target.value)}
        >
          <option value="">Backlog</option>
          {assignedSprint?.status === 'completed' && (
            <option value={assignedSprint.id} disabled>{assignedSprint.name} (completed)</option>
          )}
          {sprints.filter((sprint) => sprint.status !== 'completed').map((sprint) => (
            <option value={sprint.id} key={sprint.id}>{sprint.name} ({sprint.status})</option>
          ))}
        </select>
      </article>
    )
  }

  const sprintCards = (sprintId: string) => cards.filter((card) => card.sprintId === sprintId)

  return (
    <main className="backlog-view">
      {error && <div className="notice" role="alert">{error}</div>}
      <section className="backlog-section">
        <header className="backlog-section-heading">
          <div><h2>Backlog</h2><span>{backlog.length} issues</span></div>
        </header>
        {backlog.length === 0
          ? <p className="backlog-empty">No issues in the backlog. Create issues on the board, then plan them into a sprint.</p>
          : backlog.map(renderCard)}
      </section>

      {sprints.filter((sprint) => sprint.status !== 'completed').map((sprint) => {
        const issues = sprintCards(sprint.id)
        return (
          <section className="backlog-section" key={sprint.id}>
            <header className="backlog-section-heading">
              <div>
                <h2>{sprint.name}</h2>
                <span>
                  {sprint.status} · {issues.length} issues · {issues.reduce((total, card) => total + (card.storyPoints ?? 0), 0)} points
                  {sprint.endsAt !== null && ` · ends ${new Date(sprint.endsAt).toLocaleDateString()}`}
                </span>
              </div>
              <div className="sprint-actions">
                {sprint.status === 'planned' && (
                  <>
                    <button
                      type="button"
                      disabled={!canWrite || board.board.archived || busy || Boolean(activeSprint)}
                      title={activeSprint ? 'Complete the active sprint first' : 'Start this sprint'}
                      onClick={() => void perform(() => api(`/boards/${board.board.id}/sprints/${sprint.id}/start`, { method: 'POST' }))}
                    >Start sprint</button>
                    <button
                      type="button"
                      disabled={!canWrite || board.board.archived || busy}
                      onClick={() => {
                        if (window.confirm(`Delete "${sprint.name}"? Its issues will return to the backlog.`)) {
                          void perform(() => api(`/boards/${board.board.id}/sprints/${sprint.id}`, { method: 'DELETE' }))
                        }
                      }}
                    >Delete</button>
                  </>
                )}
                {sprint.status === 'active' && (
                  <button
                    type="button"
                    disabled={!canWrite || board.board.archived || busy}
                    onClick={() => {
                      if (window.confirm(`Complete "${sprint.name}"? Its issues will remain in this completed sprint; move unfinished issues back to the backlog individually.`)) {
                        void perform(() => api(`/boards/${board.board.id}/sprints/${sprint.id}/complete`, { method: 'POST' }))
                      }
                    }}
                  >Complete sprint</button>
                )}
              </div>
            </header>
            {sprint.goal && <p className="sprint-goal">{sprint.goal}</p>}
            {issues.length === 0
              ? <p className="backlog-empty">No issues planned yet.</p>
              : issues.map(renderCard)}
          </section>
        )
      })}

      {sprints.some((sprint) => sprint.status === 'completed') && (
        <details className="completed-sprints">
          <summary>Completed sprints</summary>
          {sprints.filter((sprint) => sprint.status === 'completed').map((sprint) => {
            const issues = sprintCards(sprint.id)
            return (
              <section className="backlog-section" key={sprint.id}>
                <header className="backlog-section-heading">
                  <div><h2>{sprint.name}</h2><span>completed · {issues.length} issues</span></div>
                </header>
                {sprint.goal && <p className="sprint-goal">{sprint.goal}</p>}
                {issues.map(renderCard)}
              </section>
            )
          })}
        </details>
      )}

      {canWrite && !board.board.archived && (
        <form className="create-sprint-form" onSubmit={(event) => void createSprint(event)}>
          <h2>Create a sprint</h2>
          <label>Sprint name
            <input maxLength={100} value={name} onChange={(event) => setName(event.target.value)} placeholder="Sprint 1" />
          </label>
          <label>Sprint goal (optional)
            <input maxLength={1000} value={goal} onChange={(event) => setGoal(event.target.value)} placeholder="What should this sprint deliver?" />
          </label>
          <button type="submit" disabled={busy || !name.trim()}>{busy ? 'Saving…' : 'Create sprint'}</button>
        </form>
      )}
    </main>
  )
}
