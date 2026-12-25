import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AiApprovalRequest, AssistantHintCreatedEvent, Campaign, CampaignFile, DiceMacro, DocMeta, EntityWithAliases, LoreHit } from '../../shared/types'
import { parseDocMeta, slugify } from './lib/markdown'
import { dfileUrl } from './lib/dfile'
import { rollDice } from './lib/dice'
import { animationDice } from './lib/diceAnimation'
import { stripDmOnlySections } from './lib/recapExport'
import { Sidebar } from './components/Sidebar'
import { MarkdownView } from './components/MarkdownView'
import { HybridMarkdownEditor } from './components/HybridMarkdownEditor'
import { Gallery } from './components/Gallery'
import { RightPanel, type RightTab } from './components/RightPanel'
import { SettingsModal } from './components/SettingsModal'
import { StickyNotes } from './components/StickyNotes'
import { CommandPalette, type PaletteEntry } from './components/CommandPalette'
import { ShortcutsHelp } from './components/ShortcutsHelp'
import type { RollEntry } from './components/DicePanel'
import { DiceRollOverlay, type DiceAnimation } from './components/DiceRollOverlay'

let rollId = 0
let diceAnimationId = 0

const HINT_KIND_TOAST_LABEL: Record<string, string> = {
  readaloud: '📖 AI hint: read-aloud',
  enemies: '👹 AI hint: enemáci',
  npc: '🧑 AI hint: NPC',
  recap: '❓ AI hint: rekapitulace',
  advice: '💡 AI hint: rada',
  custom: '💬 AI hint: vlastní',
  auto: '🤖 AI hint'
}

interface IndexedDocEntity {
  kind: 'scene' | 'npc' | 'monster'
  title: string
  subtitle: string
  keywords: string
  campaignId: string
  rel: string
  anchor?: string
}

function entitiesForMarkdown(campaignId: string, rel: string, md: string): IndexedDocEntity[] {
  const parsed = parseDocMeta(md)
  const found: IndexedDocEntity[] = []
  for (const scene of parsed.scenes) {
    found.push({
      kind: 'scene',
      title: `${scene.num}. ${scene.title}`,
      subtitle: rel,
      keywords: `${scene.title} scéna ${scene.num} ${rel}`,
      campaignId,
      rel,
      anchor: scene.anchor
    })
  }
  for (const npc of parsed.npcs) {
    found.push({
      kind: 'npc',
      title: npc.name,
      subtitle: `${npc.role} · ${rel}`,
      keywords: `${npc.name} ${npc.role} npc ${rel}`,
      campaignId,
      rel,
      anchor: npc.anchor
    })
  }
  for (const monster of parsed.monsters) {
    found.push({
      kind: 'monster',
      title: monster.name,
      subtitle: rel,
      keywords: `${monster.name} ${monster.slug ?? ''} monstrum ${rel}`,
      campaignId,
      rel,
      anchor: monster.anchor ?? monster.statblockAnchor ?? monster.sectionAnchor
    })
  }
  return found
}

