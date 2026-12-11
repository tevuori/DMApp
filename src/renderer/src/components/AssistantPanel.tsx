import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { AssistantHint, AssistantHintKind, AssistantStatus, ContinuousState, TranscriptCorrection, TranscriptSegment } from '../../../shared/types'

interface Props {
  campaignId: string | null
  fileRel: string | null
}

const QUICK_ACTIONS: { kind: AssistantHintKind; icon: string; label: string; title: string }[] = [
  { kind: 'readaloud', icon: '📖', label: 'Read-aloud', title: 'Návrh read-aloud textu pro aktuální situaci' },
  { kind: 'enemies', icon: '👹', label: 'Enemáci', title: 'Kompozice nepřátel pro improvizované střetnutí' },
  { kind: 'npc', icon: '🧑', label: 'NPC', title: 'Quicksheet NPC vhodného do situace' },
  { kind: 'recap', icon: '❓', label: 'Rekap', title: 'Co se poslední minuty dělo + otevřená vlákna' },
  { kind: 'advice', icon: '💡', label: 'Porad mi', title: 'Rychlá rada co teď (Ctrl+Shift+A)' }
]

const HINT_LABEL: Record<string, string> = {
  readaloud: '📖 Read-aloud',
  enemies: '👹 Enemáci',
  npc: '🧑 NPC quicksheet',
  recap: '❓ Rekapitulace',
  advice: '💡 Rada',
  auto: '🤖 Auto'
}

type LiveSegment = Pick<TranscriptSegment, 'id' | 'source' | 't0' | 't1' | 'text' | 'wall'>

