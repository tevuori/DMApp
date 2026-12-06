import { useEffect, useMemo, useRef, useState } from 'react'
import type { DocMeta, DocScene, Hook } from '../../../shared/types'

interface Props {
  campaignId: string | null
  fileRel: string | null
  docMeta: DocMeta | null
  docContent: string
  llmReady: boolean
  onOpenSettings: () => void
}

interface Soundtrack {
  scene: string
  url: string
}

function extractSoundtrack(md: string): Soundtrack[] {
  const out: Soundtrack[] = []
  for (const line of md.split('\n')) {
    const m = line.match(/https:\/\/open\.spotify\.com\/\S+/)
    if (!m) continue
    const cells = line.split('|').map((c) => c.trim()).filter(Boolean)
    const scene = cells.find((c) => !c.includes('spotify.com') && !c.match(/^:?-+:?$/)) ?? 'Track'
    out.push({ scene, url: m[0].replace(/[)\]]+$/, '') })
  }
  return out
}

const fmtMin = (sec: number): string => `${Math.round(sec / 60)} min`

/** localStorage: Record<anchor, elapsedSecAtCheck> (migrates from old array) */
type CheckState = Record<string, number>

export function SessionPanel({
  campaignId,
  fileRel,
  docMeta,
  docContent,
  llmReady,
  onOpenSettings
}: Props): React.JSX.Element {
  const sections = useMemo(
    () => (docMeta?.headings ?? []).filter((h) => h.depth === 2),
    [docMeta]
  )
  const sceneByAnchor = useMemo(() => {
    const m = new Map<string, DocScene>()
    for (const s of docMeta?.scenes ?? []) m.set(s.anchor, s)
    return m
  }, [docMeta])
  const monstersByScene = useMemo(() => {
    const m = new Map<string, string[]>()
    for (const mon of docMeta?.monsters ?? []) {
      if (!mon.sectionAnchor) continue
      const arr = m.get(mon.sectionAnchor) ?? []
      arr.push(mon.count ? `${mon.name}×${mon.count}` : mon.name)
      m.set(mon.sectionAnchor, arr)
    }
    return m
  }, [docMeta])

  const storageKey = `dmapp.checklist.${fileRel ?? 'none'}`
  const [checked, setChecked] = useState<CheckState>({})
  const [hooks, setHooks] = useState<Hook[]>([])
  const [hookPc, setHookPc] = useState('')
  const [hookText, setHookText] = useState('')

  const addHook = async (): Promise<void> => {
    if (!campaignId || !hookText.trim()) return
    await window.api.addHook(campaignId, hookPc.trim(), hookText.trim())
    setHookText('')
    window.api.listHooks(campaignId).then(setHooks)
  }

  useEffect(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
      // migrate: old format was an array of anchors
      setChecked(Array.isArray(raw) ? Object.fromEntries(raw.map((a) => [a, 0])) : raw)
    } catch {
      setChecked({})
    }
  }, [storageKey])

  useEffect(() => {
    if (campaignId) window.api.listHooks(campaignId).then(setHooks)
  }, [campaignId])

  const soundtrack = useMemo(() => extractSoundtrack(docContent), [docContent])

  // ---- timer ----
  const [elapsed, setElapsed] = useState(0)
  const [running, setRunning] = useState(false)
  const startedAt = useRef<number>(0)
  const accumulated = useRef<number>(0)

  useEffect(() => {
    if (!running) return
    const t = setInterval(() => {
      setElapsed(accumulated.current + Date.now() - startedAt.current)
    }, 1000)
    return () => clearInterval(t)
  }, [running])

  const elapsedSec = Math.floor(elapsed / 1000)

  const toggle = (anchor: string): void => {
    setChecked((prev) => {
      const next = { ...prev }
      if (anchor in next) delete next[anchor]
      else next[anchor] = elapsedSec
      localStorage.setItem(storageKey, JSON.stringify(next))
      return next
    })
  }

  const toggleTimer = (): void => {
    if (running) {
      accumulated.current = elapsed
      setRunning(false)
    } else {
      startedAt.current = Date.now()
      setRunning(true)
    }
  }
  const resetTimer = (): void => {
    accumulated.current = 0
    setElapsed(0)
    setRunning(false)
  }
  const mm = String(Math.floor(elapsed / 60000)).padStart(2, '0')
  const ss = String(Math.floor((elapsed % 60000) / 1000)).padStart(2, '0')

  // ---- pacing: actual per-scene duration vs budget ----
  const scenes = docMeta?.scenes ?? []
  // actual duration of scene i = checkTime[i] - checkTime of previous checked scene (or 0)
  const sceneActual = useMemo(() => {
    const m = new Map<string, number>()
    let prev = 0
    for (const s of scenes) {
      const t = checked[s.anchor]
      if (t === undefined) continue
      m.set(s.anchor, t - prev)
      prev = t
    }
    return m
  }, [scenes, checked])

  const budgetChecked = scenes.reduce(
    (sum, s) => (s.anchor in checked ? sum + (s.budgetMin ?? 0) : sum),
    0
  )
  const lastCheck = Math.max(0, ...Object.values(checked))
  const paceDiff = budgetChecked > 0 ? Math.round(budgetChecked - lastCheck / 60) : 0

  const done = Object.keys(checked).length

  // ---- debrief ----
  const [showDebrief, setShowDebrief] = useState(false)
  const [dbHappened, setDbHappened] = useState('')
  const [dbLoot, setDbLoot] = useState('')
  const [dbFeedback, setDbFeedback] = useState('')
  const [dbBusy, setDbBusy] = useState(false)
  const [dbOut, setDbOut] = useState('')
  const [dbNotice, setDbNotice] = useState('')

  const genDebrief = async (): Promise<void> => {
    if (dbBusy || !campaignId) return
    setDbBusy(true)
    setDbOut('')
    const facts = await window.api.listCanon(campaignId)
    const canon = facts.filter((f) => f.status === 'confirmed').map((f) => `- ${f.fact}`).join('\n')
    const res = await window.api.llmChat([
      {
        role: 'system',
        content:
          'Jsi asistent DM. Z poznámek po session napiš sekci "Potvrzený stav po session N" ' +
          'pro další session dokument — česky, styl: odrážky krátkých potvrzených faktů ' +
          '(co se stalo, co hráči vědí, co nese loot, otevřené vlákna). ' +
          'Bez omáčky, přímo vložitelné markdown odrážky.\n\n' +
          (canon ? `KANON (nerozporovat):\n${canon}\n\n` : '') +
          (docContent ? `Dokument session (kontext):\n${docContent.slice(0, 30000)}` : '')
      },
      {
        role: 'user',
        content:
          `Co se stalo:\n${dbHappened || '—'}\n\nLoot / rozdělení:\n${dbLoot || '—'}` +
          `\n\nHráčský feedback / dojmy:\n${dbFeedback || '—'}`
      }
    ])
    setDbBusy(false)
    setDbOut(res.ok ? res.content : `⚠ ${res.error}`)
  }

  return (
    <div className="session-panel">
      <div className="session-timer">
        <span className={`timer-display ${running ? 'running' : ''}`}>
          {mm}:{ss}
        </span>
        <button onClick={toggleTimer}>{running ? 'Pauza' : 'Start'}</button>
        <button className="ghost" onClick={resetTimer}>
          Reset
        </button>
      </div>

      <div className="session-progress muted small">
        {done}/{sections.length} sekcí
        <div className="progress-bar">
          <div
            className="progress-fill"
            style={{ width: sections.length ? `${(done / sections.length) * 100}%` : 0 }}
          />
        </div>
      </div>

      {budgetChecked > 0 && (
        <div className={`pace-row ${paceDiff >= 0 ? 'ahead' : 'behind'}`}>
          Tempo: odohráno {fmtMin(lastCheck)} za ~{budgetChecked} min cílu
          {paceDiff !== 0 && ` (${paceDiff > 0 ? '+' : ''}${paceDiff} min)`}
        </div>
      )}

      <div className="section-checklist">
        {sections.map((h) => {
          const scene = sceneByAnchor.get(h.anchor)
          const isDone = h.anchor in checked
          const actual = sceneActual.get(h.anchor)
          const mons = monstersByScene.get(h.anchor)
          return (
            <div key={h.anchor} className="check-row">
              <label className={`check-item ${isDone ? 'done' : ''}`}>
                <input
                  type="checkbox"
                  checked={isDone}
                  onChange={() => toggle(h.anchor)}
                />
                <span
                  onClick={(e) => {
                    e.preventDefault()
                    document.getElementById(h.anchor)?.scrollIntoView({ behavior: 'smooth' })
                  }}
                >
                  {h.text}
                  {scene?.optional && <em className="opt-tag">volitelné</em>}
                </span>
              </label>
              {scene && (scene.budgetMin || actual !== undefined || mons?.length) && (
                <div className="scene-meta">
                  {scene.budgetMin !== undefined && (
                    <span className="scene-budget">~{scene.budgetMin} min</span>
                  )}
                  {isDone && actual !== undefined && (
                    <span
                      className={`scene-actual ${
                        scene.budgetMin && actual > scene.budgetMin * 60 * 1.15 ? 'over' : 'ok'
                      }`}
                    >
                      → {fmtMin(actual)}
                    </span>
                  )}
                  {mons && <span className="scene-mons">👹 {mons.join(', ')}</span>}
                </div>
              )}
            </div>
          )
        })}
        {sections.length === 0 && <p className="muted">Otevři session dokument (h2 sekce = scény).</p>}
      </div>

      {soundtrack.length > 0 && (
        <>
          <h4 className="panel-h">Soundtrack</h4>
          {soundtrack.map((s, i) => (
            <a key={i} className="track-row" href={s.url} target="_blank" rel="noreferrer">
              ♫ {s.scene}
            </a>
          ))}
        </>
      )}

      <h4 className="panel-h">Dohrát / hooky</h4>
      {hooks.map((h) => (
        <label key={h.id} className="hook-row check-item">
          <input
            type="checkbox"
            onChange={async () => {
              await window.api.setHookStatus(h.id, 'done')
              if (campaignId) window.api.listHooks(campaignId).then(setHooks)
            }}
          />
          <span>
            <strong>{h.pc}</strong> {h.text}
          </span>
        </label>
      ))}
      {campaignId && (
        <div className="hook-add">
          <input
            placeholder="PC (nepovinné)"
            value={hookPc}
            onChange={(e) => setHookPc(e.target.value)}
            className="hook-pc"
          />
          <input
            placeholder="co dohrát / nezapomenout…"
            value={hookText}
            onChange={(e) => setHookText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addHook()}
          />
          <button onClick={addHook} disabled={!hookText.trim()}>
            +
          </button>
        </div>
      )}

      <h4 className="panel-h">
        <button className="ghost small-btn" onClick={() => setShowDebrief(!showDebrief)}>
          {showDebrief ? '▾' : '▸'} Debrief po session
        </button>
      </h4>
      {showDebrief &&
        (llmReady ? (
          <div className="debrief">
            <textarea
              rows={3}
              placeholder="Co se stalo? (klíčové události, rozhodnutí party)"
              value={dbHappened}
              onChange={(e) => setDbHappened(e.target.value)}
            />
            <textarea
              rows={2}
              placeholder="Loot / rozdělení (kdo nese co)"
              value={dbLoot}
              onChange={(e) => setDbLoot(e.target.value)}
            />
            <textarea
              rows={2}
              placeholder="Hráčský feedback / dojmy (co bavilo, co ne)"
              value={dbFeedback}
              onChange={(e) => setDbFeedback(e.target.value)}
            />
            <button onClick={genDebrief} disabled={dbBusy || (!dbHappened && !dbLoot && !dbFeedback)}>
              {dbBusy ? '…' : 'Generuj draft potvrzeného stavu'}
            </button>
            {dbNotice && <p className="muted small">{dbNotice}</p>}
            {dbOut && (
              <>
                <textarea
                  rows={10}
                  className="debrief-out"
                  value={dbOut}
                  onChange={(e) => setDbOut(e.target.value)}
                />
                <div className="monster-actions">
                  <button
                    onClick={async () => {
                      await navigator.clipboard.writeText(dbOut)
                      setDbNotice('Zkopírováno.')
                    }}
                  >
                    📋 Kopírovat
                  </button>
                  <button
                    className="ghost"
                    disabled={!fileRel}
                    onClick={async () => {
                      if (!fileRel) return
                      const res = await window.api.appendFile(
                        fileRel,
                        `\n\n## Potvrzený stav po session\n\n${dbOut}\n`
                      )
                      setDbNotice(res.ok ? 'Vloženo do dokumentu.' : `Chyba: ${res.error}`)
                    }}
                  >
                    ⤵ Do dokumentu
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <p className="muted">
            LLM není nastavené — <button onClick={onOpenSettings}>⚙</button>
          </p>
        ))}
    </div>
  )
}
