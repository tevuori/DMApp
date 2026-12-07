import { useCallback, useEffect, useState } from 'react'
import type { CanonEvent, CanonFact, ContradictionResult } from '../../../shared/types'
import {
  canonEventLabel,
  findSimilarFacts,
  mergeFactTexts,
  parseSourceRef,
  type SimilarMatch
} from '../../../shared/canonWorkflow'
import { formatLocalTime } from '../lib/sessionRecap'

interface Props {
  campaignId: string | null
  fileRel: string | null
  onOpenFile: (campId: string, rel: string, anchor?: string) => void
}

/** inline source reference link — opens the document (and anchor) it points to */
function SourceLink({
  sourceRef,
  campaignId,
  onOpenFile
}: {
  sourceRef: string
  campaignId: string
  onOpenFile: Props['onOpenFile']
}): React.JSX.Element | null {
  const parsed = parseSourceRef(sourceRef)
  if (!parsed) return null
  return (
    <button
      className="ghost small-btn canon-src"
      title={`Otevřít zdroj: ${sourceRef}`}
      onClick={() => onOpenFile(campaignId, parsed.file, parsed.anchor)}
    >
      ⤴ {parsed.file.split('/').pop()}
      {parsed.anchor ? `#${parsed.anchor}` : ''}
      {parsed.line ? `:${parsed.line}` : ''}
    </button>
  )
}

/** expandable audit trail of one fact */
function CanonTimeline({ factId }: { factId: number }): React.JSX.Element {
  const [events, setEvents] = useState<CanonEvent[] | null>(null)
  useEffect(() => {
    window.api.listCanonEvents(factId).then(setEvents)
  }, [factId])
  if (!events) return <p className="muted small">…</p>
  if (events.length === 0) return <p className="muted small">Bez záznamu historie.</p>
  return (
    <ul className="canon-timeline">
      {events.map((ev) => (
        <li key={ev.id}>
          <span className="canon-ev-kind">{canonEventLabel(ev.kind)}</span>{' '}
          <span className="muted">
            {formatLocalTime(ev.ts)}
            {ev.session ? ` · ${ev.session}` : ''}
            {ev.source ? ` · ${ev.source}` : ''}
          </span>
          {ev.detail && <div className="muted small canon-ev-detail">„{ev.detail}“</div>}
        </li>
      ))}
    </ul>
  )
}

interface PendingAdd {
  text: string
  dupes: SimilarMatch[]
}

