import { useEffect, useRef, useState } from 'react'
import type { AssistantStatus, TranscriptSegment } from '../../../shared/types'

interface Props {
  campaignId: string | null
}

type LiveSegment = Pick<TranscriptSegment, 'id' | 'source' | 't0' | 't1' | 'text' | 'wall'>

function fmtWall(wall: string, fallbackTs?: string): string {
  const d = new Date(wall || fallbackTs || '')
  if (Number.isNaN(d.getTime())) return '--:--'
  return d.toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

const STATE_LABEL: Record<AssistantStatus['state'], string> = {
  off: 'vypnuto',
  starting: 'startuji…',
  ready: 'poslouchám',
  error: 'chyba'
}

/** panel 🎙 AI ucho — živý transcript z mic/systémového zvuku (jen pro DM) */
export function AssistantPanel({ campaignId }: Props): React.JSX.Element {
  const [status, setStatus] = useState<AssistantStatus | null>(null)
  const [segments, setSegments] = useState<LiveSegment[]>([])
  const [busy, setBusy] = useState(false)
  const [follow, setFollow] = useState(true)
  const feedRef = useRef<HTMLDivElement>(null)

  // initial status + history
  useEffect(() => {
    window.api.assistantStatus().then(setStatus)
    if (!campaignId) return
    setSegments([])
    window.api
      .assistantSegments(campaignId, { limit: 200 })
      .then((rows) => setSegments(rows.map((r) => ({ id: r.id, source: r.source, t0: r.t0, t1: r.t1, text: r.text, wall: r.wall || r.ts }))))
  }, [campaignId])

  // live push events
  useEffect(() => {
    const offSeg = window.api.onAssistantSegment((seg) => {
      setSegments((prev) => {
        if (prev.some((s) => s.id === seg.id)) return prev
        const next = [...prev, seg]
        return next.length > 600 ? next.slice(next.length - 600) : next
      })
    })
    const offStatus = window.api.onAssistantStatus(setStatus)
    return () => {
      offSeg()
      offStatus()
    }
  }, [])

  // auto-scroll — only when following (user hasn't scrolled up)
  useEffect(() => {
    if (follow && feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight
    }
  }, [segments, follow])

  const onFeedScroll = (): void => {
    const el = feedRef.current
    if (!el) return
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40
    setFollow(atBottom)
  }

  const start = async (): Promise<void> => {
    if (!campaignId) return
    setBusy(true)
    const res = await window.api.assistantStart(campaignId)
    if (!res.ok) {
      setStatus((s) => ({
        state: 'error',
        error: res.error ?? 'start selhal',
        sources: s?.sources ?? { mic: 'off', sys: 'off' },
        startedAt: null
      }))
    }
    setBusy(false)
  }

  const stop = async (): Promise<void> => {
    setBusy(true)
    await window.api.assistantStop()
    setBusy(false)
  }

  /** toggle a capture source auto↔off in settings; restart capture when running */
  const toggleSource = async (kind: 'mic' | 'sys'): Promise<void> => {
    if (!campaignId) return
    const s = await window.api.getSettings()
    const cur = s.assistant[kind === 'mic' ? 'micDevice' : 'sysDevice']
    const next = cur === 'off' ? 'auto' : 'off'
    await window.api.saveSettings({
      ...s,
      assistant: { ...s.assistant, [kind === 'mic' ? 'micDevice' : 'sysDevice']: next }
    })
    const wasRunning = status?.state === 'ready' || status?.state === 'starting'
    if (wasRunning) {
      await window.api.assistantStop()
      await new Promise((r) => setTimeout(r, 800))
      await window.api.assistantStart(campaignId)
    }
  }

  const running = status?.state === 'ready' || status?.state === 'starting'

  return (
    <div className="assistant-panel">
      <div className="assistant-controls">
        <span className={`assistant-state assistant-state-${status?.state ?? 'off'}`}>
          ● {STATE_LABEL[status?.state ?? 'off']}
        </span>
        {running ? (
          <button type="button" onClick={stop} disabled={busy}>
            ⏹ Zastavit
          </button>
        ) : (
          <button type="button" onClick={start} disabled={busy || !campaignId}>
            🎙 Poslouchat
          </button>
        )}
      </div>
      {status && (
        <div className="assistant-sources">
          <button
            type="button"
            className={`assistant-src ${status.sources.mic}`}
            title="mikrofon — klik zapne/vypne kanál (restartuje poslouchání)"
            onClick={() => toggleSource('mic')}
          >
            🎤 mic: {status.sources.mic}
          </button>
          <button
            type="button"
            className={`assistant-src ${status.sources.sys}`}
            title="systémový zvuk (Discord, youtube…) — klik zapne/vypne kanál"
            onClick={() => toggleSource('sys')}
          >
            🔊 systém: {status.sources.sys}
          </button>
        </div>
      )}
      {status?.state === 'error' && (
        <div className="assistant-error">
          <p>{status.error}</p>
          <p className="muted">
            Zkontroluj Nastavení nebo spusť <code>assistant/setup.sh</code> — chybějící venv/model.
          </p>
        </div>
      )}
      {!campaignId && <p className="muted">Otevři kampaň, aby šlo poslouchání spustit.</p>}
      <div className="assistant-feed" ref={feedRef} onScroll={onFeedScroll}>
        {segments.length === 0 && (
          <p className="muted assistant-empty">
            Zatím žádný transcript. Po spuštění se tu objeví přepis řeči z mikrofonu
            (🎤 ty) a systémového zvuku (🔊 hráči na Discordu, hudba…).
          </p>
        )}
        {segments.map((s) => (
          <div key={s.id} className={`assistant-seg assistant-seg-${s.source}`}>
            <span className="assistant-seg-icon">{s.source === 'mic' ? '🎤' : '🔊'}</span>
            <span className="assistant-seg-time">{fmtWall(s.wall)}</span>
            <span className="assistant-seg-text">{s.text}</span>
          </div>
        ))}
      </div>
      {!follow && (
        <button type="button" className="assistant-follow" onClick={() => setFollow(true)}>
          ↓ skočit na nejnovější
        </button>
      )}
    </div>
  )
}
