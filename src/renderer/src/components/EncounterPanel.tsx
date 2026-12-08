import { useEffect, useMemo, useState } from 'react'
import type {
  CombatState,
  DocMeta,
  DocMonsterRef,
  EncounterPreset,
  EncounterPresetEntry,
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
type GroupEntry = { ref: DocMonsterRef; count: number }

const BAND_CLASS: Record<string, string> = {
  trivial: 'enc-band-trivial',
  easy: 'enc-band-easy',
  medium: 'enc-band-medium',
  hard: 'enc-band-hard',
  deadly: 'enc-band-deadly'
}

function encounterKey(sectionAnchor: string): string {
  return sectionAnchor || '(bez scény)'
}

function monsterKey(name: string): string {
  return name.toLowerCase()
}

function clampCount(value: number): number {
  return Math.max(0, Math.min(999, Math.floor(Number.isFinite(value) ? value : 0)))
}

/** document rows plus preset-only rows, without duplicate monster names */
function mergeGroupEntries(base: GroupEntry[], extras: GroupEntry[] | undefined): GroupEntry[] {
  const out = base.map((e) => ({ ...e }))
  const seen = new Set(out.map((e) => monsterKey(e.ref.name)))
  for (const extra of extras ?? []) {
    const key = monsterKey(extra.ref.name)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ ...extra })
  }
  return out
}

