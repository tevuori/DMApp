import { useEffect, useMemo, useState } from 'react'
import type { DbNpc, DocMeta, LoreHit, NpcRelation } from '../../../shared/types'

interface Props {
  campaignId: string | null
  docMeta: DocMeta | null
  onOpenFile: (campId: string, rel: string) => void
}

const STATUSES: [string, string][] = [
  ['alive', 'živá'],
  ['dead', 'mrtvá'],
  ['hostile', 'nepřátelská'],
  ['missing', 'nezvěstná']
]

const REL_SUGGESTIONS = [
  'spojenec',
  'nepřítel',
  'rodina',
  'zaměstnavatel',
  'podřízený',
  'známý',
  'rival',
  'tajemství'
]

export function NpcPanel({ campaignId, docMeta, onOpenFile }: Props): React.JSX.Element {
  const [stored, setStored] = useState<DbNpc[]>([])
  const [relations, setRelations] = useState<NpcRelation[]>([])
  const [selId, setSelId] = useState<number | null>(null)
  const [showGraph, setShowGraph] = useState(false)
  const [genOpen, setGenOpen] = useState(false)
  const [genHint, setGenHint] = useState('')
  const [genBusy, setGenBusy] = useState(false)
  const [genErr, setGenErr] = useState('')

  const generateNpc = async (): Promise<void> => {
    if (!campaignId || genBusy) return
    setGenBusy(true)
    setGenErr('')
    try {
      const res = await window.api.llmChat([
        {
          role: 'system',
          content:
            'Jsi generátor NPC pro českou D&D kampaň. Odpovídej POUZE JSON objektem ' +
            '{"name":"…","role":"…","notes":"…"}. name = 1–3 slova, každé s velkým ' +
            'počátečním písmenem (vlastní jméno). role = krátké označení (např. ' +
            '"hostinský", "kapitán stráží"). notes = 1–2 věty: výrazný rys, tajemství ' +
            'a jak mluví.'
        },
        {
          role: 'user',
          content: `Vytvoř jedno NPC pro kampaň "${campaignId}".${genHint.trim() ? ` Požadavek DM: ${genHint.trim()}` : ''}`
        }
      ])
      if (!res.ok) {
        setGenErr(res.error ?? 'LLM požadavek selhal.')
        return
      }
      const m = res.content.match(/\{[\s\S]*\}/)
      const parsed = m ? (JSON.parse(m[0]) as { name?: string; role?: string; notes?: string }) : null
      if (!parsed?.name?.trim()) {
        setGenErr('Nepodařilo se přečíst odpověď modelu.')
        return
      }
      const ok = await window.api.upsertNpc({
        campaign: campaignId,
        name: parsed.name.trim(),
        role: String(parsed.role ?? ''),
        status: 'alive',
        canon: 0,
        notes: String(parsed.notes ?? '')
      })
      if (!ok) setGenErr(`"${parsed.name}" nevypadá jako platné jméno NPC — zkus jiné.`)
      reload()
    } catch (e) {
      setGenErr(e instanceof Error ? e.message : String(e))
    } finally {
      setGenBusy(false)
    }
  }

  const reload = (): void => {
    if (!campaignId) return
    window.api.listNpcs(campaignId).then(setStored)
    window.api.listRelations(campaignId).then(setRelations)
  }

  useEffect(reload, [campaignId])

  // persist NPCs found in the doc so relations can build on them
  useEffect(() => {
    if (!campaignId || !docMeta) return
    for (const n of docMeta.npcs) {
      window.api
        .upsertNpc({
          campaign: campaignId,
          name: n.name,
          role: n.role,
          status: 'alive',
          canon: 0,
          notes: ''
        })
        .then(() => window.api.listNpcs(campaignId).then(setStored))
    }
  }, [campaignId, docMeta])

  const docStub = useMemo(() => {
    const m = new Map<string, { role: string; anchor: string }>()
    for (const n of docMeta?.npcs ?? []) m.set(n.name, { role: n.role, anchor: n.anchor })
    return m
  }, [docMeta])

  const selected = stored.find((n) => n.id === selId) ?? null

  if (!campaignId) return <p className="muted">Vyber kampaň.</p>

  if (selected) {
    return (
      <NpcDetail
        npc={selected}
        all={stored}
        relations={relations.filter((r) => r.npc_a === selected.id || r.npc_b === selected.id)}
        campaignId={campaignId}
        docAnchor={docStub.get(selected.name)?.anchor}
        onBack={() => setSelId(null)}
        onChanged={reload}
        onSelect={setSelId}
        onOpenFile={onOpenFile}
      />
    )
  }

  return (
    <div className="npc-panel">
      <div className="npc-toolbar">
        <button className="ghost small-btn" onClick={() => setShowGraph(!showGraph)}>
          {showGraph ? '▾' : '▸'} Graf relací
        </button>
        <button
          className="ghost small-btn"
          title="LLM generátor NPC (jméno, role, rys, tajemství)"
          onClick={() => setGenOpen((v) => !v)}
        >
          🎲 Generovat
        </button>
      </div>
      {genOpen && (
        <div className="npc-gen">
          <input
            placeholder="nepovinné: vibe / profese / rasa…"
            value={genHint}
            onChange={(e) => setGenHint(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void generateNpc()}
          />
          <button className="small-btn" disabled={genBusy} onClick={() => void generateNpc()}>
            {genBusy ? '…' : 'Generovat'}
          </button>
          {genErr && <p className="error small">⚠ {genErr}</p>}
        </div>
      )}
      {showGraph && (
        <RelGraph npcs={stored} relations={relations} onSelect={setSelId} />
      )}
      <h4>NPC</h4>
      {stored.map((n) => (
        <div key={n.id} className="npc-row static npc-click" onClick={() => setSelId(n.id)}>
          <span className={`status-dot s-${n.status}`} title={n.status} />
          <strong>{n.name}</strong>
          <span className="muted">{docStub.get(n.name)?.role || n.role}</span>
          <button
            className="ghost small-btn npc-del"
            title="Smazat z databáze"
            onClick={async (e) => {
              e.stopPropagation()
              await window.api.deleteNpc(n.id)
              reload()
            }}
          >
            ✕
          </button>
        </div>
      ))}
      {stored.length === 0 && (
        <p className="muted">
          Zatím žádné NPC — otevři dokument s `### Jméno — role` headingy.
        </p>
      )}
      {docMeta && docMeta.npcs.filter((n) => !stored.some((s) => s.name === n.name)).length > 0 && (
        <>
          <h4 className="panel-h">Jen v dokumentu (ne persistováno)</h4>
          {docMeta.npcs
            .filter((n) => !stored.some((s) => s.name === n.name))
            .map((n) => (
              <button
                key={n.anchor}
                className="npc-row"
                onClick={() =>
                  document.getElementById(n.anchor)?.scrollIntoView({ behavior: 'smooth' })
                }
              >
                <strong>{n.name}</strong>
                <span className="muted">{n.role}</span>
              </button>
            ))}
        </>
      )}
    </div>
  )
}

function NpcDetail({
  npc,
  all,
  relations,
  campaignId,
  docAnchor,
  onBack,
  onChanged,
  onSelect,
  onOpenFile
}: {
  npc: DbNpc
  all: DbNpc[]
  relations: NpcRelation[]
  campaignId: string
  docAnchor?: string
  onBack: () => void
  onChanged: () => void
  onSelect: (id: number) => void
  onOpenFile: (campId: string, rel: string) => void
}): React.JSX.Element {
  const [notes, setNotes] = useState(npc.notes)
  const [relTo, setRelTo] = useState<number | ''>('')
  const [relLabel, setRelLabel] = useState('')
  const [hits, setHits] = useState<LoreHit[] | null>(null)

  useEffect(() => {
    setNotes(npc.notes)
    setHits(null)
    // backlinky přes FTS index — zahrnuje i všechny aliasy entity
    window.api.npcMentions(campaignId, npc.name).then(setHits)
  }, [npc.id, campaignId])

  const others = all.filter((n) => n.id !== npc.id)
  const nameOf = (id: number): string => all.find((n) => n.id === id)?.name ?? '?'

  return (
    <div className="npc-detail">
      <div className="npc-toolbar">
        <button className="ghost small-btn" onClick={onBack}>
          ← Zpět
        </button>
        {docAnchor && (
          <button
            className="ghost small-btn"
            onClick={() =>
              document.getElementById(docAnchor)?.scrollIntoView({ behavior: 'smooth' })
            }
          >
            § v dokumentu
          </button>
        )}
      </div>
      <h4 className="npc-detail-name">
        {npc.name} <span className="muted">{npc.role}</span>
      </h4>

      <div className="npc-status-row">
        {STATUSES.map(([v, label]) => (
          <button
            key={v}
            className={`small-btn ${npc.status === v ? 'active' : ''}`}
            onClick={async () => {
              await window.api.updateNpc(npc.id, { status: v })
              onChanged()
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <h4 className="panel-h">Poznámky</h4>
      <textarea
        rows={3}
        className="npc-notes"
        placeholder="motivace, tajemství, co hráči (ne)ví…"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        onBlur={async () => {
          if (notes !== npc.notes) {
            await window.api.updateNpc(npc.id, { notes })
            onChanged()
          }
        }}
      />

      <h4 className="panel-h">Relace</h4>
      {relations.map((r) => {
        const otherId = r.npc_a === npc.id ? r.npc_b : r.npc_a
        return (
          <div key={r.id} className="rel-row">
            <span className="rel-label">{r.relation}</span>
            <button className="ghost rel-name" onClick={() => onSelect(otherId)}>
              {nameOf(otherId)}
            </button>
            {r.note && <span className="muted small">{r.note}</span>}
            <button
              className="ghost small-btn npc-del"
              title="Smazat relaci"
              onClick={async () => {
                await window.api.deleteRelation(r.id)
                onChanged()
              }}
            >
              ✕
            </button>
          </div>
        )
      })}
      {relations.length === 0 && <p className="muted small">Žádné relace.</p>}
      <div className="rel-add">
        <select value={relTo} onChange={(e) => setRelTo(Number(e.target.value) || '')}>
          <option value="">— NPC —</option>
          {others.map((n) => (
            <option key={n.id} value={n.id}>
              {n.name}
            </option>
          ))}
        </select>
        <input
          list="rel-labels"
          placeholder="typ relace…"
          value={relLabel}
          onChange={(e) => setRelLabel(e.target.value)}
        />
        <datalist id="rel-labels">
          {REL_SUGGESTIONS.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        <button
          disabled={!relTo || !relLabel.trim()}
          onClick={async () => {
            await window.api.addRelation(npc.id, Number(relTo), relLabel.trim(), '')
            setRelLabel('')
            setRelTo('')
            onChanged()
          }}
        >
          +
        </button>
      </div>

      <NpcAliases campaignId={campaignId} npcName={npc.name} />

      <h4 className="panel-h">Zmínky v kampani ({hits?.length ?? '…'})</h4>
      {hits === null && <p className="muted small">hledám…</p>}
      {hits?.length === 0 && <p className="muted small">Nenachází se nikde v textech.</p>}
      {hits?.slice(0, 30).map((h, i) => (
        <div
          key={i}
          className="lore-hit"
          title={`${h.file}:${h.line}`}
          onClick={() => onOpenFile(campaignId, h.file)}
        >
          <div className="muted small">
            {h.file}:{h.line}
            {h.heading && ` · ${h.heading}`}
          </div>
          <div className="lore-line">{h.text.slice(0, 140)}</div>
        </div>
      ))}
      {hits && hits.length > 30 && <p className="muted small">…a dalších {hits.length - 30}</p>}
    </div>
  )
}

/** alias editor for one NPC — edits the mirrored entity row */
function NpcAliases({
  campaignId,
  npcName
}: {
  campaignId: string
  npcName: string
}): React.JSX.Element | null {
  const [entityId, setEntityId] = useState<number | null>(null)
  const [aliases, setAliases] = useState<{ id: number; alias: string }[]>([])
  const [draft, setDraft] = useState('')
  const [err, setErr] = useState('')

  useEffect(() => {
    setAliases([])
    setDraft('')
    window.api.npcEntityId(campaignId, npcName).then(async (id) => {
      setEntityId(id)
      if (id) setAliases(await window.api.listAliases(id))
    })
  }, [campaignId, npcName])

  if (!entityId) return null

  const add = async (): Promise<void> => {
    const ok = await window.api.addAlias(entityId, draft)
    if (ok) {
      setDraft('')
      setErr('')
      setAliases(await window.api.listAliases(entityId))
    } else {
      setErr('Alias už existuje nebo je shodný se jménem.')
    }
  }

  return (
    <>
      <h4 className="panel-h">Aliasy</h4>
      {aliases.map((a) => (
        <div key={a.id} className="rel-row">
          <span className="rel-label">≈</span>
          <span>{a.alias}</span>
          <button
            className="ghost small-btn npc-del"
            title="Odebrat alias"
            onClick={async () => {
              await window.api.removeAlias(a.id)
              setAliases(await window.api.listAliases(entityId))
            }}
          >
            ✕
          </button>
        </div>
      ))}
      {aliases.length === 0 && (
        <p className="muted small">Žádné aliasy — „Mirek“, „kapitán“ apod. se pak počítají jako stejná entita.</p>
      )}
      <div className="rel-add">
        <input
          placeholder="nový alias…"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
            setErr('')
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && draft.trim()) void add()
          }}
        />
        <button disabled={!draft.trim()} onClick={() => void add()}>
          +
        </button>
      </div>
      {err && <p className="muted small">⚠ {err}</p>}
    </>
  )
}

/** circular SVG relation graph — nodes = NPCs with ≥1 relation */
function RelGraph({
  npcs,
  relations,
  onSelect
}: {
  npcs: DbNpc[]
  relations: NpcRelation[]
  onSelect: (id: number) => void
}): React.JSX.Element {
  const connected = useMemo(() => {
    const ids = new Set<number>()
    for (const r of relations) {
      ids.add(r.npc_a)
      ids.add(r.npc_b)
    }
    return npcs.filter((n) => ids.has(n.id))
  }, [npcs, relations])

  if (connected.length === 0) {
    return <p className="muted small">Žádné relace — přidej je v detailu NPC.</p>
  }

  const W = 340
  const H = 300
  const cx = W / 2
  const cy = H / 2
  const R = Math.min(W, H) / 2 - 46
  const pos = new Map<number, { x: number; y: number }>()
  connected.forEach((n, i) => {
    const a = (i / connected.length) * 2 * Math.PI - Math.PI / 2
    pos.set(n.id, { x: cx + R * Math.cos(a), y: cy + R * Math.sin(a) })
  })

  return (
    <svg className="rel-graph" viewBox={`0 0 ${W} ${H}`}>
      {relations.map((r) => {
        const a = pos.get(r.npc_a)
        const b = pos.get(r.npc_b)
        if (!a || !b) return null
        const mx = (a.x + b.x) / 2
        const my = (a.y + b.y) / 2
        return (
          <g key={r.id}>
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="rel-edge" />
            <text x={mx} y={my} className="rel-edge-label">
              {r.relation}
            </text>
          </g>
        )
      })}
      {connected.map((n) => {
        const p = pos.get(n.id)!
        return (
          <g key={n.id} onClick={() => onSelect(n.id)} className="rel-node">
            <circle cx={p.x} cy={p.y} r={17} className={`rel-circle s-${n.status}`} />
            <text x={p.x} y={p.y + 30} className="rel-node-label">
              {n.name}
            </text>
          </g>
        )
      })}
    </svg>
  )
}
