import { useEffect, useState } from 'react'
import type { AssistantHint, AssistantStatus, Campaign } from '../../../shared/types'
import { CATEGORY_LABELS, transcriptLabel, type CopilotCategory, type CopilotSnapshot } from '../../../shared/copilot'
import { CopilotCard } from './CopilotCard'
import { CopilotRuntime } from './CopilotRuntime'
import { SettingsModal } from './SettingsModal'
import { slugify } from '../lib/markdown'

export function AssistantWorkspace(): React.JSX.Element {
  const [state, setState] = useState<CopilotSnapshot | null>(null)
  const [audio, setAudio] = useState<AssistantStatus | null>(null)
  const [question, setQuestion] = useState('')
  const [followUp, setFollowUp] = useState<AssistantHint | null>(null)
  const [notice, setNotice] = useState('')
  const [settings, setSettings] = useState(false)
  const [campaigns, setCampaigns] = useState<Campaign[]>([])
  const [file, setFile] = useState('')
  const [anchors, setAnchors] = useState<{ text: string; anchor: string }[]>([])
  const [anchor, setAnchor] = useState('')
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    document.title = 'AI ucho — DM kopilot'
    const escape = (event: KeyboardEvent): void => { if (event.key === 'Escape') void window.api.copilotFullscreen(false).catch(() => {}) }
    window.addEventListener('keydown', escape)
    let alive = true
    const update = (next: CopilotSnapshot): void => { if (alive) setState(prev => !prev || next.sequence >= prev.sequence ? next : prev) }
    const off = window.api.onCopilotState(update)
    void window.api.copilotSnapshot().then(update)
    const offAudio = window.api.onAssistantStatus(s => { if (alive) setAudio(s) })
    void window.api.assistantStatus().then(s => { if (alive) setAudio(s) })
    void window.api.listCampaigns().then(rows => { if (alive) setCampaigns(rows) })
    const timer = setInterval(() => setNow(Date.now()), 10000)
    return () => { alive = false; off(); offAudio(); clearInterval(timer); window.removeEventListener('keydown', escape) }
  }, [])
  useEffect(() => { setFile(state?.fileRel ?? ''); setAnchor(state?.sceneAnchor ?? '') }, [state?.fileRel, state?.sceneAnchor])
  useEffect(() => {
    let alive = true
    if (!file) { setAnchors([]); return }
    void window.api.readFile(file).then(result => {
      if (alive && result.ok) setAnchors(result.content.split('\n').filter(l => /^#{1,6}\s/.test(l)).map(l => l.replace(/^#+\s*/, '')).map(text => ({ text, anchor: slugify(text) })))
    })
    return () => { alive = false }
  }, [file])
  const act = (promise: Promise<unknown>): void => { void promise.catch(e => setNotice(String(e))) }
  const request = async (category?: CopilotCategory): Promise<void> => {
    setNotice('')
    const prompt = question.trim() || (category ? `Nabídni krátkou užitečnou pomoc v kategorii ${CATEGORY_LABELS[category]} podle aktuální scény.` : 'Poraď mi, co teď jako DM udělat.')
    const result = await window.api.copilotRequest(`${followUp ? `Navazuji na radu: ${followUp.content}\n` : ''}${prompt}`.slice(0, 3000), category)
    if (result.ok) { setQuestion(''); setFollowUp(null) } else setNotice(result.error ?? 'Dotaz selhal.')
  }
  if (!state) return <main className="copilot-workspace">Načítám kopilota…</main>
  const visible = state.cards.filter(h => h.status !== 'dismissed' && (h.pinned || !h.metadata_json || (() => { try { return JSON.parse(h.metadata_json!).expiresAt > now } catch { return true } })()))
  const pinned = visible.filter(h => h.pinned)
  const unpinned = visible.filter(h => !h.pinned)
  const cards = (unpinned.length ? unpinned : pinned).slice(-4).reverse()
  const sidebarPinned = pinned.filter(h => !cards.some(card => card.id === h.id))
  const activeCampaign = campaigns.find(c => c.id === state.campaign)
  const manualBusy = state.busy && state.generationKind === 'manual'
  return <main className="copilot-workspace">
    <header className="copilot-toolbar">
      <div><p className="copilot-eyebrow">DM KOPILOT · JEN PRO DMa</p><h1>AI ucho</h1></div>
      <div className="copilot-live-status" role="status">
        <span className={audio?.state === 'ready' ? 'is-live' : ''}>Poslech: {audio?.state === 'ready' ? 'běží' : audio?.state === 'starting' ? 'startuje' : 'vypnutý'}</span>
        <span>{state.paused ? 'Nápovědy pozastaveny' : state.busy ? state.phase === 'retrieval' ? 'Hledám souvislosti…' : 'Připravuji radu…' : state.phase === 'memory' ? 'Aktualizuji paměť' : 'Připraven na další situaci'}</span>
      </div>
      <div className="copilot-toolbar-actions">
        <button type="button" onClick={() => act(window.api.copilotPause(!state.paused))}>{state.paused ? 'Obnovit rady' : 'Pozastavit rady'}</button>
        <button type="button" onClick={() => act(audio?.state === 'ready' ? window.api.assistantStop() : window.api.assistantStart(state.campaign!))} disabled={!state.campaign}>{audio?.state === 'ready' ? 'Zastavit poslech' : 'Zapnout poslech'}</button>
        <button type="button" onClick={() => act(window.api.copilotFullscreen(true))}>Celá obrazovka</button>
        <button type="button" onClick={() => setSettings(true)}>Nastavení</button>
      </div>
    </header>
    <div className="copilot-context-bar">
      <span>{activeCampaign?.name ?? state.campaign ?? 'Bez kampaně'} · {state.sessionId ? `session ${state.sessionId}` : 'bez spuštěné session — ruční rady'} · {state.profile === 'table' ? 'živý stůl' : 'Discord + DM'}</span>
      <details><summary>Zdroj scény: {state.fileRel?.split('/').pop() ?? 'nevybrán'}{state.sceneAnchor ? ` / ${state.sceneAnchor}` : ''}</summary>
        <div className="copilot-context-picker">
          <label>Dokument<select value={file} onChange={e => { setFile(e.target.value); setAnchor('') }}><option value="">Vyber dokument</option>{activeCampaign?.files.filter(f => f.kind === 'markdown').map(f => <option key={f.rel} value={f.rel}>{f.rel}</option>)}</select></label>
          <label>Scéna<select value={anchor} onChange={e => setAnchor(e.target.value)}><option value="">Aktivní scéna session / začátek dokumentu</option>{anchors.map((a,i) => <option key={`${a.anchor}-${i}`} value={a.anchor}>{a.text}</option>)}</select></label>
          <button type="button" disabled={!file} onClick={() => act(window.api.copilotContext(file, anchor || null))}>Použít pro hru</button>
        </div>
      </details>
    </div>
    {(notice || state.error) && <div className="copilot-notice" role="alert">{notice || state.error}</div>}
    <div className="copilot-layout">
      <section className="copilot-main" aria-label="Aktuální nápovědy">
        {state.draft && <article className="copilot-card copilot-primary" aria-label="Rozepsaná odpověď"><header>Rozepsaná odpověď · zatím neověřená</header><p>{state.draft.content}</p></article>}
        {!cards.length && <div className="copilot-empty"><h2>Více pozornosti pro hru.</h2><p>Poslouchám situaci a nabídnu krátkou pomoc, když dává smysl. Můžeš mě oslovit „asistente“ nebo napsat dotaz.</p><p className="muted">Fakta mají podklady, nové nápady jsou označené. Bojový tracker nečtu ani neovládám.</p></div>}
        {cards.map((hint, i) => <CopilotCard key={hint.id} hint={hint} primary={i === 0} onFollowUp={setFollowUp} />)}
        <form className="copilot-composer" onSubmit={e => { e.preventDefault(); void request().catch(e => setNotice(String(e))) }}>
          {followUp && <div className="copilot-followup">Navazuji: {followUp.content.slice(0, 110)} <button type="button" className="ghost" onClick={() => setFollowUp(null)}>Zrušit návaznost</button></div>}
          <label htmlFor="copilot-question">Co potřebuješ u stolu?</label>
          <textarea id="copilot-question" value={question} maxLength={2400} onChange={e => setQuestion(e.target.value)} placeholder="Jak může reagovat hostinský? Co dělá ten prsten?" rows={2} onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!manualBusy) void request().catch(e => setNotice(String(e))) }
          }} />
          <div className="copilot-quick-actions">{(['now','npc','hook','item','rules','combat'] as CopilotCategory[]).map(category => <button type="button" key={category} disabled={manualBusy || !state.campaign} onClick={() => void request(category).catch(e => setNotice(String(e)))}>{CATEGORY_LABELS[category]}</button>)}</div>
          <div className="copilot-submit"><span className="muted small">Enter odešle · Shift+Enter nový řádek · Esc opustí fullscreen</span><span>{state.busy ? <button type="button" onClick={() => act(window.api.copilotCancel())}>Zastavit generování</button> : null} <button type="submit" disabled={!state.campaign || manualBusy}>Poradit</button></span></div>
        </form>
      </section>
      <aside className="copilot-sidebar" aria-label="Připnuté souvislosti">
        <h2>Po ruce</h2>
        {!!state.references.length && <details className="copilot-sources"><summary>Dohledané podklady · dostupné i bez modelu</summary>{state.references.map(source => <div key={source.id}><button type="button" className="ghost" onClick={() => act(window.api.copilotSource(source.file))}>{source.file}{source.page ? ` · str. ${source.page}` : `:${source.line ?? 1}`}</button><blockquote>{source.text}</blockquote></div>)}</details>}
        {!pinned.length && <p className="muted">Připni si NPC, pravidlo nebo hook. Karta zůstane, i když se situace posune dál.</p>}
        {sidebarPinned.map(hint => <CopilotCard key={hint.id} hint={hint} onFollowUp={setFollowUp} />)}
        <details className="copilot-system"><summary>Model a diagnostika</summary><CopilotRuntime />
          <p className="small">{state.indexStatus}</p><button type="button" onClick={() => act(window.api.copilotRefreshIndex())}>Obnovit zdrojový index</button>
          <p className="small">{state.metrics.at(-1) ? `Poslední rada: první karta ${Math.round(state.metrics.at(-1)!.firstCardMs ?? 0)} ms, celkem ${Math.round(state.metrics.at(-1)!.totalMs)} ms` : 'Zatím bez měření.'}</p>
        </details>
      </aside>
    </div>
    <details className="copilot-transcript"><summary>Přepis · posledních {state.transcript.length} úseků · {state.profile === 'table' ? 'mluvčí nerozlišeni' : 'DM / hráči'}</summary>
      <div>{[...state.transcript].reverse().map(segment => <p key={segment.id}><strong>{transcriptLabel(segment.source, state.profile)}:</strong> {segment.text}</p>)}</div>
    </details>
    {settings && <SettingsModal onClose={() => setSettings(false)} onSaved={() => setNotice('Nastavení uloženo.')} />}
  </main>
}
