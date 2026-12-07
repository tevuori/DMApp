import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AiApprovalRequest, Campaign, CampaignFile, DocMeta, EntityWithAliases, LoreHit } from '../../shared/types'
import { parseDocMeta, slugify } from './lib/markdown'
import { dfileUrl } from './lib/dfile'
import { Sidebar } from './components/Sidebar'
import { MarkdownView } from './components/MarkdownView'
import { Gallery } from './components/Gallery'
import { RightPanel } from './components/RightPanel'
import { SettingsModal } from './components/SettingsModal'
import type { RollEntry } from './components/DicePanel'

let rollId = 0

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
  const [rolls, setRolls] = useState<RollEntry[]>([])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [llmReady, setLlmReady] = useState(false)
  const [aiApprovals, setAiApprovals] = useState<AiApprovalRequest[]>([])
  const [view, setView] = useState<'doc' | 'gallery'>('doc')
  /** heading anchor to scroll to once the next document render finishes */
  const [pendingAnchor, setPendingAnchor] = useState<string | null>(null)
  /** known entities of the active campaign — for markdown highlight */
  const [entities, setEntities] = useState<EntityWithAliases[]>([])
  /** entity focus request for the right panel (klik na highlight) */
  const [focusEntity, setFocusEntity] = useState<{ id: number; ts: number } | null>(null)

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
      if (file?.rel === hit.file && anchor) {
        document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth' })
      } else {
        openFile(campId, hit.file, anchor)
      }
    },
    [file, openFile]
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

  const onRoll = useCallback((expression: string, total: number, detail: string, label: string) => {
    const entry: RollEntry = {
      id: ++rollId,
      expression,
      total,
      detail,
      label,
      time: new Date().toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    }
    setRolls((r) => [entry, ...r].slice(0, 100))
    window.api.logRoll({ expression, total, detail, label })
  }, [])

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

  return (
    <div className={`app ${present ? 'present' : ''}`}>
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
          <span className="doc-title">
            {view === 'gallery'
              ? `🗺 Galerie — ${campaignId}`
              : file
                ? file.rel
                : '— vyber dokument —'}
          </span>
          <div className="toolbar-actions">
            {file?.kind === 'markdown' && !editing && (
              <button onClick={() => setEditing(true)}>Upravit</button>
            )}
            {editing && (
              <>
                <button onClick={save} disabled={!dirty}>
                  Uložit{dirty ? ' ●' : ''}
                </button>
                <button
                  className="ghost"
                  onClick={() => {
                    setEditing(false)
                    setEditBuffer(content)
                    setDirty(false)
                  }}
                >
                  Zrušit
                </button>
              </>
            )}
            {file?.kind === 'pdf' && (
              <button onClick={() => file && window.api.openPath(file.rel)}>
                Otevřít externě
              </button>
            )}
            <button
              className={present ? 'active' : ''}
              onClick={() => setPresent((p) => !p)}
              title="Režim čtení nahlas — zvýrazní read-aloud bloky"
            >
              📖 Read-aloud
            </button>
            <button className="ghost" onClick={() => setSettingsOpen(true)} title="Nastavení">
              ⚙
            </button>
          </div>
        </div>
        <div className="doc-scroll">
          {view === 'gallery' && campaignId && (
            <Gallery campaignId={campaignId} onOpenFile={openFile} />
          )}
          {view === 'doc' && !file && (
            <div className="empty-state">
              <h2>DMApp</h2>
              <p>Vyber kampaň a dokument vlevo.</p>
              <p className="muted">
                Read-aloud bloky se zvýrazňují, ChatMacro tlačítka hází kostkami, ⚙ nastavíš LLM.
              </p>
            </div>
          )}
          {view === 'doc' && file?.kind === 'markdown' && !editing && (
            <MarkdownView
              content={content}
              baseDir={baseDir}
              onRoll={onRoll}
              entities={entities}
              onEntityClick={onEntityClick}
            />
          )}
          {view === 'doc' && file?.kind === 'markdown' && editing && (
            <textarea
              className="editor"
              value={editBuffer}
              onChange={(e) => {
                setEditBuffer(e.target.value)
                setDirty(true)
              }}
              spellCheck={false}
            />
          )}
          {view === 'doc' && file?.kind === 'image' && (
            <div className="image-view">
              <img src={dfileUrl(file.abs)} alt={file.name} />
            </div>
          )}
          {view === 'doc' && file?.kind === 'pdf' && (
            <div className="empty-state">
              <p>PDF se otevře v externím prohlížeči.</p>
              <button onClick={() => window.api.openPath(file.rel)}>Otevřít {file.name}</button>
            </div>
          )}
        </div>
      </main>
      <RightPanel
        campaignId={campaignId}
        fileRel={file?.rel ?? null}
        docMeta={meta}
        docContent={content}
        docName={file?.name ?? ''}
        rolls={rolls}
        onRoll={onRoll}
        onClearRolls={() => setRolls([])}
        llmReady={llmReady}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenFile={openFile}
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
    </div>
  )
}
