import { useCallback, useEffect, useRef, useState } from 'react'
import type { DocMeta, SessionEvent, SessionRun } from '../../../shared/types'
import {
  formatLocalTime,
  formatRelativeTime,
  relativeSeconds
} from '../lib/sessionRecap'

interface Props {
  campaignId: string | null
  fileRel: string | null
  docMeta: DocMeta | null
  activeSession: SessionRun | null
  onEndSession: () => Promise<void>
}

const KIND_ICON: Record<SessionEvent['kind'], string> = {
  note: '✎',
  roll: '🎲',
  monster_kill: '☠',
  loot_add: '🎒',
  loot_status: '🎒',
  npc_status: '👤',
  pc_damage: '🩸',
  pc_heal: '💚',
  pc_condition: '🤕',
  combat_start: '⚔',
  combat_end: '🏁',
  combat_event: '⚔',
  time_advance: '⏳'
}

const QUICK_PREFIXES = ['party jedná s ', 'zabili ', 'získali ', 'důležité: ', 'hook: ']

function eventData(event: SessionEvent): Record<string, unknown> {
  try {
    return JSON.parse(event.data) as Record<string, unknown>
  } catch {
    return {}
  }
}

export function SessionLog({
  campaignId,
  fileRel,
  docMeta,
  activeSession,
  onEndSession
}: Props): React.JSX.Element {
  const [events, setEvents] = useState<SessionEvent[]>([])
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const isCurrent =
    !!activeSession && activeSession.campaign === campaignId && activeSession.file_rel === (fileRel ?? '')

  const load = useCallback(async (): Promise<void> => {
    if (!activeSession || !isCurrent) {
      setEvents([])
      return
    }
    setEvents(await window.api.listSessionEvents(activeSession.id))
  }, [activeSession, isCurrent])

  useEffect(() => {
    void load()
    if (!activeSession || !isCurrent) return
    const t = setInterval(() => void load(), 2500)
    return () => clearInterval(t)
  }, [load, activeSession, isCurrent])

  useEffect(() => {
    const focus = (): void => {
      if (isCurrent) inputRef.current?.focus()
    }
    window.addEventListener('dmapp:focus-note', focus)
    return () => window.removeEventListener('dmapp:focus-note', focus)
  }, [isCurrent])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== '/') return
      const target = e.target as HTMLElement | null
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable
      ) {
        return
      }
      if (!isCurrent) return
      e.preventDefault()
      inputRef.current?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [isCurrent])

  const submitNote = async (): Promise<void> => {
    const text = note.trim()
    if (!text || !activeSession || !isCurrent) return
    const res = await window.api.addSessionEvent(activeSession.id, 'note', text, { manual: true })
    if (res.ok) {
      setNote('')
      setError('')
      await load()
    } else {
      setError(res.error)
    }
  }

  const addMonsterKill = async (name: string, count?: number, slug?: string, sectionAnchor?: string): Promise<void> => {
    if (!activeSession || !isCurrent) return
    const text = `Zabili ${name}${count && count > 1 ? ` ×${count}` : ''}`
    const res = await window.api.addSessionEvent(activeSession.id, 'monster_kill', text, {
      name,
      count,
      slug,
      sectionAnchor
    })
    if (res.ok) await load()
    else setError(res.error)
  }

  const monsters = docMeta?.monsters ?? []

  return (
    <div className="session-log">
      <h4 className="panel-h">Live session log</h4>
      {!activeSession && (
        <p className="muted small">Log se založí prvním spuštěním timeru. Poznámka: / → text → Enter.</p>
      )}
      {activeSession && !isCurrent && (
        <div className="session-log-warning">
          <div>
            ● Loguje se jiná session: <strong>{activeSession.title || activeSession.file_rel || activeSession.campaign}</strong>
          </div>
          <button className="ghost small-btn" onClick={() => void onEndSession()}>
            Ukončit starou session
          </button>
        </div>
      )}
      {activeSession && isCurrent && (
        <>
          <div className="session-log-status small">
            <span className="live-dot">●</span> loguje se od {formatLocalTime(activeSession.started_at)}
            <span className="muted"> · {activeSession.title || activeSession.file_rel}</span>
          </div>
          <div className="quick-note-row">
            <input
              ref={inputRef}
              placeholder="Poznámka… (/ pro focus, Enter uloží)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitNote()
                if (e.key === 'Escape') {
                  if (note) setNote('')
                  else inputRef.current?.blur()
                }
              }}
            />
            <button onClick={() => void submitNote()} disabled={!note.trim()}>
              +
            </button>
          </div>
          <div className="quick-chip-row">
            {QUICK_PREFIXES.map((prefix) => (
              <button
                key={prefix}
                className="chip ghost"
                onClick={() => {
                  setNote(prefix)
                  inputRef.current?.focus()
                }}
              >
                {prefix.trim()}
              </button>
            ))}
          </div>
          {monsters.length > 0 && (
            <div className="quick-chip-row monster-kill-row">
              {monsters.map((m, i) => (
                <button
                  key={`${m.name}-${m.sectionAnchor ?? ''}-${i}`}
                  className="chip ghost kill-chip"
                  title="Zapsat zabití do live logu"
                  onClick={() => void addMonsterKill(m.name, m.count, m.slug, m.sectionAnchor)}
                >
                  ☠ {m.name}{m.count && m.count > 1 ? ` ×${m.count}` : ''}
                </button>
              ))}
            </div>
          )}
          {error && <p className="error small">⚠ {error}</p>}
          <div className="session-timeline">
            {[...events].reverse().map((event) => {
              const data = eventData(event)
              return (
                <div key={event.id} className={`session-event kind-${event.kind}`}>
                  <span className="event-icon">{KIND_ICON[event.kind]}</span>
                  <span className="event-time">{formatLocalTime(event.ts)}</span>
                  <span className="event-rel">
                    {formatRelativeTime(relativeSeconds(event.ts, activeSession.started_at))}
                  </span>
                  <div className="event-body">
                    <span>{event.text}</span>
                    {event.kind === 'roll' && typeof data.detail === 'string' && (
                      <span className="event-detail">{data.detail}</span>
                    )}
                  </div>
                  {event.kind !== 'note' && event.kind !== 'monster_kill' && (
                    <span className="auto-badge">auto</span>
                  )}
                </div>
              )
            })}
            {events.length === 0 && <p className="muted small">Zatím žádné události.</p>}
          </div>
        </>
      )}
    </div>
  )
}