export function CanonPanel({ campaignId, fileRel, onOpenFile }: Props): React.JSX.Element {
  const [facts, setFacts] = useState<CanonFact[]>([])
  const [draft, setDraft] = useState('')
  const [session, setSession] = useState('')
  const [notice, setNotice] = useState('')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editText, setEditText] = useState('')
  const [historyId, setHistoryId] = useState<number | null>(null)
  const [pendingAdd, setPendingAdd] = useState<PendingAdd | null>(null)
  /** contradiction warning waiting for a user decision */
  const [conflict, setConflict] = useState<{
    fact: CanonFact
    result: ContradictionResult
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [pc, setPc] = useState('')
  const [pcs, setPcs] = useState<{ name: string }[]>([])

  useEffect(() => {
    if (campaignId) window.api.listPcs(campaignId).then(setPcs)
  }, [campaignId])

  const reload = useCallback((): void => {
    if (campaignId) window.api.listCanon(campaignId).then(setFacts)
  }, [campaignId])
  useEffect(reload, [reload])

  if (!campaignId) return <p className="muted">Vyber kampaň.</p>

  const insertFact = async (
    text: string,
    status: 'confirmed' | 'proposed',
    afterInsert?: (id: number) => void
  ): Promise<void> => {
    const id = (await window.api.addCanon({
      campaign: campaignId,
      session,
      fact: text,
      status,
      source: 'manual',
      source_ref: fileRel ?? '',
      pc: pc.trim()
    })) as number
    reload()
    afterInsert?.(id)
  }

  /** add flow with exact/near duplicate detection */
  const tryAdd = async (force = false): Promise<void> => {
    const text = draft.trim()
    if (!text) return
    if (!force) {
      const dupes = findSimilarFacts(text, facts)
      const exact = dupes.filter((d) => d.kind === 'exact')
      if (exact.length > 0) {
        setNotice(
          `Duplicita přeskočena — fakt už v kanonu je: „${exact[0].fact}“`
        )
        setDraft('')
        return
      }
      if (dupes.length > 0) {
        setPendingAdd({ text, dupes })
        return
      }
    }
    setPendingAdd(null)
    await insertFact(text, 'confirmed')
    setDraft('')
    setNotice('Fakt přidán do kanonu.')
  }

  /**
   * Merge the pending draft into an existing fact: the draft is inserted
   * first so the real merge path leaves a proper audit trail (merged-in
   * event on the surviving fact).
   */
  const doMerge = async (dupe: SimilarMatch): Promise<void> => {
    if (!pendingAdd) return
    const merged = mergeFactTexts(dupe.fact, pendingAdd.text)
    const newId = (await window.api.addCanon({
      campaign: campaignId,
      session,
      fact: pendingAdd.text,
      status: 'proposed',
      source: 'manual',
      source_ref: fileRel ?? '',
      pc: pc.trim()
    })) as number
    await window.api.mergeCanon(dupe.id, newId, merged)
    setPendingAdd(null)
    setDraft('')
    setNotice(`Sloučeno do existujícího faktu: „${merged}“`)
    reload()
  }

  /** confirm toggle with LLM contradiction check when confirming */
  const toggleStatus = async (f: CanonFact): Promise<void> => {
    if (f.status === 'confirmed') {
      await window.api.setCanonStatus(f.id, 'proposed')
      reload()
      return
    }
    setBusy(true)
    const result = (await window.api.checkCanonContradiction(campaignId, f.fact)) as ContradictionResult
    setBusy(false)
    if (result.ok && result.conflicts.length > 0) {
      setConflict({ fact: f, result })
      return
    }
    if (!result.ok && result.unavailable) {
      setNotice('Kontrola rozporů nedostupná (LLM) — fakt potvrzen bez kontroly.')
    }
    await window.api.setCanonStatus(f.id, 'confirmed')
    reload()
  }

  const confirmAnyway = async (): Promise<void> => {
    if (!conflict) return
    await window.api.setCanonStatus(conflict.fact.id, 'confirmed')
    setConflict(null)
    setNotice('Fakt potvrzen přes rozpor s kanonem.')
    reload()
  }

  return (
    <div className="canon-panel">
      <div className="canon-add">
        <input
          placeholder="session (např. c3)"
          value={session}
          onChange={(e) => setSession(e.target.value)}
          className="session-input"
        />
        <input
          placeholder="postava (nepovinné)"
          list="canon-pc-list"
          value={pc}
          onChange={(e) => setPc(e.target.value)}
          className="session-input"
        />
        <datalist id="canon-pc-list">
          {pcs.map((p) => (
            <option key={p.name} value={p.name} />
          ))}
        </datalist>
        <textarea
          placeholder="Nový fakt / potvrzený stav…"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={2}
        />
        <button disabled={!draft.trim()} onClick={() => void tryAdd()}>
          Přidat do kanonu
        </button>
      </div>

      {notice && (
        <p className="muted small canon-notice" onClick={() => setNotice('')}>
          {notice} ✕
        </p>
      )}

      {pendingAdd && (
        <div className="canon-warning">
          <strong>Podobné fakty už existují:</strong>
          {pendingAdd.dupes.map((d) => (
            <div key={d.id} className="canon-dupe-row">
              <span className="small">
                „{d.fact}“ <em className="muted">({Math.round(d.score * 100)} %)</em>
              </span>
              <button className="small-btn" onClick={() => void doMerge(d)}>
                Sloučit do tohoto
              </button>
            </div>
          ))}
          <div className="canon-warning-actions">
            <button
              className="small-btn"
              onClick={() => {
                void (async () => {
                  const text = pendingAdd.text
                  setPendingAdd(null)
                  await insertFact(text, 'confirmed')
                  setDraft('')
                  setNotice('Fakt přidán přes podobnost.')
                })()
              }}
            >
              Přidat přesto
            </button>
            <button className="ghost small-btn" onClick={() => setPendingAdd(null)}>
              Zrušit
            </button>
          </div>
        </div>
      )}

      {conflict && (
        <div className="canon-warning conflict">
          <strong>⚠ Tento fakt odporuje potvrzenému kanonu:</strong>
          {conflict.result.conflicts.map((c) => (
            <div key={c.fact.id} className="canon-dupe-row">
              <span className="small">
                „{c.fact.fact}“{c.reason ? ` — ${c.reason}` : ''}
              </span>
            </div>
          ))}
          <div className="canon-warning-actions">
            <button className="small-btn danger" onClick={() => void confirmAnyway()}>
              Potvrdit přesto
            </button>
            <button
              className="small-btn"
              onClick={() => {
                setEditingId(conflict.fact.id)
                setEditText(conflict.fact.fact)
                setConflict(null)
              }}
            >
              Upravit fakt
            </button>
            <button className="ghost small-btn" onClick={() => setConflict(null)}>
              Zrušit
            </button>
          </div>
        </div>
      )}

      {busy && <p className="muted small">Kontroluji rozpory s kanonem…</p>}

      {facts.map((f) => (
        <div key={f.id} className={`canon-row ${f.status}`}>
          <span
            className="canon-status"
            title="Klik = přepnout confirmed/proposed"
            onClick={() => void toggleStatus(f)}
          >
            {f.status === 'confirmed' ? '✓' : '?'}
          </span>
          <div className="canon-body">
            {editingId === f.id ? (
              <div className="canon-edit">
                <textarea
                  rows={2}
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                />
                <button
                  className="small-btn"
                  disabled={!editText.trim()}
                  onClick={() => {
                    void (async () => {
                      await window.api.updateCanonText(f.id, editText.trim())
                      setEditingId(null)
                      reload()
                    })()
                  }}
                >
                  Uložit
                </button>
                <button className="ghost small-btn" onClick={() => setEditingId(null)}>
                  Zrušit
                </button>
              </div>
            ) : (
              <span className="canon-text">{f.fact}</span>
            )}
            <div className="canon-meta muted small">
              {f.session && <span>{f.session}</span>}
              {f.pc && <span>🧝 {f.pc}</span>}
              {f.source && <span>{f.source}</span>}
              {f.source_ref && (
                <SourceLink sourceRef={f.source_ref} campaignId={campaignId} onOpenFile={onOpenFile} />
              )}
              <button
                className="ghost small-btn"
                onClick={() => {
                  setEditingId(f.id)
                  setEditText(f.fact)
                }}
              >
                ✎
              </button>
              <button
                className="ghost small-btn"
                onClick={() => setHistoryId(historyId === f.id ? null : f.id)}
              >
                {historyId === f.id ? '▾ historie' : '▸ historie'}
              </button>
              <button
                className="ghost small-btn danger"
                title="Smazat fakt"
                onClick={() => {
                  if (confirm(`Smazat fakt „${f.fact}“?`)) {
                    void window.api.deleteCanon(f.id).then(reload)
                  }
                }}
              >
                ✕
              </button>
            </div>
            {historyId === f.id && <CanonTimeline factId={f.id} />}
          </div>
        </div>
      ))}
    </div>
  )
}