export function EncounterPanel({ campaignId, fileRel, docMeta, docContent }: Props): React.JSX.Element {
  const [party, setParty] = useState<PartyMember[]>([])
  const [snapshot, setSnapshot] = useState<PartySnapshot>({ count: 0, levels: [], averageLevel: 0, xpBudget: { easy: 0, medium: 0, hard: 0, deadly: 0 } })
  const [draftName, setDraftName] = useState('')
  const [partyOpen, setPartyOpen] = useState(false)
  const [statblocks, setStatblocks] = useState<StatblockMap>({})
  const [countOverrides, setCountOverrides] = useState<Record<string, Record<string, number>>>({})
  const [extraRefs, setExtraRefs] = useState<Record<string, GroupEntry[]>>({})
  const [presets, setPresets] = useState<EncounterPreset[]>([])
  const [presetNames, setPresetNames] = useState<Record<string, string>>({})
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

  const reloadPresets = async (): Promise<void> => {
    if (!campaignId || !fileRel) {
      setPresets([])
      return
    }
    try {
      setPresets(await window.api.listEncounterPresets(campaignId, fileRel))
    } catch {
      setPresets([])
    }
  }

  useEffect(() => {
    setStatblocks({})
    setCountOverrides({})
    setExtraRefs({})
    setPresetNames({})
    setNotice('')
    setError('')
    reloadParty()
    reloadPresets()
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

  const countOf = (key: string, entry: GroupEntry): number =>
    countOverrides[key]?.[monsterKey(entry.ref.name)] ?? entry.count

  const setCount = (key: string, name: string, count: number): void => {
    setCountOverrides((prev) => ({
      ...prev,
      [key]: { ...(prev[key] ?? {}), [monsterKey(name)]: clampCount(count) }
    }))
  }

  const resetCounts = (key: string): void => {
    setCountOverrides((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
    setExtraRefs((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  const entriesOf = (key: string, groupEntries: GroupEntry[]): EncounterEntry[] =>
    groupEntries.map((e) => ({
      name: e.ref.name,
      count: countOf(key, e),
      xp: xpFromStatblock(statblocks[e.ref.name.toLowerCase()])
    }))

  const savePreset = async (
    key: string,
    sectionAnchor: string,
    groupEntries: GroupEntry[],
    entries: EncounterEntry[]
  ): Promise<void> => {
    if (!campaignId || !fileRel) return
    const name = (presetNames[key] ?? '').trim()
    if (!name) {
      setError('Zadej název presetu.')
      return
    }
    setError('')
    const presetEntries: EncounterPresetEntry[] = groupEntries
      .map((e) => ({
        name: e.ref.name,
        count: entries.find((x) => x.name === e.ref.name)?.count ?? e.count,
        ...(e.ref.slug ? { slug: e.ref.slug } : {}),
        ...(e.ref.statblockAnchor ? { statblockAnchor: e.ref.statblockAnchor } : {}),
        ...(e.ref.anchor ? { anchor: e.ref.anchor } : {})
      }))
      .filter((e) => e.count > 0)
    const res = await window.api.saveEncounterPreset({
      campaign: campaignId,
      fileRel,
      sectionAnchor,
      name,
      entries: presetEntries
    })
    if (!res.ok) {
      setError(res.error)
      return
    }
    await reloadPresets()
    setNotice(`Preset „${name}“ uložen (${presetEntries.length} druhů monster).`)
  }

  const applyPreset = (key: string, groupEntries: GroupEntry[], preset: EncounterPreset): void => {
    const counts = new Map(preset.entries.map((e) => [monsterKey(e.name), e.count]))
    const documentNames = new Set(groupEntries.map((e) => monsterKey(e.ref.name)))
    const extras: GroupEntry[] = preset.entries
      .filter((e) => e.count > 0 && !documentNames.has(monsterKey(e.name)))
      .map((e) => ({
        count: e.count,
        ref: {
          name: e.name,
          ...(e.slug ? { slug: e.slug } : {}),
          ...(e.statblockAnchor ? { statblockAnchor: e.statblockAnchor } : {}),
          ...(e.anchor ? { anchor: e.anchor } : {})
        }
      }))
    const merged = mergeGroupEntries(groupEntries, extras)
    setExtraRefs((prev) => ({ ...prev, [key]: extras }))
    setCountOverrides((prev) => ({
      ...prev,
      [key]: Object.fromEntries(
        merged.map((e) => [monsterKey(e.ref.name), counts.get(monsterKey(e.ref.name)) ?? 0])
      )
    }))
    // Preset-only rows were not part of the initial document scan — resolve XP lazily.
    for (const extra of extras) {
      void resolveDocMonster(extra.ref, docContent, window.api.fetchMonster)
        .then((res) => {
          if (res.ok) {
            setStatblocks((prev) =>
              monsterKey(extra.ref.name) in prev
                ? prev
                : { ...prev, [monsterKey(extra.ref.name)]: res.statblock }
            )
          }
        })
        .catch(() => undefined)
    }
    setPresetNames((prev) => ({ ...prev, [key]: preset.name }))
    setNotice(`Preset „${preset.name}“ načten — obtížnost je přepočtená.`)
  }

  const removePreset = async (preset: EncounterPreset): Promise<void> => {
    await window.api.deleteEncounterPreset(preset.id)
    await reloadPresets()
    setNotice(`Preset „${preset.name}“ smazán.`)
  }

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
    groupEntries: GroupEntry[],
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
        const key = encounterKey(g.sectionAnchor)
        const allGroupEntries = mergeGroupEntries(g.entries, extraRefs[key])
        const entries = entriesOf(key, allGroupEntries)
        const analysis = analyzeEncounter(entries, snapshot.levels)
        const recs = recommendations(analysis, entries, snapshot.levels)
        const cardPresets = [...presets].sort((a, b) => {
          const aHere = (a.sectionAnchor || '') === (g.sectionAnchor || '') ? 0 : 1
          const bHere = (b.sectionAnchor || '') === (g.sectionAnchor || '') ? 0 : 1
          return aHere - bHere || a.name.localeCompare(b.name, 'cs')
        })
        const countsChanged =
          (extraRefs[key]?.length ?? 0) > 0 || allGroupEntries.some((e) => countOf(key, e) !== e.count)
        const variants: { kind: VariantKind; label: string }[] = [
          { kind: 'easy', label: VARIANT_LABEL_CS.easy },
          { kind: 'medium', label: VARIANT_LABEL_CS.medium },
          { kind: 'deadly', label: VARIANT_LABEL_CS.deadly }
        ]
        return (
          <div key={g.sectionAnchor || '(bez)'} className="encounter-card">
            <h4 className="panel-h">{g.title}</h4>
            <div className="enc-line">
              {allGroupEntries.map((e) => (
                <span key={e.ref.name} className="enc-entry">
                  <input
                    className="enc-count-input"
                    type="number"
                    min={0}
                    max={999}
                    aria-label={`Počet ${e.ref.name}`}
                    value={countOf(key, e)}
                    onChange={(ev) => setCount(key, e.ref.name, Number(ev.target.value))}
                  />
                  × {e.ref.name}
                  {entries.find((x) => x.name === e.ref.name)?.xp !== undefined && (
                    <span className="muted"> ({entries.find((x) => x.name === e.ref.name)?.xp} XP)</span>
                  )}
                </span>
              ))}
              {countsChanged && (
                <button className="ghost enc-reset" title="Vrátit počty z dokumentu" onClick={() => resetCounts(key)}>
                  ↩ dokument
                </button>
              )}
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
            <div className="enc-presets">
              <div className="enc-preset-save">
                <input
                  placeholder="Název presetu"
                  aria-label={`Název presetu pro ${g.title}`}
                  value={presetNames[key] ?? ''}
                  onChange={(e) => setPresetNames((prev) => ({ ...prev, [key]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void savePreset(key, g.sectionAnchor, allGroupEntries, entries)
                  }}
                />
                <button
                  className="ghost"
                  disabled={!entries.some((e) => e.count > 0)}
                  onClick={() => void savePreset(key, g.sectionAnchor, allGroupEntries, entries)}
                >
                  💾 Uložit preset
                </button>
              </div>
              {cardPresets.length > 0 && (
                <div className="enc-preset-list">
                  {cardPresets.map((p) => (
                    <div key={p.id} className="enc-preset-row">
                      <button className="ghost enc-preset-load" onClick={() => applyPreset(key, g.entries, p)}>
                        {p.name}
                      </button>
                      <span className="muted small">
                        {p.entries.map((e) => `${e.count}× ${e.name}`).join(', ')}
                        {(p.sectionAnchor || '') !== (g.sectionAnchor || '') &&
                          ` · ${docMeta?.headings.find((h) => h.anchor === p.sectionAnchor)?.text ?? 'jiná scéna'}`}
                      </span>
                      <button
                        className="ghost"
                        title={`Smazat preset ${p.name}`}
                        onClick={() => void removePreset(p)}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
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
                          void createCombat(allGroupEntries, v.entries, `${g.title} (${label})`)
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
              onClick={() => void createCombat(allGroupEntries, entries, g.title)}
            >
              {busy === g.title ? '⏳ Vytvářím…' : '⚔ Vytvořit combat tracker pro scénu'}
            </button>
          </div>
        )
      })}
    </div>
  )
}
