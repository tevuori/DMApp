import { useEffect, useMemo, useState } from 'react'
import type {
  CombatState,
  DocMeta,
  DocMonsterRef,
  MonsterStatblock,
  PartyMember,
  PartySnapshot
} from '../../../shared/types'
import {
  analyzeEncounter,
  BAND_LABEL_CS,
  generateVariant,
  recommendations,
  VARIANT_LABEL_CS,
  variantToMarkdownRows,
  xpFromStatblock,
  type EncounterEntry,
  type VariantKind
} from '../lib/difficulty'
import { groupEncounterMonsters, resolveDocMonster, combatantsFromMonster } from '../lib/combatImport'

interface Props {
  campaignId: string | null
  fileRel: string | null
  docMeta: DocMeta | null
  docContent: string
}

function nowIso(): string {
  return new Date().toISOString()
}

/** statblock cache keyed by monster lowercase name — resolution is async (AIDEDD) */
type StatblockMap = Record<string, MonsterStatblock | null>

const BAND_CLASS: Record<string, string> = {
  trivial: 'enc-band-trivial',
  easy: 'enc-band-easy',
  medium: 'enc-band-medium',
  hard: 'enc-band-hard',
  deadly: 'enc-band-deadly'
}

export function EncounterPanel({ campaignId, fileRel, docMeta, docContent }: Props): React.JSX.Element {
  const [party, setParty] = useState<PartyMember[]>([])
  const [snapshot, setSnapshot] = useState<PartySnapshot>({ count: 0, levels: [], averageLevel: 0, xpBudget: { easy: 0, medium: 0, hard: 0, deadly: 0 } })
  const [draftName, setDraftName] = useState('')
  const [partyOpen, setPartyOpen] = useState(false)
  const [statblocks, setStatblocks] = useState<StatblockMap>({})
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')

  const groups = useMemo(() => groupEncounterMonsters(docMeta), [docMeta])

  const reloadParty = async (): Promise<void> => {
    if (!campaignId) return
    const [members, snap] = await Promise.all([
      window.api.listParty(campaignId),
      window.api.getPartySnapshot(campaignId)
    ])
    setParty(members)
    setSnapshot(snap)
  }

  useEffect(() => {
    setStatblocks({})
    setNotice('')
    reloadParty()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignId, fileRel])

  // resolve statblocks of all encounter monsters (for XP) — progressive, cached
  useEffect(() => {
    if (!docMeta || groups.length === 0) return
    let cancelled = false
    const refs = new Map<string, DocMonsterRef>()
    for (const g of groups) for (const e of g.entries) refs.set(e.ref.name.toLowerCase(), e.ref)
    ;(async () => {
      for (const [key, ref] of refs) {
        if (cancelled) return
        const res = await resolveDocMonster(ref, docContent, window.api.fetchMonster).catch(() => null)
        if (cancelled) return
        setStatblocks((prev) => (key in prev ? prev : { ...prev, [key]: res?.ok ? res.statblock : null }))
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docMeta, docContent])

  const entriesOf = (groupEntries: { ref: DocMonsterRef; count: number }[]): EncounterEntry[] =>
    groupEntries.map((e) => ({
      name: e.ref.name,
      count: e.count,
      xp: xpFromStatblock(statblocks[e.ref.name.toLowerCase()])
    }))

  const savePartyMember = async (members: { name: string; level: number }[]): Promise<void> => {
    if (!campaignId) return
    await window.api.saveParty(campaignId, members)
    await reloadParty()
  }

  const addMember = async (): Promise<void> => {
    const name = draftName.trim()
    if (!name) return
    await savePartyMember([...party.map((p) => ({ name: p.name, level: p.level })), { name, level: 1 }])
    setDraftName('')
  }

  const updateLevel = async (id: number, level: number): Promise<void> => {
    await savePartyMember(
      party.map((p) => ({ name: p.name, level: p.id === id ? level : p.level }))
    )
  }

  const removeMember = async (id: number): Promise<void> => {
    await savePartyMember(party.filter((p) => p.id !== id).map((p) => ({ name: p.name, level: p.level })))
  }

  const copyVariant = async (entries: EncounterEntry[], label: string): Promise<void> => {
    const rows = variantToMarkdownRows(entries)
    if (!rows.length) return
    await navigator.clipboard.writeText(rows.join('\n'))
    setNotice(`Varianta „${label}" zkopírována do schránky.`)
  }

  /**
   * One-click combat tracker: build a fresh CombatState in `setup`, prefill
   * combatants from the encounter table + resolved statblocks and commit it.
   * The ⚔ combat tab picks it up via loadActiveCombat.
   */
  const createCombat = async (
    groupEntries: { ref: DocMonsterRef; count: number }[],
    entries: EncounterEntry[],
    title: string
  ): Promise<void> => {
    if (!campaignId || !fileRel) return
    setBusy(title)
    setError('')
    setNotice('')
    try {
      const ts = nowIso()
      const combatants: CombatState['combatants'] = []
      const failures: string[] = []
      for (const entry of groupEntries) {
        const count = entries.find((e) => e.name === entry.ref.name)?.count ?? entry.count
        if (count <= 0) continue
        const res = await resolveDocMonster(entry.ref, docContent, window.api.fetchMonster).catch(() => null)
        if (!res?.ok) {
          failures.push(entry.ref.name)
          continue
        }
        const offset = combatants.length
        combatants.push(
          ...combatantsFromMonster(res.statblock, count, entry.ref.statblockAnchor ?? entry.ref.anchor).map(
            (c, i) => ({ ...c, sortOrder: offset + i })
          )
        )
      }
      if (!combatants.length) {
        setError('Nepodařilo se vyřešit žádné monstrum — chybí statblocky.')
        return
      }
      const state: CombatState = {
        id: crypto.randomUUID(),
        campaign: campaignId,
        fileRel,
        name: title,
        status: 'setup',
        round: 0,
        activeId: null,
        combatants,
        createdAt: ts,
        updatedAt: ts
      }
      await window.api.commitCombat({
        state,
        events: [
          {
            combatId: state.id,
            campaign: campaignId,
            fileRel,
            round: 0,
            kind: 'system',
            text: `Encounter „${title}" vytvořen z encounter builderu (${combatants.length} combatantů)`,
            dataJson: '{}'
          }
        ]
      })
      setNotice(
        `⚔ Combat „${title}" připraven (${combatants.length} combatantů) — otevři záložku ⚔.` +
          (failures.length ? ` Nepodařilo se: ${failures.join(', ')}.` : '')
      )
    } catch (err) {
      setError(`Combat se nepodařilo vytvořit: ${String(err)}`)
    } finally {
      setBusy('')
    }
  }

  if (!campaignId || !fileRel) {
    return <div className="panel"><p className="muted">Otevři session dokument pro analýzu encounterů.</p></div>
  }

  return (
    <div className="panel encounter-panel">
      <button className="ghost import-toggle" onClick={() => setPartyOpen(!partyOpen)}>
        {partyOpen ? '▾' : '▸'} Party ({snapshot.count} členů, prům. level {snapshot.averageLevel.toFixed(1)})
      </button>
      {partyOpen && (
        <div className="party-editor">
          {party.map((p) => (
            <div key={p.id} className="party-row">
              <span className="party-name">{p.name}</span>
              <input
                type="number"
                min={1}
                max={20}
                value={p.level}
                onChange={(e) => updateLevel(p.id, Number(e.target.value))}
              />
              <button className="ghost" title="Odebrat" onClick={() => removeMember(p.id)}>
                ✕
              </button>
            </div>
          ))}
          <div className="party-row">
            <input
              placeholder="Jméno PC"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void addMember()
              }}
            />
            <button className="ghost" onClick={() => void addMember()}>
              + Přidat
            </button>
          </div>
          <p className="muted small">Dočasné party profily — později napojené na plnou správu PC.</p>
        </div>
      )}

      {notice && <p className="notice small">{notice}</p>}
      {error && <p className="error small">{error}</p>}

      {!groups.length && (
        <p className="muted small">V dokumentu nejsou detekované encounter tabulky (`N× Monstrum` v tabulce).</p>
      )}

      {groups.map((g) => {
        const entries = entriesOf(g.entries)
        const analysis = analyzeEncounter(entries, snapshot.levels)
        const recs = recommendations(analysis, entries, snapshot.levels)
        const variants: { kind: VariantKind; label: string }[] = [
          { kind: 'easy', label: VARIANT_LABEL_CS.easy },
          { kind: 'medium', label: VARIANT_LABEL_CS.medium },
          { kind: 'deadly', label: VARIANT_LABEL_CS.deadly }
        ]
        return (
          <div key={g.sectionAnchor || '(bez)'} className="encounter-card">
            <h4 className="panel-h">{g.title}</h4>
            <div className="enc-line">
              {g.entries.map((e) => (
                <span key={e.ref.name} className="enc-entry">
                  {e.count}× {e.ref.name}
                  {entries.find((x) => x.name === e.ref.name)?.xp !== undefined && (
                    <span className="muted"> ({entries.find((x) => x.name === e.ref.name)?.xp} XP)</span>
                  )}
                </span>
              ))}
            </div>
            <div className={`enc-difficulty ${BAND_CLASS[analysis.band]}`}>
              <strong>{BAND_LABEL_CS[analysis.band]}</strong>
              <span className="muted small">
                {' '}— {analysis.rawXp} XP ×{analysis.multiplier} = {analysis.adjustedXp} upraveného XP
                {snapshot.count > 0 &&
                  ` (prahy party: ${analysis.thresholds.easy}/${analysis.thresholds.medium}/${analysis.thresholds.hard}/${analysis.thresholds.deadly})`}
              </span>
            </div>
            <ul className="enc-recs">
              {recs.map((r, i) => (
                <li key={i} className="small">{r}</li>
              ))}
            </ul>
            <div className="enc-variants">
              {variants.map(({ kind, label }) => {
                const v = generateVariant(entries, snapshot.levels, kind)
                return (
                  <div key={kind} className="enc-variant">
                    <span className="enc-variant-label">
                      {label}: {v.entries.filter((e) => e.count > 0).map((e) => `${e.count}× ${e.name}`).join(', ') || '—'}
                      <span className="muted small"> ({v.analysis.adjustedXp} XP)</span>
                    </span>
                    <span className="enc-variant-actions">
                      <button
                        className="ghost"
                        title="Kopírovat řádky encounter tabulky"
                        disabled={!v.entries.some((e) => e.count > 0)}
                        onClick={() => void copyVariant(v.entries, label)}
                      >
                        📋
                      </button>
                      <button
                        className="ghost"
                        title="Vytvořit combat tracker s touto variantou"
                        disabled={busy !== '' || snapshot.count === 0}
                        onClick={() =>
                          void createCombat(g.entries, v.entries, `${g.title} (${label})`)
                        }
                      >
                        ⚔
                      </button>
                    </span>
                  </div>
                )
              })}
            </div>
            <button
              className="enc-create-combat"
              disabled={busy !== ''}
              onClick={() => void createCombat(g.entries, entries, g.title)}
            >
              {busy === g.title ? '⏳ Vytvářím…' : '⚔ Vytvořit combat tracker pro scénu'}
            </button>
          </div>
        )
      })}
    </div>
  )
}