function fmtWall(wall: string, fallbackTs?: string): string {
  let raw = wall || fallbackTs || ''
  // sqlite datetime('now') is "YYYY-MM-DD HH:MM:SS" UTC — not parseable as ISO everywhere
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw)) raw = raw.replace(' ', 'T') + 'Z'
  const d = new Date(raw)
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
export function AssistantPanel({ campaignId, fileRel }: Props): React.JSX.Element {
  const [status, setStatus] = useState<AssistantStatus | null>(null)
  const [segments, setSegments] = useState<LiveSegment[]>([])
  const [busy, setBusy] = useState(false)
  const [follow, setFollow] = useState(true)
  const [hints, setHints] = useState<AssistantHint[]>([])
  const [hintBusy, setHintBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [continuous, setContinuous] = useState<ContinuousState | null>(null)
  const [corrections, setCorrections] = useState<TranscriptCorrection[] | null>(null)
  const [corrOpen, setCorrOpen] = useState(false)
  const [corrFrom, setCorrFrom] = useState('')
  const [corrTo, setCorrTo] = useState('')
  const feedRef = useRef<HTMLDivElement>(null)

  // initial status + history
  useEffect(() => {
    window.api.assistantStatus().then(setStatus)
    if (!campaignId) return
    setSegments([])
    window.api
      .assistantSegments(campaignId, { limit: 200 })
      .then((rows) => setSegments(rows.map((r) => ({ id: r.id, source: r.source, t0: r.t0, t1: r.t1, text: r.text, wall: r.wall || r.ts }))))
    window.api.assistantHints(campaignId).then(setHints)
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
    const offHint = window.api.onAssistantHint((hint) => {
      setHints((prev) => (prev.some((h) => h.id === hint.id) ? prev : [...prev, hint]))
    })
    // single source of truth for the busy indicator — covers hotkey-triggered
    // generations as well as panel button clicks
    const offBusy = window.api.onAssistantHintBusy(setHintBusy)
    const offCont = window.api.onAssistantContinuous(setContinuous)
    window.api.assistantContinuous().then(setContinuous).catch(() => null)
    return () => {
      offSeg()
      offStatus()
      offHint()
      offBusy()
      offCont()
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

  const loadCorrections = (): void => {
    if (!campaignId) return
    window.api.assistantCorrections(campaignId).then(setCorrections).catch(() => setCorrections([]))
  }

  const toggleCorrections = (): void => {
    const next = !corrOpen
    setCorrOpen(next)
    if (next) loadCorrections()
  }

  const addCorrection = (): void => {
    if (!campaignId || !corrFrom.trim() || !corrTo.trim()) return
    window.api
      .assistantCorrectionAdd(campaignId, corrFrom.trim(), corrTo.trim())
      .then(() => {
        setCorrFrom('')
        setCorrTo('')
        loadCorrections()
      })
      .catch(() => {})
  }

  const deleteCorrection = (id: number): void => {
    window.api.assistantCorrectionDelete(id).then(() => loadCorrections()).catch(() => {})
  }

  const toggleContinuous = async (): Promise<void> => {
    const s = await window.api.getSettings()
    await window.api.saveSettings({
      ...s,
      assistant: { ...s.assistant, continuousEnabled: !s.assistant.continuousEnabled }
    })
    // main reconciles the loop on settings save and pushes the new state
  }

  const requestHint = async (kind: AssistantHintKind): Promise<void> => {
    if (!campaignId || hintBusy) return
    setHintBusy(true)
    setNotice('')
    const res = await window.api.assistantHint(campaignId, fileRel, kind)
    if (!res.ok) {
      setNotice(`⚠ ${res.error ?? 'generování selhalo'}`)
      setHintBusy(false)
    }
    // success path: the hint arrives via the assistant:hintNew push event,
    // which clears hintBusy — single update path even for hotkey-triggered hints
  }

  const copyHint = async (hint: AssistantHint): Promise<void> => {
    await navigator.clipboard.writeText(hint.content)
    setNotice('Zkopírováno do schránky.')
  }

  const insertHint = async (hint: AssistantHint): Promise<void> => {
    if (!fileRel) {
      setNotice('⚠ Není otevřený dokument, kam vložit.')
      return
    }
    const res = await window.api.appendFile(fileRel, `\n\n${hint.content}\n`)
    if (res.ok) {
      await window.api.assistantHintStatus(hint.id, 'accepted')
      setHints((prev) => prev.map((h) => (h.id === hint.id ? { ...h, status: 'accepted' } : h)))
      setNotice('Vloženo na konec dokumentu.')
    } else {
      setNotice(`⚠ ${res.error}`)
    }
  }

  const dismissHint = async (hint: AssistantHint): Promise<void> => {
    await window.api.assistantHintStatus(hint.id, 'dismissed')
    setHints((prev) => prev.filter((h) => h.id !== hint.id))
  }

  const running = status?.state === 'ready' || status?.state === 'starting'
  const visibleHints = [...hints].reverse() // newest first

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
      {status?.sourceWarnings && Object.values(status.sourceWarnings).some(Boolean) && (
        <div className="assistant-warning">
          {Object.entries(status.sourceWarnings)
            .filter(([, w]) => w)
            .map(([src, w]) => (
              <p key={src}>⚠ {src === 'mic' ? '🎤' : '🔊'} {w}</p>
            ))}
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
      {campaignId && (
        <div className="assistant-actions">
          {QUICK_ACTIONS.map((q) => (
            <button
              key={q.kind}
              type="button"
              className="assistant-action"
              title={q.title}
              disabled={hintBusy}
              onClick={() => requestHint(q.kind)}
            >
              {q.icon} {q.label}
            </button>
          ))}
          {hintBusy && <span className="assistant-thinking muted">…přemýšlím</span>}
        </div>
      )}
      {notice && <p className="assistant-notice">{notice}</p>}
      {continuous && campaignId && (
        <div className="assistant-continuous">
          <button
            type="button"
            className={`assistant-cont-toggle ${continuous.enabled ? 'on' : ''}`}
            title="Kontinuální režim — asistent sám scanuje transcript a plodí hinty + paměť. Vyžaduje běžící session."
            onClick={() => toggleContinuous()}
          >
            🤖 kontinuální: {continuous.enabled ? 'zap' : 'vyp'}
          </button>
          {continuous.enabled && (
            <span className="assistant-cont-stats muted" title={continuous.memorySummary ? `Paměť session:\n${continuous.memorySummary}` : 'Paměť session zatím prázdná'}>
              {continuous.running
                ? `▶ ${continuous.ticks} scanů`
                : `⏸ ${continuous.reason}`}
              {' · '}{(continuous.budgetUsed / 1000).toFixed(1)}k/{Math.round(continuous.budgetCap / 1000)}k tok
              {continuous.memoryChars > 0 && ` · 🧠 ${(continuous.memoryChars / 1000).toFixed(1)}k`}
            </span>
          )}
        </div>
      )}
      {campaignId && (
        <div className="assistant-corrections">
          <button
            type="button"
            className="assistant-corr-toggle muted"
            title="Korekce přepisu vlastních jmen — jak ASR slyší → jak se jméno píše. Auto řádky nasbírala korekční vrstva, ruční můžeš přidat pro tvrdé přeslechy."
            onClick={toggleCorrections}
          >
            🔤 korekce přepisu {corrOpen ? '▴' : '▾'}
          </button>
          {corrOpen && (
            <div className="assistant-corr-body">
              {(corrections ?? []).length === 0 && (
                <p className="muted assistant-corr-empty">
                  Zatím žádné korekce. Jakmile asistent uslyší jméno entity podobné přeslechu
                  („Pan Marek“ místo „Mirek“), objeví se tu automaticky.
                </p>
              )}
              {(corrections ?? []).map((c) => (
                <div key={c.id} className="assistant-corr-row">
                  <span className="assistant-corr-from">{c.mishearing_fold}</span>
                  <span className="muted">→</span>
                  <span className="assistant-corr-to">{c.canonical}</span>
                  <span className="muted assistant-corr-meta">
                    {c.source === 'auto' ? `auto ·${c.count}×` : 'ruční'}
                  </span>
                  <button type="button" title="Smazat korekci" onClick={() => deleteCorrection(c.id)}>
                    ✕
                  </button>
                </div>
              ))}
              <div className="assistant-corr-add">
                <input
                  value={corrFrom}
                  onChange={(e) => setCorrFrom(e.target.value)}
                  placeholder="jak to slyší (paj)"
                />
                <span className="muted">→</span>
                <input
                  value={corrTo}
                  onChange={(e) => setCorrTo(e.target.value)}
                  placeholder="správně (Kael)"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') addCorrection()
                  }}
                />
                <button type="button" disabled={!corrFrom.trim() || !corrTo.trim()} onClick={addCorrection}>
                  +
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {visibleHints.length > 0 && (
        <div className="assistant-hints">
          {visibleHints.map((h) => (
            <div key={h.id} className={`assistant-hint assistant-hint-${h.status}`}>
              <div className="assistant-hint-head">
                <span className="assistant-hint-kind">{HINT_LABEL[h.kind] ?? h.kind}</span>
                <span className="assistant-hint-time muted">{fmtWall(h.created_at)}</span>
                <span className="assistant-hint-btns">
                  <button type="button" title="Kopírovat do schránky" onClick={() => copyHint(h)}>
                    📋
                  </button>
                  <button
                    type="button"
                    title="Vložit na konec otevřeného dokumentu"
                    disabled={!fileRel}
                    onClick={() => insertHint(h)}
                  >
                    ⤵
                  </button>
                  <button type="button" title="Zahodit" onClick={() => dismissHint(h)}>
                    ✕
                  </button>
                </span>
              </div>
              <div className="assistant-hint-body markdown-body">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{h.content}</ReactMarkdown>
              </div>
            </div>
          ))}
        </div>
      )}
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
