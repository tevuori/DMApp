import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  Combatant,
  CombatantKind,
  CombatEvent,
  CombatState,
  DocMeta,
  DocMonsterRef,
  MonsterAttack
} from '../../../shared/types'
import {
  advanceTurn,
  applyDamage,
  applyHealing,
  critDiceExpr,
  endCombat,
  flattenMonsterActions,
  formatCombatLog,
  makeAttackDamageEvent,
  makeAttackEvent,
  makeEvent,
  replaceCombatant,
  sortCombatants,
  startCombat,
  type CombatMutation,
  type FlatMonsterAction
} from '../lib/combat'
import {
  combatantsFromMonster,
  dexInitiativeExpr,
  groupEncounterMonsters,
  resolveDocMonster
} from '../lib/combatImport'
import { rollDice, type RollResult } from '../lib/dice'

interface Props {
  campaignId: string | null
  fileRel: string | null
  docMeta: DocMeta | null
  docContent: string
  onRoll: (expression: string, total: number, detail: string, label: string) => void
}

interface PendingHit {
  key: string
  action: FlatMonsterAction
  targetId: string
  hit: boolean | null
  attackTotal?: number
  rolledParts?: number[]
}

const CONDITIONS = ['blinded', 'charmed', 'frightened', 'grappled', 'incapacitated', 'paralyzed', 'poisoned', 'prone', 'restrained', 'stunned', 'unconscious']

function nowIso(): string {
  return new Date().toISOString()
}

function newCombat(campaign: string, fileRel: string): CombatState {
  const ts = nowIso()
  return {
    id: crypto.randomUUID(),
    campaign,
    fileRel,
    name: 'Nový encounter',
    status: 'setup',
    round: 0,
    activeId: null,
    combatants: [],
    createdAt: ts,
    updatedAt: ts
  }
}

function emptyCombatant(sortOrder: number): Combatant {
  return {
    id: crypto.randomUUID(),
    kind: 'pc',
    name: '',
    initiative: null,
    dexMod: 0,
    maxHp: 1,
    hp: 1,
    tempHp: 0,
    conditions: [],
    concentration: null,
    reactionUsed: false,
    defeated: false,
    sortOrder
  }
}

function fmtSigned(n: number): string {
  return n >= 0 ? `+${n}` : `${n}`
}

function touch(state: CombatState): CombatState {
  return { ...state, updatedAt: nowIso() }
}

