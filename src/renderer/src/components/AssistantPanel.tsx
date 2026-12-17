import { useEffect, useMemo, useRef, useState } from 'react'
import { CopilotCard } from './CopilotCard'
import { cardMeta } from '../../../shared/copilot'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { AssistantHint, AssistantHintKind, AssistantStatus, ContinuousState, PlayerCharacter, TranscriptCorrection, TranscriptSegment } from '../../../shared/types'
import type { AssistantActionSuggestion } from '../../../shared/assistantActions'
import {
  filterTranscriptSegments,
  hasTranscriptBookmark,
  highlightTextParts,
  transcriptBookmarkData,
  transcriptBookmarkText,
  transcriptSearchMatchIds,
  type TranscriptSourceFilter
} from '../lib/assistantTranscript'
import {
  actionTypeIcon,
  hintActionSuggestions,
  resolveDrMapByTitle,
  resolveDrTokenByLabel,
  resolvePcByName
} from '../lib/assistantActions'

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
  custom: '💬 Vlastní hint',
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
  const [clearBusy, setClearBusy] = useState(false)
  const clearedThrough = useRef(0)
  const [follow, setFollow] = useState(true)
  const [hints, setHints] = useState<AssistantHint[]>([])
  const [hintBusy, setHintBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [continuous, setContinuous] = useState<ContinuousState | null>(null)
  const [corrections, setCorrections] = useState<TranscriptCorrection[] | null>(null)
  const [corrOpen, setCorrOpen] = useState(false)
  const [corrFrom, setCorrFrom] = useState('')
  const [corrTo, setCorrTo] = useState('')
  const [refinement, setRefinement] = useState('')
  const [transcriptQuery, setTranscriptQuery] = useState('')
  const [sourceFilter, setSourceFilter] = useState<TranscriptSourceFilter>('all')
  const [matchCursor, setMatchCursor] = useState(-1)
  const [bookmarkBusyId, setBookmarkBusyId] = useState<number | null>(null)
  const [bookmarkedIds, setBookmarkedIds] = useState<ReadonlySet<number>>(new Set())
  const [pcs, setPcs] = useState<PlayerCharacter[]>([])
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const feedRef = useRef<HTMLDivElement>(null)

  // initial status + history
  useEffect(() => {
    window.api.assistantStatus().then(setStatus)
    setTranscriptQuery('')
    setSourceFilter('all')
    setMatchCursor(-1)
    setBookmarkedIds(new Set())
    setPcs([])
    let cancelled = false
    clearedThrough.current = 0
    setSegments([])
    setHints([])
    if (!campaignId) return
    window.api.listPcs(campaignId).then((rows) => { if (!cancelled) setPcs(rows) }).catch(() => {})
    window.api
      .assistantSegments(campaignId, { limit: 200 })
      .then((rows) => {
        if (cancelled) return
        setSegments((prev) => [...new Map([...rows.map((r) => ({ ...r, wall: r.wall || r.ts })), ...prev]
          .filter((r) => r.id > clearedThrough.current).map((r) => [r.id, r])).values()]
          .sort((a, b) => a.id - b.id).slice(-600))
      }).catch(() => { if (!cancelled) setNotice('Přepis se nepodařilo načíst.') })
    window.api.assistantHints(campaignId).then((rows) => { if (!cancelled) setHints(rows) })
    return () => { cancelled = true }
  }, [campaignId])

  // live push events
  useEffect(() => {
    const offSeg = window.api.onAssistantSegment((seg) => {
      setSegments((prev) => {
        if (!campaignId || seg.id <= clearedThrough.current || prev.some((s) => s.id === seg.id)) return prev
        const next = [...prev, seg]
        return next.length > 600 ? next.slice(next.length - 600) : next
      })
    })
    const offStatus = window.api.onAssistantStatus(setStatus)
    const offState = window.api.onCopilotState?.((snapshot) => {
      if (snapshot.campaign === campaignId) { setHints(snapshot.cards); setHintBusy(snapshot.busy) }
    })
    const offHint = window.api.onAssistantHint((hint) => {
      if (hint.campaign !== campaignId) return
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
      offState?.()
      offBusy()
      offCont()
    }
  }, [campaignId])

  const clearTranscript = async (): Promise<void> => {
    if (!campaignId || clearBusy || !segments.length) return
    const throughId = Math.max(...segments.map((s) => s.id))
    if (!window.confirm('Trvale vymazat dosavadní přepis této kampaně? Nové věty se budou dál přidávat. Nápovědy, paměť a poznámky v logu zůstanou zachované.')) return
    setClearBusy(true)
    try {
      await window.api.assistantClearTranscript(campaignId, throughId)
      clearedThrough.current = throughId
      setSegments((prev) => prev.filter((s) => s.id > throughId))
      setMatchCursor(-1)
      setFollow(true)
    } catch {
      setNotice('Přepis se nepodařilo vymazat.')
    } finally {
      setClearBusy(false)
    }
  }

  const filteredSegments = useMemo(
    () => filterTranscriptSegments(segments, sourceFilter).slice().sort((a, b) => b.id - a.id),
    [segments, sourceFilter]
  )
  const searchMatchIds = useMemo(
    () => transcriptSearchMatchIds(filteredSegments, transcriptQuery),
    [filteredSegments, transcriptQuery]
  )
  const searchMatchSet = useMemo(() => new Set(searchMatchIds), [searchMatchIds])

  useEffect(() => {
    setMatchCursor(-1)
  }, [transcriptQuery, sourceFilter])

  const scrollToMatch = (index: number): void => {
    const id = searchMatchIds[index]
    if (id === undefined) return
    setMatchCursor(index)
    setFollow(false)
    // Wait one frame so a just-changed source filter can render the target row.
    requestAnimationFrame(() => {
      document.getElementById(`assistant-segment-${id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    })
  }

  const jumpTranscriptMatch = (direction: 1 | -1): void => {
    if (!searchMatchIds.length) return
    const next = matchCursor < 0
      ? (direction === 1 ? 0 : searchMatchIds.length - 1)
      : (matchCursor + direction + searchMatchIds.length) % searchMatchIds.length
    scrollToMatch(next)
  }

  // auto-scroll — only when following (user hasn't scrolled up or jumped to a hit)
  useEffect(() => {
    if (follow && feedRef.current) {
      feedRef.current.scrollTop = 0
    }
  }, [filteredSegments[0]?.id, follow])

  const onFeedScroll = (): void => {
    const el = feedRef.current
    if (!el) return
    const atBottom = el.scrollTop < 40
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
    const promptHint = refinement.trim()
    setHintBusy(true)
    setNotice('')
    const res = await window.api.assistantHint(campaignId, fileRel, kind, promptHint || undefined)
    if (res.ok) {
      // Consume the refinement only after a successful submit. If the DM kept
      // typing during generation, do not delete the newer unfinished text.
      if (promptHint) {
        setRefinement((cur) => (cur.trim() === promptHint ? '' : cur))
      }
    } else {
      setNotice(`⚠ ${res.error ?? 'generování selhalo'}`)
      // A refused concurrent request must not extinguish the busy indicator of
      // the generation actually in flight; its assistant:hintBusy event will.
      if (!res.busy) setHintBusy(false)
    }
    // success path: the hint arrives via the assistant:hintNew push event,
    // which clears hintBusy — single update path even for hotkey-triggered hints
  }

  const submitCustomHint = (): void => {
    if (!refinement.trim() || hintBusy) return
    void requestHint('custom')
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

  const sendHintToDiscord = async (hint: AssistantHint): Promise<void> => {
    if (actionBusy) return
    const key = `discord:${hint.id}`
    setActionBusy(key)
    setNotice('')
    try {
      const preview = hint.content.length > 700 ? `${hint.content.slice(0, 700)}…` : hint.content
      if (!window.confirm(`Poslat tento text na Discord hráčům?\n\n${preview}`)) return
      const res = await window.api.discordSend(hint.content)
      setNotice(res.ok ? '📣 Text byl poslán na Discord.' : `⚠ Discord: ${res.error}`)
    } catch (err) {
      setNotice(`⚠ Discord zprávu se nepodařilo odeslat: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setActionBusy(null)
    }
  }

  const executeHintAction = async (
    action: AssistantActionSuggestion,
    key: string
  ): Promise<void> => {
    if (!campaignId || actionBusy) return
    setActionBusy(key)
    setNotice('')
    try {
      switch (action.type) {
        case 'add_hook': {
          const hookText = action.hookText ?? ''
          if (!hookText) {
            setNotice('⚠ Návrh hooku nemá text — ignorováno.')
            return
          }
          const target = action.pc ? ` k PC „${action.pc}“` : ''
          if (!window.confirm(`Zapsat hook${target}?\n\n${hookText}`)) return
          await window.api.addHook(campaignId, action.pc ?? '', hookText)
          setNotice('🪝 Hook byl zapsán mezi otevřené hooky.')
          return
        }
        case 'damage_pc':
        case 'heal_pc': {
          const amount = action.amount ?? 0
          const freshPcs = await window.api.listPcs(campaignId)
          setPcs(freshPcs)
          const resolution = resolvePcByName(freshPcs, action.pc)
          if (!resolution.item) {
            const names = resolution.matches.map((pc) => pc.name).join(', ')
            setNotice(
              resolution.status === 'ambiguous'
                ? `⚠ PC „${action.pc}“ je nejednoznačné (${names}) — akce nebyla provedena.`
                : `⚠ PC „${action.pc}“ se v družině nenašlo — akce nebyla provedena.`
            )
            return
          }
          const pc = resolution.item
          const damage = action.type === 'damage_pc'
          const verb = damage ? `Odebrat ${amount} HP` : `Přidat ${amount} HP`
          const reason = action.reason ? `\n\nDůvod z hintu: ${action.reason}` : ''
          if (!window.confirm(`${verb} postavě ${pc.name}?\nAktuálně ${pc.hp}/${pc.maxHp} HP.${reason}`)) return
          const updated = damage
            ? await window.api.damagePc(pc.id, amount)
            : await window.api.healPc(pc.id, amount)
          if (!updated) {
            setNotice('⚠ PC zásah se nepodařilo zapsat.')
            return
          }
          setPcs((prev) => prev.map((row) => (row.id === updated.id ? updated : row)))
          setNotice(`${damage ? '⚔ Damage' : '✚ Léčení'} zapsáno: ${updated.name} má ${updated.hp}/${updated.maxHp} HP. Otevřené combaty synchronizuje DB.`)
          return
        }
        case 'dr_reveal_token':
        case 'dr_hide_token': {
          const activeRes = await window.api.drGetActiveMap()
          if (!activeRes.ok) {
            setNotice(`⚠ DR aktivní mapu nejde načíst: ${activeRes.error}`)
            return
          }
          if (!activeRes.data) {
            setNotice('⚠ V Dungeon Revealeru není aktivní žádná mapa — token akce nebyla provedena.')
            return
          }
          const map = activeRes.data
          const resolution = resolveDrTokenByLabel(map.tokens, action.token)
          if (!resolution.item) {
            const labels = resolution.matches.map((token) => token.label).join(', ')
            setNotice(
              resolution.status === 'ambiguous'
                ? `⚠ Token „${action.token}“ je na mapě nejednoznačný (${labels}) — akce nebyla provedena.`
                : `⚠ Token „${action.token}“ se na aktivní mapě „${map.title}“ nenašel.`
            )
            return
          }
          const token = resolution.item
          const visible = action.type === 'dr_reveal_token'
          if (token.isVisibleForPlayers === visible) {
            setNotice(`Token „${token.label}“ už je ${visible ? 'odkrytý' : 'skrytý'}.`)
            return
          }
          const verb = visible ? 'Odkrýt' : 'Skrýt'
          const reason = action.reason ? `\n\nDůvod z hintu: ${action.reason}` : ''
          if (!window.confirm(`${verb} token „${token.label}“ hráčům na mapě „${map.title}“?${reason}`)) return
          const updated = await window.api.drUpdateToken(map.id, token.id, { isVisibleForPlayers: visible })
          setNotice(
            updated.ok
              ? `${visible ? '👁 Token odkryt' : '🫥 Token skryt'}: ${token.label} na mapě ${map.title}.`
              : `⚠ DR token akce selhala: ${updated.error}`
          )
          return
        }
        case 'dr_activate_map': {
          const listRes = await window.api.drListMaps()
          if (!listRes.ok) {
            setNotice(`⚠ DR seznam map nejde načíst: ${listRes.error}`)
            return
          }
          const resolution = resolveDrMapByTitle(listRes.data, action.map)
          if (!resolution.item) {
            const titles = resolution.matches.map((map) => map.title).join(', ')
            setNotice(
              resolution.status === 'ambiguous'
                ? `⚠ Mapa „${action.map}“ je nejednoznačná (${titles}) — nebyla aktivována.`
                : `⚠ Mapu „${action.map}“ se v Dungeon Revealeru nepodařilo najít.`
            )
            return
          }
          const map = resolution.item
          if (map.isActive) {
            setNotice(`Mapa „${map.title}“ už je aktivní.`)
            return
          }
          const reason = action.reason ? `\n\nDůvod z hintu: ${action.reason}` : ''
          if (!window.confirm(`Aktivovat mapu „${map.title}“ pro hráče v Dungeon Revealeru?${reason}`)) return
          const result = await window.api.drSetActiveMap(map.id)
          setNotice(result.ok ? `🗺 Mapa aktivována: ${map.title}.` : `⚠ Aktivace mapy selhala: ${result.error}`)
          return
        }
        case 'send_discord': {
          const content = action.content ?? ''
          if (!content) {
            setNotice('⚠ Discord návrh nemá text — ignorován.')
            return
          }
          const preview = content.length > 700 ? `${content.slice(0, 700)}…` : content
          if (!window.confirm(`Poslat na Discord hráčům?\n\n${preview}`)) return
          const res = await window.api.discordSend(content)
          setNotice(res.ok ? '📣 Navržený text byl poslán na Discord.' : `⚠ Discord: ${res.error}`)
          return
        }
      }
    } catch (err) {
      setNotice(`⚠ Akci se nepodařilo provést: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setActionBusy(null)
    }
  }

  const bookmarkSegment = async (segment: LiveSegment): Promise<void> => {
    if (!campaignId || bookmarkBusyId !== null) return
    setBookmarkBusyId(segment.id)
    setNotice('')
    try {
      const active = await window.api.getActiveSession()
      if (!active || active.campaign !== campaignId) {
        setNotice('⚠ Záložka do logu vyžaduje běžící session této kampaně.')
        return
      }
      const existingEvents = await window.api.listSessionEvents(active.id)
      if (hasTranscriptBookmark(existingEvents, segment.id)) {
        setBookmarkedIds((prev) => new Set(prev).add(segment.id))
        setNotice('Tento úsek už je v live session logu.')
        return
      }
      const res = await window.api.addSessionEvent(
        active.id,
        'note',
        transcriptBookmarkText(segment, fmtWall(segment.wall)),
        transcriptBookmarkData(segment)
      )
      if (res.ok) {
        setBookmarkedIds((prev) => new Set(prev).add(segment.id))
        setNotice('🔖 Zapsáno do live session logu.')
      } else {
        setNotice(`⚠ ${res.error}`)
      }
    } catch (err) {
      setNotice(`⚠ Záložku se nepodařilo zapsat: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBookmarkBusyId(null)
    }
  }

  const running = status?.state === 'ready' || status?.state === 'starting'
  const visibleHints = [...hints].reverse() // newest first
  const activeMatchId = matchCursor >= 0 ? searchMatchIds[matchCursor] : undefined

  return (
    <div className="assistant-panel">
      <div className="assistant-controls">
        <button type="button" disabled={!campaignId} onClick={() => { if (campaignId) void window.api.copilotOpen(campaignId, fileRel).catch(e => setNotice(String(e))) }}>Otevřít kopilota</button>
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
        <div className="assistant-refine">
          <textarea
            rows={2}
            value={refinement}
            aria-label="Upřesnění AI hintu"
            placeholder="Upřesni / co řešit… Enter = vlastní hint, quick akce ho použijí jako kontext"
            onChange={(e) => setRefinement(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                submitCustomHint()
              } else if (e.key === 'Escape' && refinement) {
                setRefinement('')
              }
            }}
          />
          <button
            type="button"
            className="assistant-refine-submit"
            title="Vygenerovat vlastní hint z napsaného upřesnění"
            disabled={hintBusy || !refinement.trim()}
            onClick={submitCustomHint}
          >
            {hintBusy ? '…' : '💬 Hint'}
          </button>
        </div>
      )}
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
            <>
              <span className="assistant-cont-stats muted">
                {continuous.running
                  ? `▶ ${continuous.ticks} scanů`
                  : `⏸ ${continuous.reason}`}
                {' · '}{(continuous.budgetUsed / 1000).toFixed(1)}k/{Math.round(continuous.budgetCap / 1000)}k tok
                {continuous.memoryChars > 0 && ` · 🧠 ${(continuous.memoryChars / 1000).toFixed(1)}k`}
              </span>
              <details className="assistant-memory">
                <summary>
                  🧠 paměť session {continuous.memoryChars > 0 ? `(${(continuous.memoryChars / 1000).toFixed(1)}k znaků)` : '(zatím prázdná)'}
                </summary>
                <div className="assistant-memory-body">
                  {continuous.memorySummary
                    ? continuous.memorySummary
                    : 'Asistent zatím nemá kondenzovanou paměť — vytvoří se po několika scanů z transcriptu.'}
                </div>
              </details>
            </>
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
          {visibleHints.map((h) => {
            if (cardMeta(h)?.requestId) return <CopilotCard key={h.id} hint={h} />
            const suggestions = hintActionSuggestions(h)
            return (
            <div key={h.id} className={`assistant-hint assistant-hint-${h.status}`}>
              <div className="assistant-hint-head">
                <span className="assistant-hint-kind">{HINT_LABEL[h.kind] ?? h.kind}</span>
                <span className="assistant-hint-time muted">{fmtWall(h.created_at)}</span>
                <span className="assistant-hint-btns">
                  <button
                    type="button"
                    title="Poslat hint/read-aloud na Discord hráčům (s potvrzením)"
                    disabled={actionBusy !== null}
                    onClick={() => void sendHintToDiscord(h)}
                  >
                    📣
                  </button>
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
              {suggestions.length > 0 && (
                <div className="assistant-suggestions" aria-label="Navržené akce k potvrzení">
                  {suggestions.map((action, index) => {
                    const key = `${h.id}:${index}`
                    return (
                      <button
                        key={key}
                        type="button"
                        className="assistant-suggestion"
                        title={`${action.reason ? `${action.reason}\n` : ''}Akce se nikdy neprovede automaticky — nejdřív ji potvrdíš.`}
                        disabled={actionBusy !== null}
                        onClick={() => void executeHintAction(action, key)}
                      >
                        {actionBusy === key ? '…' : actionTypeIcon(action.type)} {action.label}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
            )
          })}
        </div>
      )}
      <div className="assistant-transcript-tools">
        <div className="assistant-filter-row">
          <strong>Přepis session</strong>
          <span className="muted">Nejnovější nahoře · {segments.length} úseků</span>
          <button type="button" disabled={!segments.length || clearBusy} onClick={() => void clearTranscript()}>
            {clearBusy ? 'Mažu…' : 'Vymazat přepis'}
          </button>
        </div>
        <div className="assistant-search-row">
          <input
            value={transcriptQuery}
            aria-label="Hledat v transcriptu"
            placeholder="Hledat v transcriptu…"
            onChange={(e) => setTranscriptQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                jumpTranscriptMatch(e.shiftKey ? -1 : 1)
              } else if (e.key === 'Escape' && transcriptQuery) {
                setTranscriptQuery('')
              }
            }}
          />
          <span className={`assistant-search-count ${transcriptQuery && !searchMatchIds.length ? 'no-hit' : ''}`}>
            {transcriptQuery
              ? searchMatchIds.length
                ? `${searchMatchIds.length} shod`
                : 'bez shody'
              : ''}
          </span>
          <button type="button" title="Předchozí výsledek (Shift+Enter)" disabled={!searchMatchIds.length} onClick={() => jumpTranscriptMatch(-1)}>
            ↑
          </button>
          <button type="button" title="Další výsledek (Enter)" disabled={!searchMatchIds.length} onClick={() => jumpTranscriptMatch(1)}>
            ↓
          </button>
        </div>
        <div className="assistant-filter-row" aria-label="Filtr kanálu transcriptu">
          {([
            ['all', 'Vše'],
            ['mic', '🎤 DM'],
            ['sys', '🔊 hráči']
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={sourceFilter === value ? 'active' : ''}
              onClick={() => setSourceFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="assistant-feed" ref={feedRef} onScroll={onFeedScroll}>
        {segments.length === 0 && (
          <p className="muted assistant-empty">
            Zatím žádný transcript. Po spuštění se tu objeví přepis řeči z mikrofonu
            (🎤 ty) a systémového zvuku (🔊 hráči na Discordu, hudba…).
          </p>
        )}
        {segments.length > 0 && filteredSegments.length === 0 && (
          <p className="muted assistant-empty">Pro zvolený kanál zatím nic není.</p>
        )}
        {filteredSegments.map((s) => (
          <div
            key={s.id}
            id={`assistant-segment-${s.id}`}
            className={`assistant-seg assistant-seg-${s.source} ${searchMatchSet.has(s.id) ? 'search-hit' : ''} ${activeMatchId === s.id ? 'search-current' : ''}`}
          >
            <span className="assistant-seg-icon">{s.source === 'mic' ? '🎤' : '🔊'}</span>
            <span className="assistant-seg-time">{fmtWall(s.wall)}</span>
            <span className="assistant-seg-text">
              {highlightTextParts(s.text, transcriptQuery).map((part, i) =>
                part.match ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>
              )}
            </span>
            <button
              type="button"
              className="assistant-bookmark"
              title={bookmarkedIds.has(s.id) ? 'Už zapsáno v live session logu' : 'Zapsat tento úsek jako poznámku do live session logu'}
              disabled={bookmarkBusyId === s.id || bookmarkedIds.has(s.id)}
              onClick={() => void bookmarkSegment(s)}
            >
              {bookmarkBusyId === s.id ? '…' : bookmarkedIds.has(s.id) ? '✓' : '🔖'}
            </button>
          </div>
        ))}
      </div>
      {!follow && (
        <button type="button" className="assistant-follow" onClick={() => setFollow(true)}>
          ↑ skočit na nejnovější
        </button>
      )}
    </div>
  )
}