export default function App(): React.JSX.Element {
  const [campaigns, setCampaigns] = useState<Campaign[]>([])
  const [campaignId, setCampaignId] = useState<string | null>(null)
  const [file, setFile] = useState<CampaignFile | null>(null)
  const [content, setContent] = useState('')
  const [meta, setMeta] = useState<DocMeta | null>(null)
  const [editing, setEditing] = useState(false)
  const [editBuffer, setEditBuffer] = useState('')
  const [dirty, setDirty] = useState(false)
  const [present, setPresent] = useState(false)
  const [hideSpoilers, setHideSpoilers] = useState(false)
  const [splitPreview, setSplitPreview] = useState(true)
  const [editorMode, setEditorMode] = useState<'hybrid' | 'source'>('hybrid')
  const [rolls, setRolls] = useState<RollEntry[]>([])
  const [diceAnimations, setDiceAnimations] = useState<DiceAnimation[]>([])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [llmReady, setLlmReady] = useState(false)
  const [aiApprovals, setAiApprovals] = useState<AiApprovalRequest[]>([])
  const [view, setView] = useState<'doc' | 'gallery'>('doc')
  const [rightTab, setRightTab] = useState<RightTab>('session')
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [docEntities, setDocEntities] = useState<IndexedDocEntity[]>([])
  const [diceMacros, setDiceMacros] = useState<DiceMacro[]>([])
  const [paletteIndexReady, setPaletteIndexReady] = useState(false)
  const [paletteIndexLoading, setPaletteIndexLoading] = useState(false)
  /** heading anchor to scroll to once the next document render finishes */
  const [pendingAnchor, setPendingAnchor] = useState<string | null>(null)
  /** known entities of the active campaign — for markdown highlight */
  const [entities, setEntities] = useState<EntityWithAliases[]>([])
  /** entity focus request for the right panel (klik na highlight) */
  const [focusEntity, setFocusEntity] = useState<{ id: number; ts: number } | null>(null)
  const [playerOpen, setPlayerOpen] = useState(false)
  const [playerMenu, setPlayerMenu] = useState(false)
  const [playerText, setPlayerText] = useState('')

  useEffect(() => {
    window.api.playerIsOpen().then(setPlayerOpen)
    return window.api.onPlayerOpenChanged(setPlayerOpen)
  }, [])

  const reloadEntities = useCallback(() => {
    if (!campaignId) {
      setEntities([])
      return
    }
    window.api.listEntities(campaignId).then(setEntities)
  }, [campaignId])

  useEffect(reloadEntities, [reloadEntities])

  // NPC z dokumentu se persistují v NpcPanelu asynchronně — reloadni entity
  // s malým zpožděním, aby se nové hned zvýraznily v markdownu
  useEffect(() => {
    if (!meta) return
    const t = setTimeout(reloadEntities, 600)
    return () => clearTimeout(t)
  }, [meta, reloadEntities])

  const onEntityClick = useCallback((id: number) => {
    setFocusEntity({ id, ts: Date.now() })
  }, [])

  const refreshSettings = useCallback(() => {
    window.api.getSettings().then((s) => setLlmReady(!!s.llm.apiKeySet))
  }, [])

  useEffect(() => {
    window.api.listCampaigns().then(setCampaigns)
    refreshSettings()
  }, [refreshSettings])

  useEffect(() => {
    return window.api.onAiApprovalRequest((request) => {
      setAiApprovals((queue) => [...queue, request])
    })
  }, [])

  const answerAiApproval = useCallback(
    (approved: boolean) => {
      const current = aiApprovals[0]
      if (current) void window.api.respondAiApproval(current.id, approved)
      setAiApprovals((queue) => queue.slice(1))
    },
    [aiApprovals]
  )

  // AI hint toast — unobtrusive notification outside the AI ucho tab. Emitted
  // in main at the hint insertion point, so it covers hotkey-triggered, manual
  // and autonomous (continuous mode) hints uniformly.
  const [hintToast, setHintToast] = useState<AssistantHintCreatedEvent | null>(null)
  const rightTabRef = useRef(rightTab)
  useEffect(() => {
    rightTabRef.current = rightTab
    if (rightTab === 'assistant') setHintToast(null)
  }, [rightTab])

  useEffect(() => {
    return window.api.onAssistantHintCreated((hint) => {
      // the assistant listens to one campaign at a time; when the DM has another
      // campaign open, its hints are not actionable in the visible panel
      if (campaignId && hint.campaign !== campaignId) return
      if (rightTabRef.current !== 'assistant') setHintToast(hint)
    })
  }, [campaignId])

  useEffect(() => {
    if (!hintToast) return
    const t = setTimeout(() => setHintToast(null), 8000)
    return () => clearTimeout(t)
  }, [hintToast])

  useEffect(() => {
    setHintToast(null)
  }, [campaignId])

  // reopen last file once campaigns are known
  const [restored, setRestored] = useState(false)
  useEffect(() => {
    if (restored || campaigns.length === 0 || file) return
    setRestored(true)
    const last = localStorage.getItem('dmapp.lastFile')
    if (!last) return
    const camp = campaigns.find(
      (c) => last.startsWith(c.id + '/') || (c.id === '.' && !last.includes('/'))
    )
    if (camp) openFile(camp.id, last)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaigns, restored, file])

  const openFile = useCallback(
    async (campId: string, rel: string, anchor?: string) => {
      const camp = campaigns.find((c) => c.id === campId)
      const f = camp?.files.find((x) => x.rel === rel)
      if (!f) return
      if (dirty && !confirm('Neuložené změny se zahodí. Pokračovat?')) return
      setView('doc')
      setCampaignId(campId)
      setFile(f)
      localStorage.setItem('dmapp.lastFile', rel)
      setEditing(false)
      setDirty(false)
      if (anchor) setPendingAnchor(anchor)
      if (f.kind === 'markdown') {
        const res = await window.api.readFile(rel)
        const text = res.ok ? res.content : `⚠ ${res.error}`
        setContent(text)
        setEditBuffer(text)
        setMeta(parseDocMeta(text))
        window.api.watchFile(rel)
      } else {
        setContent('')
        setMeta(null)
      }
    },
    [campaigns, dirty]
  )

  const openAnchor = useCallback(
    (campId: string, rel: string, anchor?: string): void => {
      if (file?.rel === rel && anchor) {
        document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        setCampaignId(campId)
        setView('doc')
      } else {
        void openFile(campId, rel, anchor)
      }
    },
    [file, openFile]
  )

  // once a doc is rendered, scroll to a pending anchor (search hits, gallery refs)
  useEffect(() => {
    if (!pendingAnchor) return
    const el = document.getElementById(pendingAnchor)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      setPendingAnchor(null)
    } else if (file?.kind === 'markdown' && content) {
      // give up after render settled — anchor doesn't exist in this doc
      setPendingAnchor(null)
    }
  }, [pendingAnchor, content, file])

  const openSearchHit = useCallback(
    (campId: string, hit: LoreHit) => {
      const anchor = hit.heading ? slugify(hit.heading) : undefined
      openAnchor(campId, hit.file, anchor)
    },
    [openAnchor]
  )

  // startup deep-link (DMAPP_OPEN) — find owning campaign by rel prefix.
  // Message may arrive before campaigns load → queue it and resolve later.
  const [pendingOpen, setPendingOpen] = useState<string | null>(null)
  useEffect(() => {
    return window.api.onOpenFile(setPendingOpen)
  }, [])
  useEffect(() => {
    if (!pendingOpen || campaigns.length === 0) return
    const rel = pendingOpen
    const camp = campaigns.find(
      (c) => rel === c.id || rel.startsWith(c.id + '/') || (c.id === '.' && !rel.includes('/'))
    )
    if (camp) {
      setPendingOpen(null)
      openFile(camp.id, rel)
    }
  }, [pendingOpen, campaigns, openFile])

  // live reload on external edits
  useEffect(() => {
    const off = window.api.onFileChanged((rel) => {
      if (file && rel === file.rel && !editing) {
        window.api.readFile(rel).then((res) => {
          if (res.ok) {
            setContent(res.content)
            setEditBuffer(res.content)
            setMeta(parseDocMeta(res.content))
          }
        })
      }
    })
    return off
  }, [file, editing])

  const baseDir = useMemo(() => {
    if (!file) return ''
    const idx = file.abs.lastIndexOf('/')
    return idx > 0 ? file.abs.slice(0, idx) : file.abs
  }, [file])

  const onRoll = useCallback((expression: string, total: number, detail: string, label: string, animate = true) => {
    const entry: RollEntry = {
      id: ++rollId,
      expression,
      total,
      detail,
      label,
      time: new Date().toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    }
    setRolls((r) => [entry, ...r].slice(0, 100))
    const dice = animate ? animationDice(expression, detail) : []
    if (dice.length) {
      const animation: DiceAnimation = { id: ++diceAnimationId, kind: 'roll', expression, total, detail, label, dice }
      setDiceAnimations((queue) => [...queue, animation])
    }
    window.api.logRoll({ expression, total, detail, label })
  }, [])

  const onDiceRoll = useCallback((animation: Omit<DiceAnimation, 'id'>) => {
    const entry = { ...animation, id: ++diceAnimationId }
    setDiceAnimations((queue) => [...queue, entry])
  }, [])

  const finishDiceAnimation = useCallback(() => {
    setDiceAnimations((queue) => queue.slice(1))
  }, [])

  const quickRoll = useCallback((): void => {
    const result = rollDice('1d20')
    if (!result) return
    setRightTab('dice')
    onRoll(result.expression, result.total, result.detail, 'Rychlý hod')
  }, [onRoll])

  const focusSessionNote = useCallback((): void => {
    setRightTab('session')
    setTimeout(() => {
      window.dispatchEvent(new Event('dmapp:focus-note'))
      const input = document.querySelector<HTMLInputElement>('.quick-note-row input')
      input?.focus()
    }, 80)
  }, [])

  const goNextScene = useCallback((): void => {
    const scenes = meta?.scenes ?? []
    if (!scenes.length) return
    const container = document.querySelector<HTMLElement>('.doc-scroll')
    if (!container) return
    const containerTop = container.getBoundingClientRect().top
    const positioned = scenes
      .map((scene) => {
        const el = document.getElementById(scene.anchor)
        return el ? { scene, top: el.getBoundingClientRect().top - containerTop } : null
      })
      .filter((x): x is { scene: (typeof scenes)[number]; top: number } => x !== null)
    if (!positioned.length) return
    const next = positioned.find((x) => x.top > 24) ?? positioned[0]
    document.getElementById(next.scene.anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    setRightTab('session')
  }, [meta])

  // campaign dice macros are indexed in the command palette too; DicePanel
  // broadcasts a small DOM event after CRUD so the index stays fresh.
  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      if (!campaignId) {
        setDiceMacros([])
        return
      }
      const macros = await window.api.listDiceMacros(campaignId)
      if (!cancelled) setDiceMacros(macros)
    }
    void load()
    const reload = (): void => void load()
    window.addEventListener('dmapp:dice-macros-changed', reload)
    return () => {
      cancelled = true
      window.removeEventListener('dmapp:dice-macros-changed', reload)
    }
  }, [campaignId])

  // central table shortcuts — intentionally all Ctrl+Shift so normal typing stays untouched
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const key = e.key.toLowerCase()
      const mod = e.ctrlKey || e.metaKey
      if (mod && key === 'k' && !e.shiftKey) {
        e.preventDefault()
        setPaletteOpen((v) => !v)
        return
      }
      if (e.key === 'F1' || (mod && e.key === '/')) {
        e.preventDefault()
        setShortcutsOpen((v) => !v)
        return
      }
      if (e.key === 'Escape' && shortcutsOpen) {
        setShortcutsOpen(false)
        return
      }
      if (e.key === 'Escape' && paletteOpen) {
        setPaletteOpen(false)
        return
      }
      if (!mod || !e.shiftKey) return
      if (key === 'k' || key === 'r') {
        // K is the documented shortcut; R remains as a dev-mode alias because
        // production Electron intercepts Ctrl+R/hard-reload before the page.
        e.preventDefault()
        quickRoll()
      } else if (key === 'n') {
        e.preventDefault()
        goNextScene()
      } else if (key === 'j') {
        e.preventDefault()
        focusSessionNote()
      } else if (key === 'p') {
        e.preventDefault()
        setPresent((v) => !v)
      } else if (key === 's') {
        e.preventDefault()
        setHideSpoilers((v) => !v)
      } else if (key === 'l') {
        e.preventDefault()
        window.dispatchEvent(new Event('dmapp:sticky-new'))
      } else if (key === 'a') {
        // „porad mi teď" — AI assistant advice hint from anywhere; opens the tab
        // so the result is visible even if generation was hotkey-triggered
        e.preventDefault()
        if (campaignId) {
          setRightTab('assistant')
          void window.api.assistantHint(campaignId, file?.rel ?? null, 'advice')
        }
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [quickRoll, goNextScene, focusSessionNote, shortcutsOpen, paletteOpen, campaignId, file])

  // Lazy Ctrl+K index: parse campaign markdown once per app run and extract
  // scenes/NPC/monster names with the same parser as the document view.
  useEffect(() => {
    if (!paletteOpen || paletteIndexReady || paletteIndexLoading || campaigns.length === 0) return
    let cancelled = false
    setPaletteIndexLoading(true)
    const load = async (): Promise<void> => {
      const found: IndexedDocEntity[] = []
      const files = campaigns.flatMap((campaign) =>
        campaign.files
          .filter((f) => f.kind === 'markdown')
          .map((f) => ({ campaign, file: f }))
      )
      // small parallel batches: sequential IPC reads felt sluggish on large workspaces
      for (let offset = 0; offset < files.length; offset += 8) {
        if (cancelled) return
        const batch = files.slice(offset, offset + 8)
        const contents = await Promise.all(batch.map(({ file: f }) => window.api.readFile(f.rel)))
        if (cancelled) return
        contents.forEach((res, index) => {
          if (!res.ok) return
          const { campaign, file: f } = batch[index]
          found.push(...entitiesForMarkdown(campaign.id, f.rel, res.content))
        })
      }
      if (!cancelled) {
        setDocEntities(found)
        setPaletteIndexReady(true)
        setPaletteIndexLoading(false)
      }
    }
    void load().catch(() => {
      if (!cancelled) setPaletteIndexLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [paletteOpen, paletteIndexReady, paletteIndexLoading, campaigns])

  // Keep the current document fresh in the palette index after in-app edits;
  // the full cross-campaign scan remains a lazy one-time baseline.
  useEffect(() => {
    if (!campaignId || file?.kind !== 'markdown') return
    setDocEntities((prev) => [
      ...prev.filter((entity) => entity.rel !== file.rel),
      ...entitiesForMarkdown(campaignId, file.rel, content)
    ])
  }, [campaignId, file, content])

  const paletteEntries = useMemo<PaletteEntry[]>(() => {
    const entries: PaletteEntry[] = []
    for (const campaign of campaigns) {
      for (const f of campaign.files) {
        entries.push({
          id: `file:${f.rel}`,
          kind: 'file',
          title: f.name,
          subtitle: `${campaign.name} · ${f.rel}`,
          keywords: `${f.rel} ${f.name} ${campaign.id} ${f.kind}`,
          action: () => void openFile(campaign.id, f.rel)
        })
      }
    }
    for (const entity of docEntities) {
      entries.push({
        id: `${entity.kind}:${entity.rel}:${entity.anchor ?? entity.title}`,
        kind: entity.kind,
        title: entity.title,
        subtitle: entity.subtitle,
        keywords: entity.keywords,
        action: () => openAnchor(entity.campaignId, entity.rel, entity.anchor)
      })
    }
    const action = (
      id: string,
      title: string,
      subtitle: string,
      keywords: string,
      run: () => void
    ): void => {
      entries.push({ id: `action:${id}`, kind: 'action', title, subtitle, keywords, action: run })
    }
    for (const sides of [4, 6, 8, 10, 12, 20, 100]) {
      action(
        `roll-d${sides}`,
        `Hod d${sides}`,
        'rychlý základní hod',
        `hod roll kostka dice d${sides}`,
        () => {
          const result = rollDice(`1d${sides}`)
          if (!result) return
          setRightTab('dice')
          onRoll(result.expression, result.total, result.detail, `Hod d${sides}`)
        }
      )
    }
    for (const macro of diceMacros) {
      const label = macro.targetName ? `${macro.targetName}: ${macro.name}` : macro.name
      action(
        `macro-${macro.id}`,
        `Hod makro: ${label}`,
        `${macro.expression}${macro.notes ? ` · ${macro.notes}` : ''}`,
        `hod roll makro kostka dice ${label} ${macro.expression}`,
        () => {
          const result = rollDice(macro.expression)
          if (!result) return
          setRightTab('dice')
          onRoll(result.expression, result.total, result.detail, label)
        }
      )
    }
    action('quick-roll', 'Rychlý hod 1d20', 'hodí kostkou a otevře panel kostek', 'hod kostka d20 roll', quickRoll)
    action('next-scene', 'Další scéna', 'posune dokument na následující číslovanou scénu', 'scéna next další', goNextScene)
    action('note', 'Zaměřit poznámku session', 'otevře session tab a pole rychlé poznámky', 'poznámka note log', focusSessionNote)
    action('read-aloud', present ? 'Vypnout read-aloud režim' : 'Zapnout read-aloud režim', 'zvýraznění řečených bloků', 'read aloud čtení', () => setPresent((v) => !v))
    action('spoilers', hideSpoilers ? 'Zobrazit spoilery' : 'Skrýt spoilery', 'DM-only/secret sekce v otevřeném dokumentu', 'spoiler secret dm skrýt', () => setHideSpoilers((v) => !v))
    if (file?.kind === 'markdown') {
      action('edit', editing ? 'Ukončit editaci bez uložení' : 'Upravit dokument', 'editor markdownu s živým náhledem', 'editace editor markdown', () => {
        if (editing) {
          setEditBuffer(content)
          setDirty(false)
          setEditing(false)
        } else {
          setEditing(true)
        }
      })
    }
    action('tab-dice', 'Otevřít kostky', 'pravý panel — kostky a vlastní makra', 'dice kostky makra', () => setRightTab('dice'))
    action('tab-session', 'Otevřít session panel', 'checklist, timer, live log a recap', 'session timer checklist recap', () => setRightTab('session'))
    action('tab-audio', 'Otevřít audio panel', 'soundtrack presety a lokální ambient', 'audio hudba soundtrack ambient', () => setRightTab('audio'))
    action('shortcuts', 'Zobrazit klávesové zkratky', 'nápověda pro hraní bez myši', 'klávesy zkratky help nápověda', () => setShortcutsOpen(true))
    // blank query should be immediately useful at the table: executable table
    // actions first, navigation targets after them. Non-empty queries are ranked
    // by fuzzy score anyway.
    return [
      ...entries.filter((entry) => entry.kind === 'action'),
      ...entries.filter((entry) => entry.kind !== 'action')
    ]
  }, [
    campaigns,
    docEntities,
    diceMacros,
    openFile,
    openAnchor,
    quickRoll,
    onRoll,
    goNextScene,
    focusSessionNote,
    present,
    hideSpoilers,
    file,
    editing,
    content
  ])

  const save = async (): Promise<void> => {
    if (!file) return
    const res = await window.api.writeFile(file.rel, editBuffer)
    if (res.ok) {
      setContent(editBuffer)
      setMeta(parseDocMeta(editBuffer))
      setDirty(false)
      setEditing(false)
    } else {
      alert(`Uložení selhalo: ${res.error}`)
    }
  }

  const visibleContent = useMemo(
    () => (hideSpoilers ? stripDmOnlySections(content) : content),
    [content, hideSpoilers]
  )

  return (
    <div className={`app ${present ? 'present' : ''} ${hideSpoilers ? 'spoilers-hidden' : ''}`}>
      <Sidebar
        campaigns={campaigns}
        selectedCampaign={campaignId}
        selectedFile={file?.rel ?? null}
        onSelect={openFile}
        onSelectCampaign={(id) => setCampaignId(id)}
        onOpenGallery={(id) => {
          setCampaignId(id)
          setView('gallery')
        }}
        onSearchHit={openSearchHit}
        meta={meta}
      />
      <main className="main">
        <div className="toolbar">
          <div className="doc-context">
            <span className="doc-kicker">{view === 'gallery' ? 'Galerie' : 'Dokument'}</span>
            <span className="doc-title" title={file?.rel ?? ''}>
              {view === 'gallery'
                ? `Mapy a obrázky — ${campaignId}`
                : file
                  ? file.rel
                  : 'Vyber dokument'}
            </span>
            {hideSpoilers && <span className="spoiler-badge">spoilery skryty</span>}
          </div>
          <div className="toolbar-actions">
            <button type="button" className="palette-trigger" onClick={() => setPaletteOpen(true)} title="Command palette (Ctrl+K)">
              <span>Hledat / akce</span>
              <kbd>Ctrl+K</kbd>
            </button>
            {file?.kind === 'markdown' && !editing && (
              <button type="button" className="toolbar-primary" onClick={() => setEditing(true)}>Upravit</button>
            )}
            {editing && (
              <div className="toolbar-group" aria-label="Editace dokumentu">
                <button type="button" className="toolbar-primary" onClick={save} disabled={!dirty}>
                  Uložit{dirty ? ' ●' : ''}
                </button>
                <button
                  type="button"
                  className={editorMode === 'hybrid' ? 'active' : 'ghost'}
                  onClick={() => setEditorMode(editorMode === 'hybrid' ? 'source' : 'hybrid')}
                  title="Přepnout hybridní/block editaci nebo klasický plaintext"
                >
                  {editorMode === 'hybrid' ? 'Hybrid' : 'Zdroj'}
                </button>
                {editorMode === 'source' && (
                  <button
                    type="button"
                    className={splitPreview ? 'active' : 'ghost'}
                    onClick={() => setSplitPreview((v) => !v)}
                    title="Zapnout/vypnout živý náhled vedle editoru"
                  >
                    Náhled
                  </button>
                )}
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    setEditing(false)
                    setEditBuffer(content)
                    setDirty(false)
                  }}
                >
                  Zrušit
                </button>
              </div>
            )}
            {file?.kind === 'pdf' && (
              <button type="button" onClick={() => file && window.api.openPath(file.rel)}>
                Otevřít externě
              </button>
            )}
            <div className="toolbar-group" aria-label="Režimy dokumentu">
              <button
                type="button"
                className={present ? 'active' : ''}
                onClick={() => setPresent((p) => !p)}
                title="Režim čtení nahlas — zvýrazní read-aloud bloky (Ctrl+Shift+P)"
              >
                Read-aloud
              </button>
              <button
                type="button"
                className={hideSpoilers ? 'active' : 'ghost'}
                onClick={() => setHideSpoilers((v) => !v)}
                title="Skrýt DM-only/secret/spoiler sekce (Ctrl+Shift+S)"
              >
                Spoilery
              </button>
            </div>
            <div className="toolbar-group" aria-label="Hráčská obrazovka">
              <button
                type="button"
                className={`${playerOpen ? 'active' : 'ghost'} icon-button`}
                title="Hráčská obrazovka — spoiler-free projekce pro hráče na druhý display"
                aria-label="Hráčská obrazovka"
                onClick={() => {
                  if (playerOpen) setPlayerMenu((v) => !v)
                  else void window.api.playerOpen().then(() => setPlayerMenu(true))
                }}
              >
                📺
              </button>
            </div>
            <div className="toolbar-group utility-group" aria-label="Nápověda a nastavení">
              <button type="button" className="ghost icon-button" onClick={() => setShortcutsOpen(true)} title="Klávesové zkratky (F1)" aria-label="Klávesové zkratky">
                ?
              </button>
              <button type="button" className="ghost icon-button" onClick={() => setSettingsOpen(true)} title="Nastavení" aria-label="Nastavení">
                ⚙
              </button>
            </div>
          </div>
        </div>
        <div className="doc-scroll">
          {view === 'gallery' && campaignId && (
            <Gallery campaignId={campaignId} onOpenFile={openFile} />
          )}
          {view === 'doc' && !file && (
            <div className="empty-state">
              <div className="empty-card">
                <span className="empty-die">d20</span>
                <h2>DMApp</h2>
                <p>Vyber dokument vlevo, nebo pomocí command palety rychle najdi scénu, NPC či akci.</p>
                <div className="empty-actions">
                  <button type="button" className="toolbar-primary" onClick={() => setPaletteOpen(true)}>
                    Hledat / akce <kbd>Ctrl+K</kbd>
                  </button>
                  <button type="button" className="ghost" onClick={() => setShortcutsOpen(true)}>
                    Klávesové zkratky
                  </button>
                </div>
              </div>
            </div>
          )}
          {view === 'doc' && file?.kind === 'markdown' && !editing && (
            <MarkdownView
              content={visibleContent}
              baseDir={baseDir}
              onRoll={onRoll}
              entities={entities}
              onEntityClick={onEntityClick}
            />
          )}
          {view === 'doc' && file?.kind === 'markdown' && editing && (
            editorMode === 'hybrid' ? (
              <HybridMarkdownEditor
                value={editBuffer}
                baseDir={baseDir}
                onRoll={onRoll}
                onChange={(next) => {
                  setEditBuffer(next)
                  setDirty(true)
                }}
              />
            ) : (
              <div className={splitPreview ? 'split-editor' : 'single-editor'}>
                <textarea
                  className="editor"
                  value={editBuffer}
                  onChange={(e) => {
                    setEditBuffer(e.target.value)
                    setDirty(true)
                  }}
                  spellCheck={false}
                />
                {splitPreview && (
                  <div className="editor-preview">
                    <MarkdownView content={editBuffer} baseDir={baseDir} onRoll={onRoll} />
                  </div>
                )}
              </div>
            )
          )}
          {view === 'doc' && file?.kind === 'image' && (
            <div className="image-view">
              <img src={dfileUrl(file.abs)} alt={file.name} />
            </div>
          )}
          {view === 'doc' && file?.kind === 'pdf' && (
            <div className="pdf-view">
              <object className="pdf-frame" data={dfileUrl(file.abs)} type="application/pdf">
                <iframe className="pdf-frame" src={dfileUrl(file.abs)} title={`PDF: ${file.name}`} />
              </object>
              <p className="muted small pdf-fallback-note">
                Vestavěný PDF viewer používá Chromium náhled. Kdyby se PDF nenačetlo, použij „Otevřít externě“.
              </p>
            </div>
          )}
        </div>
        <StickyNotes
          campaignId={campaignId}
          fileRel={view === 'doc' && file?.kind === 'markdown' ? file.rel : null}
        />
      </main>
      {playerMenu && (
        <div className="player-popover" role="dialog" aria-label="Hráčská obrazovka">
          <div className="player-popover-head">
            <strong>📺 Hráčská obrazovka</strong>
            <button type="button" className="ghost small-btn" onClick={() => setPlayerMenu(false)}>✕</button>
          </div>
          <div className="player-popover-row">
            {playerOpen ? (
              <>
                <span className="muted small">okno běží — F11 fullscreen</span>
                <button type="button" className="small-btn" onClick={() => void window.api.playerShow({ kind: 'idle' })}>
                  Zhasnout
                </button>
                <button
                  type="button"
                  className="ghost small-btn"
                  onClick={() => {
                    void window.api.playerClose()
                    setPlayerMenu(false)
                  }}
                >
                  Zavřít
                </button>
              </>
            ) : (
              <button type="button" className="small-btn" onClick={() => void window.api.playerOpen()}>
                Otevřít okno pro hráče
              </button>
            )}
          </div>
          <textarea
            className="player-popover-text"
            placeholder="Text pro hráče (read-aloud, handout, popis…)"
            value={playerText}
            onChange={(e) => setPlayerText(e.target.value)}
            rows={3}
          />
          <div className="player-popover-row">
            <button
              type="button"
              className="small-btn"
              disabled={!playerText.trim()}
              onClick={() => {
                void window.api.playerShow({ kind: 'text', text: playerText.trim() })
                setPlayerText('')
              }}
            >
              Projektovat text
            </button>
            <span className="muted small">obrázky z Galerie, iniciativa z Boje</span>
          </div>
        </div>
      )}
      <RightPanel
        campaignId={campaignId}
        fileRel={file?.rel ?? null}
        docMeta={meta}
        docContent={content}
        docName={file?.name ?? ''}
        rolls={rolls}
        onRoll={onRoll}
        onDiceRoll={onDiceRoll}
        onClearRolls={() => setRolls([])}
        llmReady={llmReady}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenFile={openFile}
        activeTab={rightTab}
        onTabChange={setRightTab}
        focusEntity={focusEntity}
        onEntitiesChanged={reloadEntities}
      />
      {aiApprovals.length > 0 && (
        <div className="modal-backdrop ai-approval-backdrop">
          <div className="modal ai-approval-modal">
            <h2>Schválit AI změnu dokumentu?</h2>
            <p className="muted">
              {aiApprovals[0].tool} → <strong>{aiApprovals[0].fileRel}</strong>
              {aiApprovals.length > 1 && ` (další v čekání: ${aiApprovals.length - 1})`}
            </p>
            <p>{aiApprovals[0].summary}</p>
            <pre className="diff-preview">{aiApprovals[0].diff}</pre>
            <div className="modal-actions">
              <button onClick={() => answerAiApproval(true)}>Schválit a zapsat</button>
              <button className="danger" onClick={() => answerAiApproval(false)}>
                Zamítnout
              </button>
            </div>
          </div>
        </div>
      )}
      {settingsOpen && (
        <SettingsModal onClose={() => setSettingsOpen(false)} onSaved={refreshSettings} />
      )}
      {paletteOpen && (
        <CommandPalette
          entries={paletteEntries}
          loading={paletteIndexLoading || !paletteIndexReady}
          onClose={() => setPaletteOpen(false)}
        />
      )}
      {shortcutsOpen && <ShortcutsHelp onClose={() => setShortcutsOpen(false)} />}
      {hintToast && rightTab !== 'assistant' && (
        <div className="hint-toast" role="status">
          <button
            type="button"
            className="hint-toast-open"
            title="Otevřít AI ucho"
            onClick={() => {
              setRightTab('assistant')
              setHintToast(null)
            }}
          >
            <span className="hint-toast-title">
              {HINT_KIND_TOAST_LABEL[hintToast.kind] ?? '💡 Nový AI hint'}
            </span>
            <span className="hint-toast-preview">{hintToast.preview}</span>
          </button>
          <button
            type="button"
            className="hint-toast-close"
            aria-label="Zavřít upozornění"
            onClick={() => setHintToast(null)}
          >
            ✕
          </button>
        </div>
      )}
      <DiceRollOverlay animation={diceAnimations[0] ?? null} onComplete={finishDiceAnimation} />
    </div>
  )
}