export function CombatPanel({ campaignId, fileRel, docMeta, docContent, onRoll }: Props): React.JSX.Element {
  const [combat, setCombat] = useState<CombatState | null>(null)
  const combatRef = useRef<CombatState | null>(null)
  const commitChain = useRef<Promise<void>>(Promise.resolve())
  const hpDeltaInFlight = useRef(new Set<string>())
  const attackDamageInFlight = useRef(new Set<string>())
  const [events, setEvents] = useState<CombatEvent[]>([])
  const [expanded, setExpanded] = useState<string | null>(null)
  const [targetByActor, setTargetByActor] = useState<Record<string, string>>({})
  const [pending, setPending] = useState<PendingHit | null>(null)
  const [hpDraft, setHpDraft] = useState<Record<string, string>>({})
  const [conditionDraft, setConditionDraft] = useState<Record<string, string>>({})
  const [concentrationDraft, setConcentrationDraft] = useState<Record<string, string | undefined>>({})
  const [manual, setManual] = useState({ name: '', kind: 'pc' as CombatantKind, maxHp: 10, ac: '', dexMod: 0 })
  const [importOpen, setImportOpen] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const encounterGroups = useMemo(() => groupEncounterMonsters(docMeta), [docMeta])
  const statblockRefs = useMemo(
    () => (docMeta?.monsters ?? []).filter((m) => m.statblockAnchor),
    [docMeta]
  )

  useEffect(() => {
    let cancelled = false
    setCombatLocal(null)
    setEvents([])
    setPending(null)
    setError('')
    if (!campaignId || !fileRel) return
    window.api.loadActiveCombat(campaignId, fileRel).then(async (state) => {
      if (cancelled) return
      setCombatLocal(state)
      if (state) setEvents(await window.api.getCombatEvents(state.id))
    })
    return () => {
      cancelled = true
    }
  }, [campaignId, fileRel])

  const setCombatLocal = (state: CombatState | null): void => {
    combatRef.current = state
    setCombat(state)
  }

  const commitMutation = async (mutation: CombatMutation): Promise<void> => {
    setError('')
    setCombatLocal(mutation.state)
    const run = commitChain.current.then(async () => {
      await window.api.commitCombat({ state: mutation.state, events: mutation.events })
      if (combatRef.current?.id === mutation.state.id) {
        setEvents(await window.api.getCombatEvents(mutation.state.id))
      }
    })
    commitChain.current = run.catch(() => undefined)
    try {
      await run
    } catch (err) {
      setError(`Combat state se nepodařilo uložit: ${String(err)}`)
    }
  }

  const ensureCombat = (): CombatState => {
    if (combatRef.current) return combatRef.current
    return newCombat(campaignId ?? '', fileRel ?? '')
  }

  const roll = (expr: string, label: string): RollResult | null => {
    const r = rollDice(expr)
    if (r) onRoll(r.expression, r.total, r.detail, label)
    return r
  }

  const updateCombatant = async (
    id: string,
    fn: (c: Combatant) => Combatant,
    eventText?: (before: Combatant, after: Combatant) => string,
    kind: CombatEvent['kind'] = 'hp'
  ): Promise<void> => {
    const currentCombat = combatRef.current
    if (!currentCombat) return
    const before = currentCombat.combatants.find((c) => c.id === id)
    if (!before) return
    const after = fn(before)
    const state = replaceCombatant(currentCombat, after)
    const text = eventText?.(before, after)
    await commitMutation({
      state,
      events: text
        ? [
            makeEvent(state, kind, text, {
              actor: after.name,
              dataJson: JSON.stringify({
                before: {
                  hp: before.hp,
                  maxHp: before.maxHp,
                  tempHp: before.tempHp,
                  ac: before.ac,
                  initiative: before.initiative,
                  conditions: before.conditions,
                  concentration: before.concentration,
                  reactionUsed: before.reactionUsed,
                  defeated: before.defeated
                },
                after: {
                  hp: after.hp,
                  maxHp: after.maxHp,
                  tempHp: after.tempHp,
                  ac: after.ac,
                  initiative: after.initiative,
                  conditions: after.conditions,
                  concentration: after.concentration,
                  reactionUsed: after.reactionUsed,
                  defeated: after.defeated
                }
              })
            })
          ]
        : []
    })
  }

  const maxSortOrder = (state: CombatState): number =>
    Math.max(-1, ...state.combatants.map((c) => c.sortOrder)) + 1

  const addManual = async (): Promise<void> => {
    if (!campaignId || !fileRel || !manual.name.trim()) return
    const base = ensureCombat()
    const c: Combatant = {
      ...emptyCombatant(maxSortOrder(base)),
      kind: manual.kind,
      name: manual.name.trim(),
      maxHp: Math.max(1, manual.maxHp),
      hp: Math.max(1, manual.maxHp),
      ac: manual.ac.trim() ? Number(manual.ac) : undefined,
      dexMod: manual.dexMod
    }
    const state = touch({ ...base, name: base.name || 'Encounter', combatants: [...base.combatants, c] })
    await commitMutation({
      state,
      events: [makeEvent(state, 'system', `${c.name} přidán do boje`, { actor: c.name })]
    })
    setManual({ ...manual, name: '' })
  }

  const addMonster = async (ref: DocMonsterRef, count: number, sourceAnchor?: string): Promise<boolean> => {
    if (!campaignId || !fileRel) return false
    const res = await resolveDocMonster(ref, docContent, window.api.fetchMonster)
    if (!res.ok) {
      setError(res.error)
      return false
    }
    const base = ensureCombat()
    const offset = maxSortOrder(base)
    const additions = combatantsFromMonster(res.statblock, count, sourceAnchor).map((c, i) => ({
      ...c,
      sortOrder: offset + i
    }))
    const state = touch({ ...base, combatants: [...base.combatants, ...additions] })
    await commitMutation({
      state,
      events: [
        makeEvent(
          state,
          'system',
          `${res.statblock.name} importován do boje (${additions.length}×, ${res.source === 'aidedd' ? 'AIDEDD' : 'dokument'})`,
          { dataJson: JSON.stringify({ source: res.source, count: additions.length }) }
        )
      ]
    })
    return true
  }

  const importEntry = async (ref: DocMonsterRef, count: number, sourceAnchor?: string): Promise<void> => {
    setBusy(ref.name)
    setError('')
    try {
      await addMonster(ref, count, sourceAnchor)
    } finally {
      setBusy('')
    }
  }

  const importScene = async (sectionAnchor: string): Promise<void> => {
    const group = encounterGroups.find((g) => g.sectionAnchor === sectionAnchor)
    if (!group) return
    setBusy(group.title)
    setError('')
    const failures: string[] = []
    try {
      for (const entry of group.entries) {
        const ok = await addMonster(entry.ref, entry.count, sectionAnchor)
        if (!ok) failures.push(entry.ref.name)
      }
      if (failures.length) setError(`Nepodařilo se importovat: ${failures.join(', ')}`)
    } finally {
      setBusy('')
    }
  }

  const rollInitiative = async (c: Combatant, silentState?: CombatState): Promise<{ initiative: number; state: CombatState } | null> => {
    const base = silentState ?? combatRef.current
    if (!base) return null
    const current = base.combatants.find((x) => x.id === c.id) ?? c
    const r = roll(dexInitiativeExpr(current.dexMod), `${base.round ? `Kolo ${base.round} — ` : ''}${current.name} — iniciativa`)
    if (!r) return null
    const next = { ...current, initiative: r.total }
    return { initiative: r.total, state: replaceCombatant(base, next) }
  }

  const rollOneInitiative = async (c: Combatant): Promise<void> => {
    const res = await rollInitiative(c)
    if (res) await commitMutation({ state: res.state, events: [] })
  }

  const rollAllInitiatives = async (): Promise<CombatState | null> => {
    const initial = combatRef.current
    if (!initial) return null
    let state = initial
    const evs: CombatMutation['events'] = []
    for (const original of initial.combatants) {
      const current = state.combatants.find((c) => c.id === original.id)
      if (!current || current.initiative !== null) continue
      const r = roll(dexInitiativeExpr(current.dexMod), `${current.name} — iniciativa`)
      if (!r) continue
      const next = { ...current, initiative: r.total }
      state = replaceCombatant(state, next)
      evs.push(
        makeEvent(state, 'system', `${current.name} hodil iniciativu ${r.total}`, {
          actor: current.name,
          dataJson: JSON.stringify({ expression: r.expression, total: r.total, detail: r.detail })
        })
      )
    }
    await commitMutation({ state, events: evs })
    return state
  }

  const beginCombat = async (): Promise<void> => {
    const current = combatRef.current
    if (!current || current.combatants.length === 0) return
    const rolled = (await rollAllInitiatives()) ?? current
    await commitMutation(startCombat(rolled))
  }

  const nextTurn = async (): Promise<void> => {
    const current = combatRef.current
    if (!current) return
    setPending(null)
    await commitMutation(advanceTurn(current))
  }

  const finishCombat = async (): Promise<void> => {
    const current = combatRef.current
    if (!current) return
    await commitMutation(endCombat(current))
  }

  const startNewCombat = (): void => {
    if (!campaignId || !fileRel) return
    setCombatLocal(newCombat(campaignId, fileRel))
    setEvents([])
    setPending(null)
    setNotice('Připraven nový encounter; importuj nebo přidej combatanty.')
  }

  const resetCombat = async (): Promise<void> => {
    if (!combat || !window.confirm('Opravdu smazat tento combat včetně jeho logu?')) return
    await commitChain.current
    await window.api.deleteCombat(combat.id)
    setCombatLocal(null)
    setEvents([])
    setPending(null)
  }

  const applyHpDelta = async (c: Combatant, mode: 'damage' | 'heal'): Promise<void> => {
    const currentCombat = combatRef.current
    if (!currentCombat) return
    const targetCombatant = currentCombat.combatants.find((x) => x.id === c.id)
    if (!targetCombatant) return
    const amount = Math.max(0, Number(hpDraft[c.id] ?? 0))
    if (!amount) return
    const mutationKey = `${c.id}:${mode}`
    if (hpDeltaInFlight.current.has(mutationKey)) return
    hpDeltaInFlight.current.add(mutationKey)
    try {
      let state = currentCombat
      let event
      if (mode === 'damage') {
        const out = applyDamage(targetCombatant, amount)
        state = replaceCombatant(currentCombat, out.combatant)
        event = makeEvent(
          state,
          'damage',
          `${targetCombatant.name} dostává ${amount} damage (temp ${out.tempBefore}→${out.tempAfter}, HP ${out.hpBefore}→${out.hpAfter})`,
          { target: targetCombatant.name, dataJson: JSON.stringify({ amount, ...out, combatant: undefined }) }
        )
      } else {
        const out = applyHealing(targetCombatant, amount)
        state = replaceCombatant(currentCombat, out.combatant)
        event = makeEvent(
          state,
          'heal',
          `${targetCombatant.name} se léčí ${out.healed} HP (HP ${out.hpBefore}→${out.hpAfter})`,
          { target: targetCombatant.name, dataJson: JSON.stringify({ amount, ...out, combatant: undefined }) }
        )
      }
      setHpDraft((draft) => ({ ...draft, [c.id]: '' }))
      await commitMutation({ state, events: [event] })
    } finally {
      hpDeltaInFlight.current.delete(mutationKey)
    }
  }

  const toggleCondition = async (c: Combatant, condition: string): Promise<void> => {
    const has = c.conditions.includes(condition)
    await updateCombatant(
      c.id,
      (x) => ({ ...x, conditions: has ? x.conditions.filter((v) => v !== condition) : [...x.conditions, condition] }),
      (_b, a) => `${a.name}: stav ${condition} ${has ? 'odebrán' : 'přidán'}`,
      'condition'
    )
  }

  const addCustomCondition = async (c: Combatant): Promise<void> => {
    const v = (conditionDraft[c.id] ?? '').trim()
    if (!v) return
    await toggleCondition(c, v)
    setConditionDraft({ ...conditionDraft, [c.id]: '' })
  }

  const commitConcentration = async (c: Combatant): Promise<void> => {
    const raw = concentrationDraft[c.id]
    if (raw === undefined) return
    const concentration = raw.trim() || null
    setConcentrationDraft({ ...concentrationDraft, [c.id]: undefined })
    if (concentration === c.concentration) return
    await updateCombatant(
      c.id,
      (x) => ({ ...x, concentration }),
      (before, a) =>
        concentration
          ? `${a.name} koncentruje: ${concentration}`
          : `${a.name} končí koncentraci${before.concentration ? `: ${before.concentration}` : ''}`,
      'concentration'
    )
  }

  const attackKey = (a: FlatMonsterAction): string => `${a.sectionTitle}:${a.itemName}`

  const markReaction = (
    state: CombatState,
    actor: Combatant,
    action: FlatMonsterAction,
    evs: CombatMutation['events']
  ): CombatState => {
    if (!/^reactions?/i.test(action.sectionTitle) || actor.reactionUsed) return state
    const next = { ...actor, reactionUsed: true }
    evs.push(makeEvent(state, 'reaction', `${actor.name} použil reakci`, { actor: actor.name }))
    return replaceCombatant(state, next)
  }

  const rollAttack = async (actor: Combatant, action: FlatMonsterAction): Promise<void> => {
    const currentCombat = combatRef.current
    if (!currentCombat) return
    const currentActor = currentCombat.combatants.find((c) => c.id === actor.id)
    const targetId = targetByActor[actor.id] || sortCombatants(currentCombat.combatants).find((c) => c.id !== actor.id && !c.defeated)?.id || ''
    const target = currentCombat.combatants.find((c) => c.id === targetId)
    if (!currentActor || !target) {
      setError('Vyber cíl útoku.')
      return
    }
    const evs: CombatMutation['events'] = []
    let state = currentCombat
    let hit: boolean | null = null
    let attackTotal: number | undefined
    if (action.attack.toHit !== undefined) {
      const expr = `1d20${fmtSigned(action.attack.toHit)}`
      const r = roll(expr, `Kolo ${currentCombat.round} — ${currentActor.name} — ${action.attack.name} — zásah`)
      if (!r) return
      attackTotal = r.total
      hit = target.ac === undefined ? null : r.total >= target.ac
      evs.push(
        makeAttackEvent(state, currentActor.name, target.name, {
          attackName: action.attack.name,
          expression: r.expression,
          total: r.total,
          detail: r.detail,
          ac: target.ac,
          hit
        })
      )
    } else {
      evs.push(
        makeAttackEvent(state, currentActor.name, target.name, {
          attackName: action.attack.name,
          hit: true,
          noAttackRoll: true
        })
      )
      hit = true
    }
    state = markReaction(state, currentActor, action, evs)
    await commitMutation({ state, events: evs })
    setPending({ key: attackKey(action), action, targetId, hit, attackTotal })
  }


  const resolveUnknownHit = async (hit: boolean): Promise<void> => {
    const currentCombat = combatRef.current
    if (!currentCombat || !pending) return
    const actor = currentCombat.combatants.find((c) => c.id === currentCombat.activeId)
    const target = currentCombat.combatants.find((c) => c.id === pending.targetId)
    if (!actor || !target) return
    const state = touch(currentCombat)
    const ev = makeEvent(
      state,
      'attack',
      `${actor.name} — ${pending.action.attack.name} na ${target.name}: ručně potvrzeno — ${hit ? 'zásah' : 'minul'}`,
      {
        actor: actor.name,
        target: target.name,
        dataJson: JSON.stringify({ attackName: pending.action.attack.name, manualHit: hit, attackTotal: pending.attackTotal })
      }
    )
    await commitMutation({ state, events: [ev] })
    setPending(hit ? { ...pending, hit: true } : null)
  }

  const applyAttackDamage = async (crit: boolean, parts?: number[]): Promise<void> => {
    const currentCombat = combatRef.current
    if (!currentCombat || !pending) return
    const actor = currentCombat.combatants.find((c) => c.id === currentCombat.activeId)
    const target = currentCombat.combatants.find((c) => c.id === pending.targetId)
    if (!actor || !target) return
    const alreadyRolled = pending.rolledParts ?? []
    const partKey = (index: number): string => `${pending.key}|${pending.targetId}|${index}`
    const requestedIndexes = pending.action.attack.damage
      .map((_d, i) => i)
      .filter((i) => (!parts || parts.includes(i)) && !alreadyRolled.includes(i))
    const rolledIndexes = requestedIndexes.filter((i) => !attackDamageInFlight.current.has(partKey(i)))
    if (!rolledIndexes.length) return
    const useParts = rolledIndexes.map((i) => pending.action.attack.damage[i])
    for (const index of rolledIndexes) attackDamageInFlight.current.add(partKey(index))
    try {
      let total = 0
      const details: string[] = []
      for (const part of useParts) {
        const expr = crit ? critDiceExpr(part.expr) : part.expr
        const r = roll(expr, `Kolo ${currentCombat.round} — ${actor.name} — ${pending.action.attack.name} — ${crit ? 'KRIT ' : ''}${part.type}`)
        if (!r) continue
        total += r.total
        details.push(`${r.total} ${part.type} (${r.expression} ${r.detail})`)
      }
      if (!total) return
      const out = applyDamage(target, total)
      let state = replaceCombatant(currentCombat, out.combatant)
      const types = useParts.map((part) => part.type).join(' + ')
      const evs: CombatMutation['events'] = [
        makeAttackDamageEvent(
          state,
          actor.name,
          target.name,
          pending.action.attack.name,
          total,
          types,
          details,
          out,
          crit
        )
      ]
      state = touch(state)
      setPending((current) => {
        if (!current || current.key !== pending.key || current.targetId !== pending.targetId) return current
        const nextRolled = [...new Set([...(current.rolledParts ?? []), ...rolledIndexes])]
        return nextRolled.length >= pending.action.attack.damage.length
          ? null
          : { ...current, rolledParts: nextRolled }
      })
      await commitMutation({ state, events: evs })
    } finally {
      for (const index of rolledIndexes) attackDamageInFlight.current.delete(partKey(index))
    }
  }

  const copyLog = async (): Promise<void> => {
    if (!combat) return
    await navigator.clipboard.writeText(`\n${formatCombatLog(events, combat.name)}`)
    setNotice('Combat log zkopírován do schránky.')
  }

  const appendLog = async (): Promise<void> => {
    if (!combat || !fileRel) return
    const res = await window.api.appendFile(fileRel, `\n\n${formatCombatLog(events, combat.name)}\n`)
    setNotice(res.ok ? 'Combat log připsán do dokumentu.' : `Chyba exportu: ${res.error}`)
  }

  if (!campaignId || !fileRel) return <p className="muted">Otevři session dokument v kampani.</p>

  const ordered = combat ? sortCombatants(combat.combatants) : []
  const active = combat?.combatants.find((c) => c.id === combat?.activeId) ?? null
  const activeTargetId = active
    ? targetByActor[active.id] || ordered.find((c) => c.id !== active.id && !c.defeated)?.id || ''
    : ''
  const activeActions = active?.statblock ? flattenMonsterActions(active.statblock) : []
  const groupedActions = new Map<string, FlatMonsterAction[]>()
  for (const a of activeActions) {
    groupedActions.set(a.sectionTitle, [...(groupedActions.get(a.sectionTitle) ?? []), a])
  }

  return (
    <div className="combat-panel">
      <div className="combat-header">
        <input
          className="combat-name"
          value={combat?.name ?? ''}
          placeholder="Název encounteru"
          onChange={(e) => {
            if (!combat) {
              setCombatLocal({ ...newCombat(campaignId, fileRel), name: e.target.value })
              return
            }
            setCombatLocal({ ...combat, name: e.target.value })
          }}
          onBlur={() => combat && commitMutation({ state: touch(combat), events: [] })}
        />
        {combat && (
          <span className={`round-badge ${combat.status}`}>
            {combat.status === 'setup' ? 'příprava' : combat.status === 'active' ? `kolo ${combat.round}` : 'ukončen'}
          </span>
        )}
      </div>
      <div className="combat-controls">
        {!combat || combat.status === 'setup' ? (
          <button onClick={beginCombat} disabled={!combat?.combatants.length} title={!combat?.combatants.length ? 'Nejdřív přidej combatanty' : ''}>
            Začít boj
          </button>
        ) : combat.status === 'active' ? (
          <>
            <button onClick={nextTurn}>Další tah</button>
            <button className="ghost" onClick={finishCombat}>Ukončit</button>
          </>
        ) : (
          <button onClick={startNewCombat}>Nový boj</button>
        )}
        {combat && <button className="danger ghost" onClick={resetCombat}>Reset</button>}
      </div>
      {combat?.status === 'active' && active && (
        <div className="active-combatant">Na tahu: <strong>{active.name}</strong></div>
      )}
      {error && <p className="error">{error}</p>}
      {notice && <p className="muted small">{notice}</p>}

      <div className="combat-import">
        <button className="ghost import-toggle" onClick={() => setImportOpen(!importOpen)}>
          {importOpen ? '▾' : '▸'} Import z dokumentu
        </button>
        {importOpen && (
          <div className="import-body">
            {encounterGroups.length > 0 && <h4 className="panel-h">Encounter scény</h4>}
            {encounterGroups.map((g) => (
              <div key={g.sectionAnchor || 'none'} className="import-scene">
                <div className="import-scene-head">
                  <span>{g.title}</span>
                  <button className="small-btn" disabled={!!busy} onClick={() => importScene(g.sectionAnchor)}>
                    {busy === g.title ? '…' : 'Přidat scénu'}
                  </button>
                </div>
                <div className="monster-saved">
                  {g.entries.map((e) => (
                    <button
                      key={`${g.sectionAnchor}:${e.ref.name}`}
                      className={`chip ${!e.ref.slug && !e.ref.statblockAnchor ? 'noslug' : ''}`}
                      title={!e.ref.slug && !e.ref.statblockAnchor ? 'Nerozpoznané české jméno — chybí slug nebo statblock v dokumentu' : undefined}
                      disabled={!!busy}
                      onClick={() => importEntry(e.ref, e.count, g.sectionAnchor)}
                    >
                      + {e.ref.name} ×{e.count}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {statblockRefs.length > 0 && <h4 className="panel-h">Statblocky v dokumentu</h4>}
            <div className="monster-saved">
              {statblockRefs.map((m) => (
                <button key={`sb:${m.name}:${m.statblockAnchor}`} className="chip" disabled={!!busy} onClick={() => importEntry(m, 1, m.statblockAnchor)}>
                  + {m.name}
                </button>
              ))}
            </div>
            {!encounterGroups.length && !statblockRefs.length && <p className="muted small">V dokumentu nejsou detekované encounter tabulky ani AideDD statblocky.</p>}
          </div>
        )}
      </div>

      <h4 className="panel-h">Přidat ručně</h4>
      <div className="manual-add">
        <input placeholder="jméno" value={manual.name} onChange={(e) => setManual({ ...manual, name: e.target.value })} />
        <select value={manual.kind} onChange={(e) => setManual({ ...manual, kind: e.target.value as CombatantKind })}>
          <option value="pc">PC</option>
          <option value="npc">NPC</option>
          <option value="monster">monster</option>
        </select>
        <input type="number" title="max HP" value={manual.maxHp} onChange={(e) => setManual({ ...manual, maxHp: Number(e.target.value) || 1 })} />
        <input placeholder="AC" title="AC" value={manual.ac} onChange={(e) => setManual({ ...manual, ac: e.target.value })} />
        <input type="number" title="DEX/iniciativa mod" value={manual.dexMod} onChange={(e) => setManual({ ...manual, dexMod: Number(e.target.value) || 0 })} />
        <button onClick={addManual} disabled={!manual.name.trim()}>+</button>
      </div>

      <div className="initiative-head">
        <h4 className="panel-h">Iniciativa</h4>
        {combat?.status === 'setup' && <button className="small-btn" onClick={rollAllInitiatives} disabled={!combat.combatants.length}>Hodit všechny</button>}
      </div>
      {!combat || ordered.length === 0 ? (
        <p className="muted">Zatím žádní combatanti. Importuj monstra nebo přidej PC ručně.</p>
      ) : (
        <div className="combatants">
          {ordered.map((c) => (
            <div key={c.id} className={`combatant-row ${combat.activeId === c.id ? 'active' : ''} ${c.hp <= 0 ? 'zero-hp' : ''} ${c.defeated ? 'defeated' : ''}`}>
              <div className="combatant-main">
                <input
                  className="init-input"
                  type="number"
                  title="iniciativa"
                  value={c.initiative ?? ''}
                  placeholder="—"
                  onChange={(e) => {
                    const initiative = e.target.value === '' ? null : Number(e.target.value)
                    void updateCombatant(c.id, (x) => ({ ...x, initiative }))
                  }}
                />
                <button className="ghost small-btn" title={`hod iniciativy ${dexInitiativeExpr(c.dexMod)}`} onClick={() => rollOneInitiative(c)}>⚄</button>
                <button className="combatant-name" onClick={() => setExpanded(expanded === c.id ? null : c.id)}>
                  <strong>{c.name}</strong>
                  <span className="muted small">{c.kind}{c.ac !== undefined ? ` · AC ${c.ac}` : ''}</span>
                </button>
                <span className="hp-text">{c.hp}/{c.maxHp}{c.tempHp ? ` +${c.tempHp}` : ''}</span>
              </div>
              <div className="hpbar"><div className="hpbar-fill" style={{ width: `${Math.max(0, Math.min(100, (c.hp / Math.max(1, c.maxHp)) * 100))}%` }} /></div>
              <div className="combatant-flags">
                {c.tempHp > 0 && <span className="temp-badge">temp {c.tempHp}</span>}
                {c.concentration && <span className="concentration-badge">konc: {c.concentration}</span>}
                <button className={`reaction-toggle ${c.reactionUsed ? 'used' : ''}`} title="reakce použitá/nepoužitá" onClick={() => updateCombatant(c.id, (x) => ({ ...x, reactionUsed: !x.reactionUsed }), (_b, a) => `${a.name}: reakce ${a.reactionUsed ? 'použita' : 'obnovena'}`, 'reaction')}>
                  {c.reactionUsed ? 'reakce ✕' : 'reakce ✓'}
                </button>
                {c.conditions.map((cond) => <span key={cond} className="condition-chip">{cond}</span>)}
              </div>

              {expanded === c.id && (
                <div className="combatant-detail">
                  <div className="hp-controls">
                    <input type="number" min="0" placeholder="hodnota" value={hpDraft[c.id] ?? ''} onChange={(e) => setHpDraft({ ...hpDraft, [c.id]: e.target.value })} />
                    <button disabled={!Math.max(0, Number(hpDraft[c.id] ?? 0))} onClick={() => applyHpDelta(c, 'damage')}>damage</button>
                    <button disabled={!Math.max(0, Number(hpDraft[c.id] ?? 0))} onClick={() => applyHpDelta(c, 'heal')}>heal</button>
                    <label>temp <input className="tiny-num" type="number" min="0" value={c.tempHp} onChange={(e) => void updateCombatant(c.id, (x) => ({ ...x, tempHp: Math.max(0, Number(e.target.value) || 0) }))} /></label>
                  </div>
                  <div className="direct-edit">
                    <label>HP <input type="number" min="0" max={c.maxHp} value={c.hp} onChange={(e) => void updateCombatant(c.id, (x) => ({ ...x, hp: Math.max(0, Math.min(x.maxHp, Number(e.target.value) || 0)) }))} /></label>
                    <label>max <input type="number" min="1" value={c.maxHp} onChange={(e) => {
                      const maxHp = Math.max(1, Number(e.target.value) || 1)
                      void updateCombatant(c.id, (x) => ({ ...x, maxHp, hp: Math.min(x.hp, maxHp) }))
                    }} /></label>
                    <label>AC <input type="number" value={c.ac ?? ''} onChange={(e) => void updateCombatant(c.id, (x) => ({ ...x, ac: e.target.value === '' ? undefined : Number(e.target.value) }))} /></label>
                    <label>DEX <input type="number" value={c.dexMod} onChange={(e) => void updateCombatant(c.id, (x) => ({ ...x, dexMod: Number(e.target.value) || 0 }))} /></label>
                  </div>
                  <div className="condition-list">
                    {CONDITIONS.map((cond) => (
                      <button key={cond} className={`condition-chip ${c.conditions.includes(cond) ? 'active' : ''}`} onClick={() => toggleCondition(c, cond)}>{cond}</button>
                    ))}
                    {c.conditions.filter((x) => !CONDITIONS.includes(x)).map((cond) => (
                      <button key={cond} className="condition-chip active" onClick={() => toggleCondition(c, cond)}>{cond} ×</button>
                    ))}
                  </div>
                  <div className="condition-add">
                    <input placeholder="vlastní stav" value={conditionDraft[c.id] ?? ''} onChange={(e) => setConditionDraft({ ...conditionDraft, [c.id]: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && addCustomCondition(c)} />
                    <button onClick={() => addCustomCondition(c)}>+ stav</button>
                  </div>
                  <div className="concentration-row">
                    <input
                      placeholder="koncentrace (např. Bless)"
                      value={concentrationDraft[c.id] ?? c.concentration ?? ''}
                      onChange={(e) => setConcentrationDraft({ ...concentrationDraft, [c.id]: e.target.value })}
                      onBlur={() => void commitConcentration(c)}
                      onKeyDown={(e) => e.key === 'Enter' && void commitConcentration(c)}
                    />
                    <button className={c.defeated ? 'danger active' : 'danger ghost'} onClick={() => void updateCombatant(c.id, (x) => ({ ...x, defeated: !x.defeated }), (_b, a) => `${a.name} ${a.defeated ? 'je poražen' : 'už není poražen'}`, 'system')}>{c.defeated ? 'poražen' : 'porazit'}</button>
                    <button className="ghost" onClick={() => {
                      if (!combat || !window.confirm(`Odebrat ${c.name} z boje?`)) return
                      const state = touch({ ...combat, combatants: combat.combatants.filter((x) => x.id !== c.id), activeId: combat.activeId === c.id ? null : combat.activeId })
                      void commitMutation({ state, events: [makeEvent(state, 'system', `${c.name} odebrán z boje`, { actor: c.name })] })
                    }}>odebrat</button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {combat?.status === 'active' && active && activeActions.length > 0 && (
        <div className="combat-actions">
          <h4 className="panel-h">Akce — {active.name}</h4>
          <select className="target-select" value={activeTargetId} onChange={(e) => setTargetByActor({ ...targetByActor, [active.id]: e.target.value })}>
            <option value="">vyber cíl…</option>
            {ordered.filter((c) => c.id !== active.id && !c.defeated).map((c) => <option key={c.id} value={c.id}>{c.name}{c.ac !== undefined ? ` (AC ${c.ac})` : ''}</option>)}
          </select>
          {[...groupedActions.entries()].map(([section, actions]) => (
            <div key={section} className="combat-action-section">
              <h5>{section}</h5>
              {actions.map((a) => {
                const key = attackKey(a)
                const canDamage = pending?.key === key && pending.hit === true
                const unknownHit = pending?.key === key && pending.hit === null
                const rolledParts = pending?.key === key ? pending.rolledParts ?? [] : []
                const hasUnrolledDamage = a.attack.damage.some((_d, i) => !rolledParts.includes(i))
                return (
                  <div key={key} className="combat-action">
                    <div className="action-head"><strong>{a.attack.name || a.itemName}</strong>{a.attack.toHit !== undefined && <span className="muted small"> zásah {fmtSigned(a.attack.toHit)}</span>}</div>
                    <div className="muted small action-text">{a.text}</div>
                    {pending?.key === key && (
                      <div className={`hit-verdict ${pending.hit === false ? 'miss' : ''}`}>
                        {pending.attackTotal !== undefined && `hod ${pending.attackTotal} · `}
                        {pending.hit === null ? 'ověř zásah' : pending.hit ? 'zásah — damage dostupný' : 'minul'}
                      </div>
                    )}
                    <div className="attack-btns">
                      {a.attack.toHit !== undefined && <button className="macro-btn" onClick={() => rollAttack(active, a)}>zásah {fmtSigned(a.attack.toHit)}</button>}
                      {a.attack.toHit === undefined && <button className="macro-btn" onClick={() => rollAttack(active, a)}>použít</button>}
                      {unknownHit && (
                        <>
                          <button className="macro-btn" onClick={() => void resolveUnknownHit(true)}>zasáhl?</button>
                          <button className="macro-btn" onClick={() => void resolveUnknownHit(false)}>minul</button>
                        </>
                      )}
                      {a.attack.damage.map((d, i) => (
                        <span key={i}>
                          <button className="macro-btn" disabled={!canDamage || rolledParts.includes(i)} onClick={() => applyAttackDamage(false, [i])}>{d.expr} {d.type}</button>
                          <button className="macro-btn crit" disabled={!canDamage || rolledParts.includes(i)} onClick={() => applyAttackDamage(true, [i])}>krit</button>
                        </span>
                      ))}
                      {a.attack.damage.length > 1 && <button className="macro-btn" disabled={!canDamage || !hasUnrolledDamage} onClick={() => applyAttackDamage(false)}>vše</button>}
                    </div>
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      )}

      <div className="combat-log-head">
        <h4 className="panel-h">Combat log</h4>
        <div>
          <button className="small-btn ghost" onClick={copyLog} disabled={!events.length}>📋 Kopírovat</button>
          <button className="small-btn ghost" onClick={appendLog} disabled={!events.length}>⤵ Do dokumentu</button>
        </div>
      </div>
      <div className="combat-log">
        {events.slice().reverse().slice(0, 80).map((ev) => (
          <div key={ev.id ?? `${ev.round}:${ev.text}`} className={`combat-event kind-${ev.kind}`}>
            <span className="event-round">k{ev.round}</span>
            <span>{ev.text}</span>
            {ev.ts && <span className="event-time">{ev.ts.slice(11, 19)}</span>}
          </div>
        ))}
        {!events.length && <p className="muted small">Zatím žádné záznamy.</p>}
      </div>
    </div>
  )
}
