import { useEffect, useMemo, useState } from 'react'
import type { AssetKind, AssetPrompt, AssetScan } from '../../../shared/types'

interface Props {
  campaignId: string | null
  llmReady: boolean
  onOpenFile: (campId: string, rel: string) => void
  onOpenSettings: () => void
}

const KIND_LABEL: Record<AssetKind | 'all' | 'missing', string> = {
  all: 'Vše',
  maps: 'Mapy',
  illustrations: 'Ilustrace',
  portraits: 'Portréty',
  scenes: 'Scény',
  tokens: 'Tokeny',
  other: 'Ostatní',
  missing: 'Chybí'
}

export function AssetPanel({ campaignId, llmReady, onOpenFile, onOpenSettings }: Props): React.JSX.Element {
  const [scan, setScan] = useState<AssetScan | null>(null)
  const [filter, setFilter] = useState<AssetKind | 'all' | 'missing'>('all')
  const [openId, setOpenId] = useState<number | null>(null)
  const [notice, setNotice] = useState('')
  // LLM prompt generator
  const [desc, setDesc] = useState('')
  const [genBusy, setGenBusy] = useState(false)
  const [genOut, setGenOut] = useState('')
  const [showGen, setShowGen] = useState(false)

  useEffect(() => {
    setScan(null)
    if (campaignId) window.api.listAssets(campaignId).then(setScan)
  }, [campaignId])

  const visible = useMemo(() => {
    const ps = scan?.prompts ?? []
    if (filter === 'all') return ps
    if (filter === 'missing') return ps.filter((p) => !p.exists)
    return ps.filter((p) => p.kind === filter)
  }, [scan, filter])

  const done = scan?.prompts.filter((p) => p.exists).length ?? 0
  const total = scan?.prompts.length ?? 0

  const copyPrompt = async (p: AssetPrompt): Promise<void> => {
    const text = p.brief ? `${p.brief}\n\n${p.prompt}` : p.prompt
    await navigator.clipboard.writeText(text)
    setNotice(`Prompt ${p.id} zkopírován.`)
  }

  const generate = async (): Promise<void> => {
    if (!desc.trim() || genBusy || !campaignId) return
    setGenBusy(true)
    setGenOut('')
    const nextId = Math.max(0, ...(scan?.prompts.map((p) => p.id) ?? [])) + 1
    let bible = ''
    const res = await window.api.readFile(`${campaignId}/gemini-prompty.txt`)
    if (res.ok) {
      // style + shared brief only — full prompt list is noise for generation
      bible = res.content.slice(0, 14000)
    }
    const out = await window.api.llmChat([
      {
        role: 'system',
        content:
          'Píšeš assety pro českou D&D kampaň ve stylu existujícího gemini-prompty.txt. ' +
          'Vrať POUZE blok ve formátu:\n' +
          `${String(nextId).padStart(2, '0')} — ČESKÝ TITULEK\n` +
          `Soubor: <kind>/${campaignId}-${String(nextId).padStart(2, '0')}-<slug>.png | <poměr>, cíl <šířka> × <výška>\n` +
          '<anglický prompt pro Gemini>\n\n' +
          'kind je maps|illustrations|portraits podle typu. Prompt piš anglicky, konzistentně s visual bible:\n\n' +
          bible
      },
      { role: 'user', content: `Nový asset: ${desc}` }
    ])
    setGenBusy(false)
    setGenOut(out.ok ? out.content : `⚠ ${out.error}`)
  }

  if (!campaignId) return <p className="muted">Vyber kampaň.</p>
  if (!scan) return <p className="muted">Načítám…</p>
  if (!scan.hasPromptFile) {
    return (
      <div>
        <p className="muted">
          V {campaignId}/ není gemini-prompty.txt — pro c3 ho zatím nemáš. Vytvoř ho ve stejném
          formátu jako c2, nebo nech pomoct LLM chatem.
        </p>
      </div>
    )
  }

  return (
    <div className="asset-panel">
      <div className="asset-progress">
        <span>
          {done}/{total} hotových
          {scan.uploadedToVps && ' · na VPS ✓'}
        </span>
        <div className="progress-bar">
          <div
            className="progress-fill"
            style={{ width: total ? `${(done / total) * 100}%` : 0 }}
          />
        </div>
      </div>

      <div className="quick-actions">
        {(['all', 'maps', 'illustrations', 'portraits', 'missing'] as const).map((k) => (
          <button
            key={k}
            className={`chip ${filter === k ? 'active' : ''}`}
            onClick={() => setFilter(k)}
          >
            {KIND_LABEL[k]}
          </button>
        ))}
      </div>
      {notice && <p className="muted small">{notice}</p>}

      {visible.map((p) => (
        <div key={p.id} className={`asset-row ${p.exists ? 'have' : 'miss'}`}>
          <button className="asset-head" onClick={() => setOpenId(openId === p.id ? null : p.id)}>
            <span className="asset-status">{p.exists ? '✓' : '○'}</span>
            <span className="asset-id">{campaignId}-{String(p.id).padStart(2, '0')}</span>
            <span className="asset-title">{p.title}</span>
          </button>
          {openId === p.id && (
            <div className="asset-detail">
              <div className="muted small">{p.file}</div>
              {p.spec && <div className="muted small">{p.spec}</div>}
              <pre className="asset-prompt">
                {p.brief ? `${p.brief}\n\n` : ''}
                {p.prompt}
              </pre>
              <div className="monster-actions">
                <button onClick={() => copyPrompt(p)}>📋 Kopírovat prompt</button>
                {p.exists && (
                  <button className="ghost" onClick={() => onOpenFile(campaignId, `${campaignId}/${p.file}`)}>
                    Otevřít obrázek
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      ))}
      {visible.length === 0 && <p className="muted">Nic v tomto filtru.</p>}

      {scan.extraFiles.length > 0 && (
        <>
          <h4 className="panel-h">Soubory mimo prompty</h4>
          {scan.extraFiles.map((f) => (
            <button
              key={f}
              className="npc-row"
              onClick={() => onOpenFile(campaignId, `${campaignId}/${f}`)}
            >
              <span className="muted">{f}</span>
            </button>
          ))}
        </>
      )}

      <h4 className="panel-h">
        <button className="ghost small-btn" onClick={() => setShowGen(!showGen)}>
          {showGen ? '▾' : '▸'} LLM nový prompt
        </button>
      </h4>
      {showGen &&
        (llmReady ? (
          <div className="asset-gen">
            <textarea
              rows={2}
              placeholder="Popiš česky nový asset (např. mapa Moria jádra — síň sloupů s gobliním ležením)…"
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
            />
            <button onClick={generate} disabled={genBusy || !desc.trim()}>
              {genBusy ? '…' : 'Generovat prompt'}
            </button>
            {genOut && (
              <>
                <pre className="asset-prompt">{genOut}</pre>
                <button
                  onClick={async () => {
                    await navigator.clipboard.writeText(genOut)
                    setNotice('Vygenerovaný prompt zkopírován.')
                  }}
                >
                  📋 Kopírovat
                </button>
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
