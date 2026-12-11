import { useEffect, useState, type FormEvent } from 'react'
import { api, issueTypes, priorities, type CardActivity, type CardDetail } from './api'

type Props = {
  cardId: string
  boardId: string
  members: { id: string; name: string }[]
  labels: { id: string; name: string; color: string }[]
  userId: string
  canWrite: boolean
  canAdmin: boolean
  onClose: () => void
  onChanged: () => void
}

function localDateValue(timestamp: number | null) {
  if (timestamp === null) return ''
  const date = new Date(timestamp)
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset())
  return date.toISOString().slice(0, 16)
}

export function CardDetails({ cardId, boardId, members, labels, userId, canWrite, canAdmin, onClose, onChanged }: Props) {
  const [detail, setDetail] = useState<CardDetail | null>(null)
  const [activity, setActivity] = useState<CardActivity[]>([])
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [issueType, setIssueType] = useState<CardDetail['issueType']>('task')
  const [priority, setPriority] = useState<CardDetail['priority']>('medium')
  const [storyPoints, setStoryPoints] = useState('')
  const [dueValue, setDueValue] = useState('')
  const [checklistText, setChecklistText] = useState('')
  const [comment, setComment] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = async () => {
    const [card, history] = await Promise.all([
      api<CardDetail>(`/cards/${cardId}`),
      api<CardActivity[]>(`/cards/${cardId}/activity`),
    ])
    setDetail(card)
    setActivity(history)
    setTitle(card.title)
    setDescription(card.description)
    setIssueType(card.issueType)
    setPriority(card.priority)
    setStoryPoints(card.storyPoints?.toString() ?? '')
    setDueValue(localDateValue(card.dueAt))
  }

  useEffect(() => {
    let active = true
    Promise.all([
      api<CardDetail>(`/cards/${cardId}`),
      api<CardActivity[]>(`/cards/${cardId}/activity`),
    ]).then(([card, history]) => {
      if (!active) return
      setDetail(card)
      setActivity(history)
      setTitle(card.title)
      setDescription(card.description)
      setIssueType(card.issueType)
      setPriority(card.priority)
      setStoryPoints(card.storyPoints?.toString() ?? '')
      setDueValue(localDateValue(card.dueAt))
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Could not load card details')
    })
    return () => { active = false }
  }, [cardId])

  const perform = async (action: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await action()
      await load()
      void onChanged()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save this change')
    } finally {
      setBusy(false)
    }
  }

  const saveDetails = async (event: FormEvent) => {
    event.preventDefault()
    if (!detail) return
    const dueAt = dueValue ? Date.parse(dueValue) : null
    const points = storyPoints.trim() === '' ? null : Number(storyPoints)
    const patch: {
      baseRev: number
      title?: string
      description?: string
      issueType?: CardDetail['issueType']
      priority?: CardDetail['priority']
      storyPoints?: number | null
      dueAt?: number | null
    } = {
      baseRev: detail.rev,
    }
    if (title.trim() !== detail.title) patch.title = title.trim()
    if (description !== detail.description) patch.description = description
    if (issueType !== detail.issueType) patch.issueType = issueType
    if (priority !== detail.priority) patch.priority = priority
    if (points !== detail.storyPoints) patch.storyPoints = points
    if (dueAt !== detail.dueAt) patch.dueAt = dueAt
    if (Object.keys(patch).length === 1) return

    setBusy(true)
    setError('')
    try {
      const result = await api<{ conflicts: { field: string; current: unknown }[] }>(`/cards/${cardId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      })
      if (result.conflicts.length) {
        const [fresh, history] = await Promise.all([
          api<CardDetail>(`/cards/${cardId}`),
          api<CardActivity[]>(`/cards/${cardId}/activity`),
        ])
        setDetail(fresh)
        setActivity(history)
        setError(`Conflict detected: ${result.conflicts.map((item) => `${item.field} is now ${String(item.current)}`).join('; ')}. Your text is preserved; review it before saving again.`)
      } else {
        await load()
      }
      void onChanged()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save card details')
    } finally {
      setBusy(false)
    }
  }

  const addChecklistItem = async (event: FormEvent) => {
    event.preventDefault()
    if (!checklistText.trim()) return
    await perform(async () => {
      await api(`/cards/${cardId}/checklist`, { method: 'POST', body: JSON.stringify({ text: checklistText.trim() }) })
      setChecklistText('')
    })
  }

  const addComment = async (event: FormEvent) => {
    event.preventDefault()
    if (!comment.trim()) return
    await perform(async () => {
      await api(`/cards/${cardId}/comments`, { method: 'POST', body: JSON.stringify({ body: comment.trim() }) })
      setComment('')
    })
  }

  const createLabel = async () => {
    const name = window.prompt('New label name')
    if (!name?.trim()) return
    await perform(async () => {
      const label = await api<{ id: string }>(`/boards/${boardId}/labels`, {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), color: '#725df4' }),
      })
      await api(`/cards/${cardId}/labels`, { method: 'POST', body: JSON.stringify({ labelId: label.id }) })
    })
  }

  const undo = (activityId: string) => perform(() =>
    api(`/boards/${boardId}/activity/${activityId}/undo`, { method: 'POST' }),
  )

  const deleteCard = async () => {
    if (!window.confirm(`Permanently delete "${detail?.title}"?`)) return
    setBusy(true)
    setError('')
    try {
      await api(`/cards/${cardId}`, { method: 'DELETE' })
      await onChanged()
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not delete card')
    } finally {
      setBusy(false)
    }
  }

  if (!detail) {
    return (
      <div className="dialog-backdrop">
        <section className="dialog-card card-details" role="dialog" aria-modal="true" aria-label="Card details">
          <p>{error || 'Loading card…'}</p>
          <div className="dialog-actions"><button type="button" onClick={onClose}>Close</button></div>
        </section>
      </div>
    )
  }

  const archived = detail.archived
  const assignedIds = new Set(detail.assignees.map((person) => person.id))
  const attachedLabelIds = new Set(detail.labels.map((label) => label.id))

  return (
    <div className="dialog-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !busy) onClose()
    }}>
      <section className="dialog-card card-details" role="dialog" aria-modal="true" aria-label={`Card: ${detail.title}`}>
        <header className="card-details-heading">
          <h2>{archived ? 'Archived card' : 'Card details'}</h2>
          <button type="button" aria-label="Close card details" onClick={onClose}>×</button>
        </header>
        {error && <div className="notice" role="alert">{error}</div>}
        <form className="card-edit-form" onSubmit={saveDetails}>
          <label>Title<input required maxLength={200} disabled={!canWrite || archived} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
          <label>Issue type
            <select disabled={!canWrite || archived} value={issueType} onChange={(event) => setIssueType(event.target.value as CardDetail['issueType'])}>
              {issueTypes.map((value) => <option key={value} value={value}>{value[0].toUpperCase() + value.slice(1)}</option>)}
            </select>
          </label>
          <label>Priority
            <select disabled={!canWrite || archived} value={priority} onChange={(event) => setPriority(event.target.value as CardDetail['priority'])}>
              {priorities.map((value) => <option key={value} value={value}>{value[0].toUpperCase() + value.slice(1)}</option>)}
            </select>
          </label>
          <label>Story points
            <input
              type="number"
              min={0}
              max={100}
              step={1}
              disabled={!canWrite || archived}
              value={storyPoints}
              onChange={(event) => setStoryPoints(event.target.value)}
            />
          </label>
          <label>Description<textarea maxLength={20000} disabled={!canWrite || archived} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
          <label>Due date<input type="datetime-local" disabled={!canWrite || archived} value={dueValue} onChange={(event) => setDueValue(event.target.value)} /></label>
          {canWrite && !archived && <button type="submit" disabled={busy || !title.trim()}>Save card details</button>}
        </form>

        <section>
          <h3>Assignees</h3>
          {members.map((member) => (
            <label className="detail-choice" key={member.id}>
              <input
                type="checkbox"
                checked={assignedIds.has(member.id)}
                disabled={!canWrite || archived || busy}
                onChange={() => void perform(async () => {
                  if (assignedIds.has(member.id)) {
                    await api(`/cards/${cardId}/assignees/${member.id}`, { method: 'DELETE' })
                  } else {
                    await api(`/cards/${cardId}/assignees`, { method: 'POST', body: JSON.stringify({ userId: member.id }) })
                  }
                })}
              />
              {member.name}
            </label>
          ))}
        </section>

        <section>
          <h3>Labels</h3>
          <div className="detail-labels">
            {labels.map((label) => (
              <label className="detail-choice" key={label.id}>
                <input
                  type="checkbox"
                  checked={attachedLabelIds.has(label.id)}
                  disabled={!canWrite || archived || busy}
                  onChange={() => void perform(async () => {
                    if (attachedLabelIds.has(label.id)) {
                      await api(`/cards/${cardId}/labels/${label.id}`, { method: 'DELETE' })
                    } else {
                      await api(`/cards/${cardId}/labels`, { method: 'POST', body: JSON.stringify({ labelId: label.id }) })
                    }
                  })}
                />
                <span className="label-dot" style={{ backgroundColor: label.color }} />{label.name}
              </label>
            ))}
            {canWrite && !archived && <button type="button" onClick={() => void createLabel()}>+ New label</button>}
          </div>
        </section>

        <section>
          <h3>Checklist</h3>
          {detail.checklist.map((item) => (
            <div className="checklist-row" key={item.id}>
              <label><input
                type="checkbox"
                checked={item.done}
                disabled={!canWrite || archived || busy}
                onChange={() => void perform(() => api(`/checklist/${item.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ done: !item.done }),
                }))}
              />{item.text}</label>
              {canWrite && !archived && <button type="button" aria-label={`Remove ${item.text}`} onClick={() => void perform(() =>
                api(`/checklist/${item.id}`, { method: 'DELETE' }),
              )}>×</button>}
            </div>
          ))}
          {canWrite && !archived && <form className="inline-form" onSubmit={addChecklistItem}>
            <input aria-label="New checklist item" value={checklistText} onChange={(event) => setChecklistText(event.target.value)} placeholder="Add checklist item" />
            <button disabled={busy || !checklistText.trim()}>Add</button>
          </form>}
        </section>

        <section>
          <h3>Comments</h3>
          <div className="comment-list">
            {detail.comments.map((item) => (
              <article className="comment" key={item.id}>
                <b>{item.userName}</b><p>{item.body}</p>
                {(item.userId === userId || canAdmin) && canWrite && !archived && (
                  <button type="button" onClick={() => void perform(() =>
                    api(`/comments/${item.id}`, { method: 'DELETE' }),
                  )}>Delete</button>
                )}
              </article>
            ))}
            {detail.comments.length === 0 && <small>No comments yet.</small>}
          </div>
          {canWrite && !archived && <form className="inline-form comment-form" onSubmit={addComment}>
            <textarea aria-label="Write a comment" value={comment} onChange={(event) => setComment(event.target.value)} placeholder="Write a comment; mention a teammate with @Name" />
            <button disabled={busy || !comment.trim()}>Comment</button>
          </form>}
        </section>

        <section>
          <h3>Card history</h3>
          {activity.length === 0 ? <small>No card history yet.</small> : activity.map((item) => (
            <div className="card-history-row" key={item.id}>
              <span><b>{item.actorName}</b> {item.summary}</span>
              {item.undo_type && item.actorId === userId && canWrite && (
                <button type="button" disabled={busy} onClick={() => void undo(item.id)}>Undo</button>
              )}
            </div>
          ))}
        </section>

        <div className="dialog-actions card-actions">
          {canWrite && (archived
            ? <button type="button" disabled={busy} onClick={() => void perform(() => api(`/cards/${cardId}/restore`, { method: 'POST' }))}>Restore card</button>
            : <button type="button" disabled={busy} onClick={() => void perform(() => api(`/cards/${cardId}/archive`, { method: 'POST' }))}>Archive card</button>)}
          {canWrite && <button type="button" className="danger-button" disabled={busy} onClick={() => void deleteCard()}>Delete card</button>}
          <button type="button" onClick={onClose}>Close</button>
        </div>
      </section>
    </div>
  )
}
