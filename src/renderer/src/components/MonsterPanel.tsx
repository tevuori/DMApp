import { useEffect, useMemo, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeRaw from 'rehype-raw'
import type { DocMeta, DocMonsterRef, MonsterAttack, MonsterStatblock } from '../../../shared/types'
import { extractSection } from '../lib/markdown'
import { rollDice } from '../lib/dice'
import { mdComponents } from './MarkdownView'

interface Props {
  currentFileRel: string | null
  docMeta: DocMeta | null
  docContent: string
  onRoll: (expression: string, total: number, detail: string, label: string) => void
}

function fmtMod(n: number): string {
  return n >= 0 ? `+${n}` : `${n}`
}

export function MonsterPanel({ currentFileRel, docMeta, docContent, onRoll }: Props): React.JSX.Element {
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [monster, setMonster] = useState<MonsterStatblock | null>(null)
  const [cached, setCached] = useState(false)
  const [saved, setSaved] = useState<{ slug: string; name: string }[]>([])
  const [notice, setNotice] = useState('')
  /** currently shown statblock from the open document itself */
  const [docSection, setDocSection] = useState<{
    name: string
    anchor: string
    slug?: string
    md: string
  } | null>(null)

  const sectionComponents = useMemo<Components>(() => mdComponents('', onRoll), [onRoll])

  const openDocMonster = (m: DocMonsterRef): void => {
    if (m.anchor) {
      const md = extractSection(docContent, m.anchor)
      if (md) {
        // drop the heading line — the panel already shows the name
        setDocSection({ name: m.name, anchor: m.anchor, slug: m.slug, md: md.replace(/^[^\n]*\n/, '') })
        return
      }
    }
    if (m.slug) load(m.slug)
    else setInput(m.name)
  }

  const reloadSaved = (): void => {
    window.api.listMonsters().then(setSaved)
  }
  useEffect(reloadSaved, [])

  const load = async (query?: string): Promise<void> => {
    const q = (query ?? input).trim()
    if (!q) return
    setBusy(true)
    setError('')
    setNotice('')
    const res = await window.api.fetchMonster(q)
    setBusy(false)
    if (!res.ok) {
      setError(res.error)
      return
    }
    setMonster(res.monster)
    setCached(res.cached)
    reloadSaved()
  }

  const refresh = async (): Promise<void> => {
    if (!monster) return
    setBusy(true)
    const res = await window.api.refreshMonster(monster.slug)
    setBusy(false)
    if (res.ok) {
      setMonster(res.monster)
      setCached(false)
      setNotice('Aktualizováno z AIDEDD.')
    }
  }

  const docHeading = monster ? `## ${monster.name} — AideDD 2014` : ''
  const inDoc =
    !!monster &&
    !!currentFileRel &&
    docContent.split('\n').some((l) => l.trim() === docHeading)

  const insertMd = async (): Promise<void> => {
    if (!monster || !currentFileRel) return
    const md = await window.api.monsterToMarkdown(monster)
    const res = await window.api.appendFile(currentFileRel, `\n\n---\n\n${md}\n`)
    setNotice(res.ok ? 'Vloženo na konec dokumentu.' : `Chyba: ${res.error}`)
  }

  const removeMd = async (): Promise<void> => {
    if (!monster || !currentFileRel) return
    const res = await window.api.removeSection(currentFileRel, docHeading)
    setNotice(res.ok ? 'Sekce odebrána z dokumentu.' : `Chyba: ${res.error}`)
  }

  const copyMd = async (): Promise<void> => {
    if (!monster) return
    const md = await window.api.monsterToMarkdown(monster)
    await navigator.clipboard.writeText(md)
    setNotice('Markdown zkopírováno do schránky.')
  }

  const roll = (expr: string, label: string): void => {
    const r = rollDice(expr)
    if (r) onRoll(r.expression, r.total, r.detail, label)
  }

  return (
    <div className="monster-panel">
      <div className="monster-search">
        <input
          placeholder="bandit / aidedd URL"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && load()}
        />
        <button onClick={() => load()} disabled={busy}>
          {busy ? '…' : 'Načíst'}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {notice && <p className="muted small">{notice}</p>}

      {(docMeta?.monsters.length ?? 0) > 0 && (
        <>
          <h4 className="panel-h">V dokumentu</h4>
          <div className="monster-saved">
            {docMeta!.monsters.map((m) => (
              <button
                key={m.name}
                className={`chip ${!m.slug && !m.anchor ? 'noslug' : ''} ${docSection?.anchor === m.anchor && m.anchor ? 'active' : ''}`}
                title={
                  m.anchor
                    ? 'Statblock v dokumentu — klik zobrazí makra'
                    : m.slug
                      ? `AIDEDD: ${m.slug}`
                      : 'České jméno — zadej anglický slug/URL ručně'
                }
                onClick={() => openDocMonster(m)}
              >
                {m.anchor ? '◆ ' : ''}
                {m.name}
                {m.count ? ` ×${m.count}` : ''}
              </button>
            ))}
          </div>
        </>
      )}

      {saved.length > 0 && (
        <>
          <h4 className="panel-h">Knihovna</h4>
          <div className="monster-saved">
          {saved.map((s) => (
            <button
              key={s.slug}
              className={`chip ${monster?.slug === s.slug ? 'active' : ''}`}
              onClick={() => load(s.slug)}
            >
              {s.name}
            </button>
          ))}
          </div>
        </>
      )}

      {docSection && (
        <div className="statblock doc-statblock">
          <div className="stat-head">
            <h4>{docSection.name}</h4>
            <div className="muted small">statblock z dokumentu</div>
          </div>
          <div className="doc-statblock-body">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              rehypePlugins={[rehypeRaw]}
              components={sectionComponents}
            >
              {docSection.md}
            </ReactMarkdown>
          </div>
          <div className="monster-actions">
            <button
              className="ghost"
              onClick={() =>
                document.getElementById(docSection.anchor)?.scrollIntoView({ behavior: 'smooth' })
              }
              title="Odscrollovat na statblock v otevřeném dokumentu"
            >
              ↗ v dokumentu
            </button>
            {docSection.slug && (
              <button className="ghost" onClick={() => load(docSection.slug!)} disabled={busy}>
                {busy ? '…' : 'AIDEDD'}
              </button>
            )}
            <button className="ghost" onClick={() => setDocSection(null)}>
              ✕
            </button>
          </div>
        </div>
      )}

      {monster && (
        <div className="statblock">
          <div className="stat-head">
            <h4>{monster.name}</h4>
            <div className="muted small">{monster.typeLine}</div>
          </div>
          <div className="stat-line">
            <strong>AC</strong> {monster.ac} · <strong>HP</strong> {monster.hp}
            {monster.hpFormula && ` (${monster.hpFormula})`} · <strong>Rychlost</strong>{' '}
            {monster.speed}
          </div>
          <div className="abilities">
            {(['str', 'dex', 'con', 'int', 'wis', 'cha'] as const).map((k) => (
              <div key={k} className="ability">
                <div className="ability-name">{k.toUpperCase()}</div>
                <div>
                  {monster.abilities[k]?.score} ({fmtMod(monster.abilities[k]?.mod ?? 0)})
                </div>
              </div>
            ))}
          </div>
          {monster.extras.map((e) => (
            <div key={e.label} className="stat-extra">
              <strong>{e.label}:</strong> {e.value}
            </div>
          ))}

          {monster.sections.map((sec) => (
            <div key={sec.title} className="stat-section">
              <h5>{sec.title}</h5>
              {sec.items.map((it, i) => (
                <div key={i} className="stat-item">
                  <div className="stat-item-name">{it.name}</div>
                  {it.attack ? (
                    <AttackMacros attack={it.attack} monsterName={monster.name} onRollBtn={roll} />
                  ) : (
                    <div className="muted small">{it.text}</div>
                  )}
                </div>
              ))}
            </div>
          ))}

          <div className="monster-actions">
            {inDoc ? (
              <button
                className="danger"
                onClick={removeMd}
                title={`Odebere sekci "${docHeading}" z otevřeného dokumentu`}
              >
                Odebrat z dokumentu
              </button>
            ) : (
              <button
                onClick={insertMd}
                disabled={!currentFileRel}
                title={currentFileRel ? '' : 'Nejdřív otevři dokument'}
              >
                Vložit MD do dokumentu
              </button>
            )}
            <button className="ghost" onClick={copyMd}>
              Kopírovat MD
            </button>
            <button className="ghost" onClick={refresh} disabled={busy}>
              ↻ AIDEDD
            </button>
          </div>
          <div className="muted small">
            <a href={monster.sourceUrl} target="_blank" rel="noreferrer">
              {monster.sourceUrl}
            </a>
            {cached && ' · z cache'}
          </div>
        </div>
      )}
    </div>
  )
}

function AttackMacros({
  attack,
  monsterName,
  onRollBtn
}: {
  attack: MonsterAttack
  monsterName: string
  onRollBtn: (expr: string, label: string) => void
}): React.JSX.Element {
  const label = `${monsterName} — ${attack.name}`
  return (
    <div className="attack">
      <div className="muted small">{attack.text}</div>
      <div className="attack-btns">
        {attack.toHit !== undefined && (
          <button
            className="macro-btn"
            onClick={() => onRollBtn(`1d20${fmtMod(attack.toHit!)}`, `${label} — zásah`)}
          >
            zásah {fmtMod(attack.toHit)}
          </button>
        )}
        {attack.damage.map((d, i) => (
          <span key={i}>
            <button className="macro-btn" onClick={() => onRollBtn(d.expr, `${label} — ${d.type}`)}>
              {d.expr} {d.type}
            </button>
            <button
              className="macro-btn crit"
              onClick={() =>
                onRollBtn(
                  d.expr.replace(/(\d+)d(\d+)/g, (_m, n, s) => `${+n * 2}d${s}`),
                  `${label} — KRIT ${d.type}`
                )
              }
            >
              krit
            </button>
          </span>
        ))}
      </div>
    </div>
  )
}
