import { useMemo, useState } from 'react'
import type { Campaign, CampaignFile, DocMeta, LoreHit } from '../../../shared/types'

interface Props {
  campaigns: Campaign[]
  selectedCampaign: string | null
  selectedFile: string | null
  onSelect: (campaignId: string, relPath: string) => void
  onSelectCampaign: (campaignId: string) => void
  onOpenGallery: (campaignId: string) => void
  onSearchHit: (campaignId: string, hit: LoreHit) => void
  meta: DocMeta | null
}

const KIND_ICON: Record<string, string> = {
  markdown: '📄',
  image: '🖼',
  pdf: '📕',
  other: '·'
}

interface TreeDir {
  name: string
  path: string
  dirs: TreeDir[]
  files: CampaignFile[]
}

/** Build nested dir tree from flat file list; paths are campaign-relative */
function buildTree(campaignId: string, files: CampaignFile[]): TreeDir {
  const root: TreeDir = { name: '', path: '', dirs: [], files: [] }
  const prefix = campaignId === '.' ? '' : campaignId + '/'
  const dirMap = new Map<string, TreeDir>([['', root]])
  for (const f of files) {
    const within = f.rel.startsWith(prefix) ? f.rel.slice(prefix.length) : f.rel
    const parts = within.split('/')
    const dirParts = parts.slice(0, -1)
    let path = ''
    let parent = root
    for (const d of dirParts) {
      path = path ? `${path}/${d}` : d
      let node = dirMap.get(path)
      if (!node) {
        node = { name: d, path, dirs: [], files: [] }
        dirMap.set(path, node)
        parent.dirs.push(node)
      }
      parent = node
    }
    parent.files.push(f)
  }
  const sort = (d: TreeDir): void => {
    d.dirs.sort((a, b) => a.name.localeCompare(b.name, 'cs'))
    d.files.sort((a, b) => a.name.localeCompare(b.name, 'cs'))
    d.dirs.forEach(sort)
  }
  sort(root)
  return root
}

function countFiles(d: TreeDir): number {
  return d.files.length + d.dirs.reduce((n, c) => n + countFiles(c), 0)
}

export function Sidebar({
  campaigns,
  selectedCampaign,
  selectedFile,
  onSelect,
  onSelectCampaign,
  onOpenGallery,
  onSearchHit,
  meta
}: Props): React.JSX.Element {
  const activeCamp = selectedCampaign ?? campaigns[0]?.id ?? null
  const [showAll, setShowAll] = useState(false)
  /** user toggle overrides; default = open only when the dir contains selectedFile */
  const [overrides, setOverrides] = useState<Map<string, boolean>>(new Map())
  const [query, setQuery] = useState('')
  const [scopeAll, setScopeAll] = useState(false)
  const [hits, setHits] = useState<{ camp: string; hit: LoreHit }[] | null>(null)
  const [searching, setSearching] = useState(false)

  const campaign = campaigns.find((c) => c.id === activeCamp)
  const tree = useMemo(() => (campaign ? buildTree(campaign.id, campaign.files) : null), [campaign])

  const dirOpen = (path: string): boolean =>
    overrides.get(path) ?? !!selectedFile?.includes(path + '/')
  const toggleDir = (path: string): void => {
    setOverrides((prev) => new Map(prev).set(path, !dirOpen(path)))
  }

  const search = async (): Promise<void> => {
    const q = query.trim()
    if (q.length < 2) return
    setSearching(true)
    try {
      if (scopeAll || !activeCamp) {
        const all: { camp: string; hit: LoreHit }[] = []
        for (const c of campaigns) {
          const res = await window.api.searchLore(c.id, q)
          for (const h of res) all.push({ camp: c.id, hit: h })
          if (all.length >= 100) break
        }
        setHits(all.slice(0, 100))
      } else {
        const res = await window.api.searchLore(activeCamp, q)
        setHits(res.map((hit) => ({ camp: activeCamp, hit })))
      }
    } finally {
      setSearching(false)
    }
  }

  const renderFiles = (files: CampaignFile[], indent: number): React.JSX.Element[] =>
    files
      .filter((f) => showAll || f.kind !== 'image')
      .map((f) => (
        <button
          key={f.rel}
          className={`file-item ${selectedFile === f.rel ? 'active' : ''}`}
          style={{ paddingLeft: 8 + indent * 12 }}
          title={f.rel}
          onClick={() => onSelect(campaign!.id, f.rel)}
        >
          {KIND_ICON[f.kind]} {f.name}
        </button>
      ))

  const renderTree = (dir: TreeDir, depth: number): React.JSX.Element => (
    <div key={dir.path || 'root'}>
      {renderFiles(dir.files, depth)}
      {dir.dirs.map((sub) => {
        const open = dirOpen(sub.path)
        const n = countFiles(sub)
        return (
          <div key={sub.path}>
            <button
              className="dir-item"
              style={{ paddingLeft: 8 + depth * 12 }}
              onClick={() => toggleDir(sub.path)}
            >
              <span className="dir-arrow">{open ? '▾' : '▸'}</span> {sub.name}
              <span className="dir-count">{n}</span>
            </button>
            {open && renderTree(sub, depth + 1)}
          </div>
        )
      })}
    </div>
  )

  return (
    <aside className="sidebar">
      <div className="sidebar-section">
        <div className="camp-row">
          <select
            className="camp-select"
            value={activeCamp ?? ''}
            onChange={(e) => onSelectCampaign(e.target.value)}
          >
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          {activeCamp && (
            <button
              className="ghost"
              title="Galerie map a obrázků kampaně"
              onClick={() => onOpenGallery(activeCamp)}
            >
              🗺
            </button>
          )}
        </div>
        <div className="search-row">
          <input
            placeholder="Hledat v kampani…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && search()}
          />
          <button onClick={search} disabled={searching || query.trim().length < 2}>
            {searching ? '…' : '🔍'}
          </button>
        </div>
        <label className="search-scope">
          <input
            type="checkbox"
            checked={scopeAll}
            onChange={(e) => setScopeAll(e.target.checked)}
          />
          <span>všechny kampaně</span>
        </label>
        {hits && (
          <div className="search-results">
            {hits.length === 0 && <p className="muted small">Nic nenalezeno.</p>}
            {hits.map(({ camp, hit }, i) => (
              <button
                key={i}
                className="lore-hit"
                onClick={() => onSearchHit(camp, hit)}
                title={`${hit.file}:${hit.line}`}
              >
                <div className="lore-file muted small">
                  {camp !== '.' ? `${camp} · ` : ''}
                  {hit.file.split('/').pop()}:{hit.line}
                  {hit.heading ? ` — ${hit.heading}` : ''}
                </div>
                <div className="lore-line">{hit.text}</div>
              </button>
            ))}
            <button className="ghost small-btn" onClick={() => setHits(null)}>
              ✕ zavřít výsledky
            </button>
          </div>
        )}
        {!hits && tree && (
          <>
            <label className="search-scope">
              <input
                type="checkbox"
                checked={showAll}
                onChange={(e) => setShowAll(e.target.checked)}
              />
              <span>i obrázky</span>
            </label>
            <div className="file-list">{renderTree(tree, 0)}</div>
          </>
        )}
      </div>
      {meta && meta.headings.length > 0 && (
        <div className="sidebar-section toc">
          <h3>Obsah</h3>
          {meta.headings.map((h, i) => (
            <a
              key={i}
              className={`toc-item depth-${h.depth}`}
              href={`#${h.anchor}`}
              onClick={(e) => {
                e.preventDefault()
                document.getElementById(h.anchor)?.scrollIntoView({ behavior: 'smooth' })
              }}
            >
              {h.text}
            </a>
          ))}
        </div>
      )}
    </aside>
  )
}
