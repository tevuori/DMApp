import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  Combatant,
  CombatantKind,
  CombatEvent,
  CombatState,
  DocMeta,
  DocMonsterRef,
  PlayerCharacter
} from '../../../shared/types'
import {
  advanceTurn,
  applyDamage,
  applyHealing,
  combatantActions,
  critDiceExpr,
  endCombat,
  formatCombatLog,
  makeAttackDamageEvent,
  makeAttackEvent,
  makeEvent,
  mergeCombatHpSyncTokens,
  mergePartyCombatants,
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
import { drVisibilitySkipSummary, planDrCombatVisibility } from '../lib/drCombatSync'
import type { DiceAnimation } from './DiceRollOverlay'

interface Props {
  campaignId: string | null
  fileRel: string | null
  docMeta: DocMeta | null
  docContent: string
  onRoll: (expression: string, total: number, detail: string, label: string, animate?: boolean) => void
  onDiceRoll: (animation: Omit<DiceAnimation, 'id'>) => void
}

interface PendingHit {
  key: string
  action: FlatMonsterAction
  targetId: string
  hit: boolean | null
  attackTotal?: number
  rolledParts?: number[]
}

type BattleRollKind = 'initiative' | 'attack' | 'damage' | 'other'

interface BattleRollEntry {
  id: number
  kind: BattleRollKind
  expression: string
  total: number
  detail: string
  label: string
  time: string
}

const BATTLE_ROLL_LABEL: Record<BattleRollKind, string> = {
  initiative: 'iniciativa',
  attack: 'zásah',
  damage: 'damage',
  other: 'hod'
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

function parseCombatEventData(event: CombatEvent | undefined): Record<string, unknown> {
  if (!event?.dataJson) return {}
  try {
    const parsed: unknown = JSON.parse(event.dataJson)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function eventNumber(data: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = data[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return null
}

export function CombatPanel({ campaignId, fileRel, docMeta, docContent, onRoll, onDiceRoll }: Props): React.JSX.Element {
  const [combat, setCombat] = useState<CombatState | null>(null)
  const combatRef = useRef<CombatState | null>(null)
  const commitChain = useRef<Promise<void>>(Promise.resolve())
  const hpDeltaInFlight = useRef(new Set<string>())
  const attackDamageInFlight = useRef(new Set<string>())
  const startCombatInFlight = useRef(false)
  const battleRollId = useRef(0)
  const [events, setEvents] = useState<CombatEvent[]>([])
  const [partyPcs, setPartyPcs] = useState<PlayerCharacter[]>([])
  const [battleOpen, setBattleOpen] = useState(false)
  const [battleRolls, setBattleRolls] = useState<BattleRollEntry[]>([])
  const [expanded, setExpanded] = useState<string | null>(null)
  const [targetByActor, setTargetByActor] = useState<Record<string, string>>({})
  const [pending, setPending] = useState<PendingHit | null>(null)
  const [hpDraft, setHpDraft] = useState<Record<string, string>>({})
  const initDraftRef = useRef<Record<string, string | undefined>>({})
  const [initDraft, setInitDraftState] = useState<Record<string, string | undefined>>({})
  const [conditionDraft, setConditionDraft] = useState<Record<string, string>>({})
  const [concentrationDraft, setConcentrationDraft] = useState<Record<string, string | undefined>>({})
  const [manual, setManual] = useState({ name: '', kind: 'pc' as CombatantKind, maxHp: 10, ac: '', dexMod: 0 })
  const [importOpen, setImportOpen] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const setInitDraftValue = (id: string, value: string | undefined): void => {
    initDraftRef.current = { ...initDraftRef.current, [id]: value }
    setInitDraftState(initDraftRef.current)
  }

  const resetInitDrafts = (): void => {
    initDraftRef.current = {}
    setInitDraftState({})
  }

  const encounterGroups = useMemo(() => groupEncounterMonsters(docMeta), [docMeta])
  const statblockRefs = useMemo(
    () => (docMeta?.monsters ?? []).filter((m) => m.statblockAnchor),
    [docMeta]
  )

  useEffect(() => {
    let cancelled = false
    setCombatLocal(null)
    setEvents([])
    setPartyPcs([])
    setBattleRolls([])
    resetInitDrafts()
    setPending(null)
    setBattleOpen(false)
    setError('')
    setNotice('')
    if (!campaignId || !fileRel) return
    void (async () => {
      const [state, pcs] = await Promise.all([
        window.api.loadActiveCombat(campaignId, fileRel),
        window.api.listPcs(campaignId).catch((err) => {
          if (!cancelled) setError(`Družinu se nepodařilo načíst: ${String(err)}`)
          return []
        })
      ])
      if (cancelled) return
      setPartyPcs(pcs)
      if (state) {
        const shouldAutoMerge = pcs.length > 0
        const merged = shouldAutoMerge ? mergePartyCombatants(state, pcs) : { state, added: [] }
        setCombatLocal(merged.state)
        const loadedEvents = await window.api.getCombatEvents(state.id)
        if (cancelled) return
        setEvents(loadedEvents)
        if (shouldAutoMerge && merged.state !== state) {
          void commitMutation({
            state: merged.state,
            events: merged.added.length
              ? [
                  makeEvent(
                    merged.state,
                    'system',
                    `Družina automaticky doplněna do boje: ${merged.added.map((c) => c.name).join(', ')}`,
                    { dataJson: JSON.stringify({ added: merged.added.map((c) => c.name), automatic: true }) }
                  )
                ]
              : []
          })
        }
      } else if (pcs.length) {
        const fresh = mergePartyCombatants(newCombat(campaignId, fileRel), pcs).state
        setCombatLocal(fresh)
        setNotice(`Družina připravena k boji (${pcs.length} postav). Importuj nepřátele nebo přidej combatanty.`)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [campaignId, fileRel])

  useEffect(() => {
    if (!battleOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setBattleOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [battleOpen])

  const setCombatLocal = (state: CombatState | null): void => {
    combatRef.current = state
    setCombat(state)
  }

  const commitMutation = async (mutation: CombatMutation): Promise<void> => {
    setError('')
    setCombatLocal(mutation.state)
    const run = commitChain.current.then(async () => {
      const committed = await window.api.commitCombat({ state: mutation.state, events: mutation.events })
      const current = combatRef.current
      if (current?.id === mutation.state.id) {
        // The DB is the authority for HP truth reconciliation. When no newer
        // optimistic edit exists adopt the canonical row verbatim; otherwise
        // only inject its sync tokens into the newer local mutation chain.
        setCombatLocal(current === mutation.state ? committed : mergeCombatHpSyncTokens(current, committed))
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

  const roll = (expr: string, label: string, kind: BattleRollKind = 'other', animate = true): RollResult | null => {
    const r = rollDice(expr)
    if (!r) return null
    onRoll(r.expression, r.total, r.detail, label, false)
    if (animate && r.rolls.length) {
      onDiceRoll({
        kind: kind === 'initiative' || kind === 'damage' ? kind : 'roll',
        expression: r.expression,
        total: r.total,
        detail: r.detail,
        label,
        dice: r.rolls.map((value) => ({ sides: r.sides, value }))
      })
    }
    const entry: BattleRollEntry = {
      id: ++battleRollId.current,
      kind,
      expression: r.expression,
      total: r.total,
      detail: r.detail,
      label,
      time: new Date().toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    }
    setBattleRolls((rolls) => [entry, ...rolls].slice(0, 40))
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

  const initiativeInputValue = (c: Combatant): string =>
    initDraft[c.id] ?? (c.initiative === null ? '' : String(c.initiative))

  const commitInitiative = (c: Combatant): void => {
    const raw = initDraftRef.current[c.id]
    if (raw === undefined) return
    setInitDraftValue(c.id, undefined)
    const trimmed = raw.trim()
    const initiative = trimmed === '' ? null : Number(trimmed)
    if (initiative !== null && !Number.isFinite(initiative)) {
      setError(`Iniciativa pro ${c.name} není číslo.`)
      return
    }
    if (initiative === c.initiative) return
    void updateCombatant(c.id, (x) => ({ ...x, initiative }))
  }

  const syncPartyIntoCombat = async (): Promise<void> => {
    if (!campaignId || !fileRel) return
    setError('')
    const pcs = await window.api.listPcs(campaignId)
    setPartyPcs(pcs)
    const merged = mergePartyCombatants(ensureCombat(), pcs, undefined, true)
    if (!merged.added.length) {
      setNotice('Všechny postavy z Družiny už v boji jsou.')
      return
    }
    await commitMutation({
      state: merged.state,
      events: [
        makeEvent(
          merged.state,
          'system',
          `Družina načtena do boje: ${merged.added.map((c) => c.name).join(', ')}`,
          { dataJson: JSON.stringify({ added: merged.added.map((c) => c.name) }) }
        )
      ]
    })
    setNotice(`Do boje přidáno ${merged.added.length} postav z Družiny.`)
  }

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
    const r = roll(dexInitiativeExpr(current.dexMod), `${base.round ? `Kolo ${base.round} — ` : ''}${current.name} — iniciativa`, 'initiative')
    if (!r) return null
    const next = { ...current, initiative: r.total }
    return { initiative: r.total, state: replaceCombatant(base, next) }
  }

  const rollOneInitiative = async (c: Combatant): Promise<void> => {
    const res = await rollInitiative(c)
    if (res) await commitMutation({ state: res.state, events: [] })
  }

  const rollMissingInitiatives = async (
    include: (c: Combatant) => boolean = () => true,
    animate = true
  ): Promise<CombatState | null> => {
    const initial = combatRef.current
    if (!initial) return null
    let state = initial
    let rolledAny = false
    const evs: CombatMutation['events'] = []
    for (const original of initial.combatants) {
      const current = state.combatants.find((c) => c.id === original.id)
      if (!current || current.initiative !== null || !include(current)) continue
      const r = roll(dexInitiativeExpr(current.dexMod), `${current.name} — iniciativa`, 'initiative', animate)
      if (!r) continue
      const next = { ...current, initiative: r.total }
      state = replaceCombatant(state, next)
      rolledAny = true
      evs.push(
        makeEvent(state, 'system', `${current.name} hodil iniciativu ${r.total}`, {
          actor: current.name,
          dataJson: JSON.stringify({ expression: r.expression, total: r.total, detail: r.detail })
        })
      )
    }
    if (rolledAny) await commitMutation({ state, events: evs })
    return state
  }

  const rollAllInitiatives = async (): Promise<CombatState | null> => rollMissingInitiatives()

  const rollEnemyInitiatives = async (): Promise<CombatState | null> =>
    rollMissingInitiatives((c) => c.kind !== 'pc')

  const flushInitiativeDrafts = async (): Promise<boolean> => {
    const base = combatRef.current
    if (!base) return false
    const invalid: string[] = []
    const parsed: Array<{ id: string; initiative: number | null }> = []
    for (const c of base.combatants) {
      const raw = initDraftRef.current[c.id]
      if (raw === undefined) continue
      const trimmed = raw.trim()
      const initiative = trimmed === '' ? null : Number(trimmed)
      if (initiative !== null && !Number.isFinite(initiative)) {
        invalid.push(c.name)
        continue
      }
      parsed.push({ id: c.id, initiative })
    }
    if (invalid.length) {
      setError(`Iniciativa není číslo u: ${invalid.join(', ')}.`)
      return false
    }
    let state = base
    let changed = false
    for (const entry of parsed) {
      setInitDraftValue(entry.id, undefined)
      const current = state.combatants.find((x) => x.id === entry.id)
      if (!current || entry.initiative === current.initiative) continue
      state = replaceCombatant(state, { ...current, initiative: entry.initiative })
      changed = true
    }
    if (changed) await commitMutation({ state, events: [] })
    return true
  }

  const startCombatNow = async (): Promise<void> => {
    if (startCombatInFlight.current) return
    startCombatInFlight.current = true
    try {
      if (!(await flushInitiativeDrafts())) return
      const current = combatRef.current
      if (!current || current.combatants.length === 0) return
      const rolled = (await rollMissingInitiatives(() => true, false)) ?? current
      await commitMutation(startCombat(rolled))
      setNotice('')
    } finally {
      startCombatInFlight.current = false
    }
  }

  const beginCombat = async (): Promise<void> => {
    const current = combatRef.current
    if (!current || current.combatants.length === 0) return
    setBattleOpen(true)
    const missing = current.combatants.filter((c) => c.initiative === null)
    if (missing.length) return
    await startCombatNow()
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

  const revealEnemiesOnDr = async (): Promise<void> => {
    const current = combatRef.current
    if (!current || busy) return
    setBusy('dr-reveal')
    setError('')
    setNotice('')
    try {
      const activeRes = await window.api.drGetActiveMap()
      if (!activeRes.ok) {
        setError(`DR aktivní mapu nejde načíst: ${activeRes.error}`)
        return
      }
      if (!activeRes.data) {
        setNotice('⚠ V Dungeon Revealeru není aktivní žádná mapa.')
        return
      }
      const map = activeRes.data
      const candidates = current.combatants.filter((c) => c.kind !== 'pc')
      const plan = planDrCombatVisibility(candidates, map.tokens, { targetVisible: true })
      if (!plan.items.length) {
        const summary = drVisibilitySkipSummary(plan)
        setNotice(`Na aktivní mapě „${map.title}“ není žádný jednoznačný skrytý enemy token k odkrytí.${summary ? ` (${summary})` : ''}`)
        return
      }
      const lines = plan.items.slice(0, 10).map((item) => `• ${item.combatantName} → token „${item.tokenLabel}“`)
      const more = plan.items.length > 10 ? `\n…a další ${plan.items.length - 10}` : ''
      const summary = drVisibilitySkipSummary(plan)
      const skipText = summary ? `\n\nPřeskočeno: ${summary}.` : ''
      if (!window.confirm(`Odkrýt hráčům ${plan.items.length} tokenů na mapě „${map.title}“?\n\n${lines.join('\n')}${more}${skipText}`)) return
      const failures: string[] = []
      let changed = 0
      for (const item of plan.items) {
        const res = await window.api.drUpdateToken(map.id, item.tokenId, { isVisibleForPlayers: true })
        if (res.ok) changed++
        else failures.push(`${item.tokenLabel}: ${res.error}`)
      }
      if (failures.length) {
        setError(`DR odkrytí částečně selhalo (${changed}/${plan.items.length}): ${failures.join('; ')}`)
      } else {
        setNotice(`👁 Na mapě „${map.title}“ bylo odkryto ${changed} enemy tokenů.`)
      }
    } catch (err) {
      setError(`DR odkrytí nepřátel selhalo: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy('')
    }
  }

  const hideDefeatedOnDr = async (combatant: Combatant): Promise<void> => {
    if (busy) return
    const key = `dr-hide:${combatant.id}`
    setBusy(key)
    setError('')
    setNotice('')
    try {
      const activeRes = await window.api.drGetActiveMap()
      if (!activeRes.ok) {
        setError(`DR aktivní mapu nejde načíst: ${activeRes.error}`)
        return
      }
      if (!activeRes.data) {
        setNotice('⚠ V Dungeon Revealeru není aktivní žádná mapa.')
        return
      }
      const map = activeRes.data
      const plan = planDrCombatVisibility([combatant], map.tokens, { targetVisible: false, onlyDefeated: true })
      const item = plan.items[0]
      if (!item) {
        const skip = plan.skipped[0]
        setNotice(
          skip?.reason === 'ambiguous'
            ? `⚠ Token pro ${combatant.name} je na mapě nejednoznačný (${skip.detail}) — nic se neskrylo.`
            : skip?.reason === 'already-correct'
              ? `Token pro ${combatant.name} už je skrytý.`
              : `⚠ Token pro ${combatant.name} se na aktivní mapě „${map.title}“ nenašel.`
        )
        return
      }
      if (!window.confirm(`Skrýt hráčům poražený token „${item.tokenLabel}“ na mapě „${map.title}“?`)) return
      const res = await window.api.drUpdateToken(map.id, item.tokenId, { isVisibleForPlayers: false })
      if (res.ok) setNotice(`🫥 Token „${item.tokenLabel}“ byl skryt hráčům.`)
      else setError(`DR skrytí tokenu selhalo: ${res.error}`)
    } catch (err) {
      setError(`DR skrytí tokenu selhalo: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy('')
    }
  }

  const startNewCombat = (): void => {
    if (!campaignId || !fileRel) return
    const fresh = mergePartyCombatants(newCombat(campaignId, fileRel), partyPcs).state
    setCombatLocal(fresh)
    setEvents([])
    setBattleRolls([])
    resetInitDrafts()
    setPending(null)
    setNotice(
      partyPcs.length
        ? `Připraven nový encounter s ${partyPcs.length} postavami z Družiny; importuj nepřátele.`
        : 'Připraven nový encounter; importuj nebo přidej combatanty.'
    )
  }

  const resetCombat = async (): Promise<void> => {
    if (!combat || !window.confirm('Opravdu smazat tento combat včetně jeho logu?')) return
    await commitChain.current
    await window.api.deleteCombat(combat.id)
    setCombatLocal(null)
    setEvents([])
    setBattleRolls([])
    setPending(null)
    setBattleOpen(false)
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

  const attackKey = (a: FlatMonsterAction): string => a.key ?? `${a.sectionTitle}:${a.itemName}`

  const preferredTargetFor = (actor: Combatant, combatants: Combatant[]): Combatant | undefined => {
    const candidates = sortCombatants(combatants).filter((c) => c.id !== actor.id && !c.defeated)
    return candidates.find((c) => (actor.kind === 'pc' ? c.kind !== 'pc' : c.kind === 'pc')) ?? candidates[0]
  }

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
    const targetId = targetByActor[actor.id] || (currentActor ? preferredTargetFor(currentActor, currentCombat.combatants)?.id : '') || ''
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
      const r = roll(expr, `Kolo ${currentCombat.round} — ${currentActor.name} → ${target.name} — ${action.attack.name} — zásah`, 'attack')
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
        const r = roll(expr, `Kolo ${currentCombat.round} — ${actor.name} → ${target.name} — ${pending.action.attack.name} — ${crit ? 'KRIT ' : ''}${part.type} damage`, 'damage')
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
    ? targetByActor[active.id] || preferredTargetFor(active, combat?.combatants ?? [])?.id || ''
    : ''
  const activeActions = combatantActions(active)
  const groupedActions = new Map<string, FlatMonsterAction[]>()
  for (const a of activeActions) {
    groupedActions.set(a.sectionTitle, [...(groupedActions.get(a.sectionTitle) ?? []), a])
  }

  const pcCombatants = ordered.filter((c) => c.kind === 'pc')
  const enemyCombatants = ordered.filter((c) => c.kind !== 'pc')
  const missingInitiatives = combat?.status === 'setup' ? ordered.filter((c) => c.initiative === null) : []
  const latestAttackEvent = [...events].reverse().find((ev) => ev.kind === 'attack')
  const latestDamageEvent = [...events].reverse().find((ev) => ev.kind === 'damage')
  const latestAttackData = parseCombatEventData(latestAttackEvent)
  const latestDamageData = parseCombatEventData(latestDamageEvent)
  const latestAttackTotal = eventNumber(latestAttackData, ['total'])
  const latestDamageTotal = eventNumber(latestDamageData, ['total', 'amount'])

  const renderInitiativeControls = (c: Combatant, large = false): React.JSX.Element => (
    <>
      <input
        className={`init-input ${large ? 'large' : ''}`}
        type="number"
        title={`iniciativa — Enter nebo opuštění pole uloží`}
        aria-label={`Iniciativa: ${c.name}`}
        value={initiativeInputValue(c)}
        placeholder="—"
        onChange={(e) => setInitDraftValue(c.id, e.target.value)}
        onBlur={() => commitInitiative(c)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            e.stopPropagation()
            commitInitiative(c)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            setInitDraftValue(c.id, undefined)
          }
        }}
      />
      <button
        type="button"
        className="ghost small-btn"
        title={`hod iniciativy ${dexInitiativeExpr(c.dexMod)}`}
        aria-label={`Hodit iniciativu: ${c.name}`}
        onClick={() => void rollOneInitiative(c)}
      >
        d20
      </button>
    </>
  )

  const renderHpBar = (c: Combatant): React.JSX.Element => (
    <div className="hpbar" aria-hidden="true">
      <div
        className="hpbar-fill"
        style={{ width: `${Math.max(0, Math.min(100, (c.hp / Math.max(1, c.maxHp)) * 100))}%` }}
      />
    </div>
  )

  const renderFlags = (c: Combatant, showEmpty = false, compact = false): React.JSX.Element => {
    const hasEffects = c.tempHp > 0 || !!c.concentration || c.conditions.length > 0
    return (
      <div className="combatant-flags">
        {c.tempHp > 0 && <span className="temp-badge">temp {c.tempHp}</span>}
        {c.concentration && <span className="concentration-badge">konc: {c.concentration}</span>}
        <button
          type="button"
          className={`reaction-toggle ${c.reactionUsed ? 'used' : ''}`}
          title="reakce použitá/nepoužitá"
          onClick={() =>
            void updateCombatant(
              c.id,
              (x) => ({ ...x, reactionUsed: !x.reactionUsed }),
              (_b, a) => `${a.name}: reakce ${a.reactionUsed ? 'použita' : 'obnovena'}`,
              'reaction'
            )
          }
        >
          {compact ? (c.reactionUsed ? 'R×' : 'R✓') : c.reactionUsed ? 'reakce ✕' : 'reakce ✓'}
        </button>
        {c.conditions.map((cond) => (
          <span key={cond} className="condition-chip">{cond}</span>
        ))}
        {showEmpty && !hasEffects && <span className="effect-empty">bez aktivních efektů</span>}
      </div>
    )
  }

  const renderCombatantDetail = (c: Combatant): React.JSX.Element => (
    <div className="combatant-detail">
      <div className="hp-controls">
        <input
          type="number"
          min="0"
          placeholder="hodnota"
          value={hpDraft[c.id] ?? ''}
          onChange={(e) => setHpDraft({ ...hpDraft, [c.id]: e.target.value })}
        />
        <button type="button" disabled={!Math.max(0, Number(hpDraft[c.id] ?? 0))} onClick={() => void applyHpDelta(c, 'damage')}>damage</button>
        <button type="button" disabled={!Math.max(0, Number(hpDraft[c.id] ?? 0))} onClick={() => void applyHpDelta(c, 'heal')}>heal</button>
        <label>
          temp{' '}
          <input
            className="tiny-num"
            type="number"
            min="0"
            value={c.tempHp}
            onChange={(e) => void updateCombatant(c.id, (x) => ({ ...x, tempHp: Math.max(0, Number(e.target.value) || 0) }))}
          />
        </label>
      </div>
      <div className="direct-edit">
        <label>
          HP{' '}
          <input
            type="number"
            min="0"
            max={c.maxHp}
            value={c.hp}
            onChange={(e) => void updateCombatant(c.id, (x) => ({ ...x, hp: Math.max(0, Math.min(x.maxHp, Number(e.target.value) || 0)) }))}
          />
        </label>
        <label>
          max{' '}
          <input
            type="number"
            min="1"
            value={c.maxHp}
            onChange={(e) => {
              const maxHp = Math.max(1, Number(e.target.value) || 1)
              void updateCombatant(c.id, (x) => ({ ...x, maxHp, hp: Math.min(x.hp, maxHp) }))
            }}
          />
        </label>
        <label>
          AC{' '}
          <input
            type="number"
            value={c.ac ?? ''}
            onChange={(e) => void updateCombatant(c.id, (x) => ({ ...x, ac: e.target.value === '' ? undefined : Number(e.target.value) }))}
          />
        </label>
        <label>
          DEX{' '}
          <input
            type="number"
            value={c.dexMod}
            onChange={(e) => void updateCombatant(c.id, (x) => ({ ...x, dexMod: Number(e.target.value) || 0 }))}
          />
        </label>
      </div>
      <div className="condition-list">
        {CONDITIONS.map((cond) => (
          <button type="button" key={cond} className={`condition-chip ${c.conditions.includes(cond) ? 'active' : ''}`} onClick={() => void toggleCondition(c, cond)}>
            {cond}
          </button>
        ))}
        {c.conditions.filter((x) => !CONDITIONS.includes(x)).map((cond) => (
          <button type="button" key={cond} className="condition-chip active" onClick={() => void toggleCondition(c, cond)}>
            {cond} ×
          </button>
        ))}
      </div>
      <div className="condition-add">
        <input
          placeholder="vlastní stav"
          value={conditionDraft[c.id] ?? ''}
          onChange={(e) => setConditionDraft({ ...conditionDraft, [c.id]: e.target.value })}
          onKeyDown={(e) => e.key === 'Enter' && void addCustomCondition(c)}
        />
        <button type="button" onClick={() => void addCustomCondition(c)}>+ stav</button>
      </div>
      <div className="concentration-row">
        <input
          placeholder="koncentrace (např. Bless)"
          value={concentrationDraft[c.id] ?? c.concentration ?? ''}
          onChange={(e) => setConcentrationDraft({ ...concentrationDraft, [c.id]: e.target.value })}
          onBlur={() => void commitConcentration(c)}
          onKeyDown={(e) => e.key === 'Enter' && void commitConcentration(c)}
        />
        <button
          type="button"
          className={c.defeated ? 'danger active' : 'danger ghost'}
          onClick={() =>
            void updateCombatant(
              c.id,
              (x) => ({ ...x, defeated: !x.defeated }),
              (_b, a) => `${a.name} ${a.defeated ? 'je poražen' : 'už není poražen'}`,
              'system'
            )
          }
        >
          {c.defeated ? 'poražen' : 'porazit'}
        </button>
        {c.defeated && c.kind !== 'pc' && (
          <button
            type="button"
            className="ghost"
            title="Skrýt odpovídající token na aktivní DR mapě (s potvrzením)"
            disabled={!!busy}
            onClick={() => void hideDefeatedOnDr(c)}
          >
            {busy === `dr-hide:${c.id}` ? 'DR…' : 'DR skrýt'}
          </button>
        )}
        <button
          type="button"
          className="ghost"
          onClick={() => {
            if (!combat || !window.confirm(`Odebrat ${c.name} z boje?`)) return
            const state = touch({
              ...combat,
              combatants: combat.combatants.filter((x) => x.id !== c.id),
              activeId: combat.activeId === c.id ? null : combat.activeId
            })
            void commitMutation({ state, events: [makeEvent(state, 'system', `${c.name} odebrán z boje`, { actor: c.name })] })
          }}
        >
          odebrat
        </button>
      </div>
    </div>
  )

  const renderBattleCard = (c: Combatant): React.JSX.Element => {
    const meta = [c.note || c.kind, c.ac !== undefined ? `AC ${c.ac}` : ''].filter(Boolean).join(' · ')
    return (
      <article
        key={c.id}
        className={`battle-card ${combat?.activeId === c.id ? 'active' : ''} ${c.hp <= 0 ? 'zero-hp' : ''} ${c.defeated ? 'defeated' : ''}`}
      >
        <div className="battle-card-main">
          <div className="battle-init-box">
            <span>init</span>
            <div className="battle-init-controls">{renderInitiativeControls(c, true)}</div>
          </div>
          <div className="battle-title-copy">
            <strong>{c.name}</strong>
            <span>{meta}</span>
          </div>
          <div className="battle-hp-text">{c.hp}/{c.maxHp}{c.tempHp ? ` +${c.tempHp}` : ''}</div>
        </div>
        {renderHpBar(c)}
        {renderFlags(c, false, true)}
        <details className="battle-details">
          <summary>Úpravy</summary>
          {renderCombatantDetail(c)}
        </details>
      </article>
    )
  }

  const renderCompactCombatant = (c: Combatant): React.JSX.Element => (
    <div key={c.id} className={`combatant-row ${combat?.activeId === c.id ? 'active' : ''} ${c.hp <= 0 ? 'zero-hp' : ''} ${c.defeated ? 'defeated' : ''}`}>
      <div className="combatant-main">
        {renderInitiativeControls(c)}
        <button type="button" className="combatant-name" onClick={() => setExpanded(expanded === c.id ? null : c.id)}>
          <strong>{c.name}</strong>
          <span className="muted small">{c.kind}{c.ac !== undefined ? ` · AC ${c.ac}` : ''}</span>
        </button>
        <span className="hp-text">{c.hp}/{c.maxHp}{c.tempHp ? ` +${c.tempHp}` : ''}</span>
      </div>
      {renderHpBar(c)}
      {renderFlags(c)}
      {expanded === c.id && renderCombatantDetail(c)}
    </div>
  )

  const renderImportContent = (): React.JSX.Element => (
    <>
      {encounterGroups.length > 0 && <h4 className="panel-h">Encounter scény</h4>}
      {encounterGroups.map((g) => (
        <div key={g.sectionAnchor || 'none'} className="import-scene">
          <div className="import-scene-head">
            <span>{g.title}</span>
            <button type="button" className="small-btn" disabled={!!busy} onClick={() => void importScene(g.sectionAnchor)}>
              {busy === g.title ? '…' : 'Přidat scénu'}
            </button>
          </div>
          <div className="monster-saved">
            {g.entries.map((e) => (
              <button
                type="button"
                key={`${g.sectionAnchor}:${e.ref.name}`}
                className={`chip ${!e.ref.slug && !e.ref.statblockAnchor ? 'noslug' : ''}`}
                title={!e.ref.slug && !e.ref.statblockAnchor ? 'Nerozpoznané české jméno — chybí slug nebo statblock v dokumentu' : undefined}
                disabled={!!busy}
                onClick={() => void importEntry(e.ref, e.count, g.sectionAnchor)}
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
          <button type="button" key={`sb:${m.name}:${m.statblockAnchor}`} className="chip" disabled={!!busy} onClick={() => void importEntry(m, 1, m.statblockAnchor)}>
            + {m.name}
          </button>
        ))}
      </div>
      {!encounterGroups.length && !statblockRefs.length && <p className="muted small">V dokumentu nejsou detekované encounter tabulky ani AideDD statblocky.</p>}
    </>
  )

  const renderManualAdd = (): React.JSX.Element => (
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
      <button type="button" onClick={() => void addManual()} disabled={!manual.name.trim()}>+</button>
    </div>
  )

  const renderActiveActions = (showEmpty = false): React.JSX.Element | null => {
    if (combat?.status !== 'active' || !active) return null
    if (!activeActions.length) {
      if (!showEmpty) return null
      const manualTarget = combat.combatants.find((c) => c.id === activeTargetId)
      const manualReady = !!manualTarget && Math.max(0, Number(hpDraft[manualTarget.id] ?? 0)) > 0
      return (
        <div className="battle-manual-turn">
          <span className="battle-section-kicker">ruční výsledek</span>
          <strong>{active.name} nemá automatické akce</strong>
          <span className="muted small">vyber cíl a zapiš výsledek hodů — u PC hází hráč svoje kostky</span>
          <select className="target-select" value={activeTargetId} onChange={(e) => setTargetByActor({ ...targetByActor, [active.id]: e.target.value })}>
            <option value="">vyber cíl…</option>
            {ordered.filter((c) => c.id !== active.id && !c.defeated).map((c) => (
              <option key={c.id} value={c.id}>{c.name}{c.ac !== undefined ? ` (AC ${c.ac})` : ''}</option>
            ))}
          </select>
          {manualTarget && (
            <div className="battle-manual-hp">
              <span className="muted small">{manualTarget.name}: {manualTarget.hp}/{manualTarget.maxHp} HP</span>
              <div className="battle-manual-hp-controls">
                <input
                  type="number"
                  min="0"
                  placeholder="hodnota"
                  aria-label={`Ruční damage nebo heal pro ${manualTarget.name}`}
                  value={hpDraft[manualTarget.id] ?? ''}
                  onChange={(e) => setHpDraft({ ...hpDraft, [manualTarget.id]: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && manualReady) void applyHpDelta(manualTarget, 'damage')
                  }}
                />
                <button type="button" className="danger ghost" disabled={!manualReady} onClick={() => void applyHpDelta(manualTarget, 'damage')}>damage</button>
                <button type="button" disabled={!manualReady} onClick={() => void applyHpDelta(manualTarget, 'heal')}>heal</button>
              </div>
            </div>
          )}
        </div>
      )
    }
    return (
      <div className="combat-actions">
        <h4 className="panel-h">Akce — {active.name}</h4>
        <select className="target-select" value={activeTargetId} onChange={(e) => setTargetByActor({ ...targetByActor, [active.id]: e.target.value })}>
          <option value="">vyber cíl…</option>
          {ordered.filter((c) => c.id !== active.id && !c.defeated).map((c) => (
            <option key={c.id} value={c.id}>{c.name}{c.ac !== undefined ? ` (AC ${c.ac})` : ''}</option>
          ))}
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
                  <div className="action-head">
                    <strong>{a.attack.name || a.itemName}</strong>
                    {a.attack.toHit !== undefined && <span className="muted small"> zásah {fmtSigned(a.attack.toHit)}</span>}
                  </div>
                  <div className="muted small action-text">{a.text}</div>
                  {pending?.key === key && (
                    <div className={`hit-verdict ${pending.hit === false ? 'miss' : ''}`}>
                      {pending.attackTotal !== undefined && `hod ${pending.attackTotal} · `}
                      {pending.hit === null ? 'ověř zásah' : pending.hit ? 'zásah — damage dostupný' : 'minul'}
                    </div>
                  )}
                  <div className="attack-btns">
                    {a.attack.toHit !== undefined && <button type="button" className="macro-btn" onClick={() => void rollAttack(active, a)}>zásah {fmtSigned(a.attack.toHit)}</button>}
                    {a.attack.toHit === undefined && <button type="button" className="macro-btn" onClick={() => void rollAttack(active, a)}>použít</button>}
                    {unknownHit && (
                      <>
                        <button type="button" className="macro-btn" onClick={() => void resolveUnknownHit(true)}>zasáhl?</button>
                        <button type="button" className="macro-btn" onClick={() => void resolveUnknownHit(false)}>minul</button>
                      </>
                    )}
                    {a.attack.damage.map((d, i) => (
                      <span key={i}>
                        <button type="button" className="macro-btn" disabled={!canDamage || rolledParts.includes(i)} onClick={() => void applyAttackDamage(false, [i])}>{d.expr} {d.type}</button>
                        <button type="button" className="macro-btn crit" disabled={!canDamage || rolledParts.includes(i)} onClick={() => void applyAttackDamage(true, [i])}>krit</button>
                      </span>
                    ))}
                    {a.attack.damage.length > 1 && <button type="button" className="macro-btn" disabled={!canDamage || !hasUnrolledDamage} onClick={() => void applyAttackDamage(false)}>vše</button>}
                  </div>
                </div>
              )
            })}
          </div>
        ))}
      </div>
    )
  }

  const renderCombatLogEntries = (limit: number): React.JSX.Element => (
    <div className="combat-log">
      {events.slice().reverse().slice(0, limit).map((ev) => (
        <div key={ev.id ?? `${ev.round}:${ev.text}`} className={`combat-event kind-${ev.kind}`}>
          <span className="event-round">k{ev.round}</span>
          <span>{ev.text}</span>
          {ev.ts && <span className="event-time">{ev.ts.slice(11, 19)}</span>}
        </div>
      ))}
      {!events.length && <p className="muted small">Zatím žádné záznamy.</p>}
    </div>
  )

  const renderRolls = (): React.JSX.Element => (
    <div className="battle-roll-list">
      {battleRolls.slice(0, 5).map((r) => (
        <div key={r.id} className={`battle-roll-entry kind-${r.kind}`}>
          <span className="battle-roll-kind">{BATTLE_ROLL_LABEL[r.kind]}</span>
          <strong>{r.total}</strong>
          <div className="battle-roll-copy">
            <span>{r.label}</span>
            <small>{r.expression} → {r.detail} · {r.time}</small>
          </div>
        </div>
      ))}
      {!battleRolls.length && <p className="muted small">Hody z boje se objeví tady — iniciativa, zásah i damage.</p>}
    </div>
  )

  const battleOverlay = battleOpen && combat ? (
    <div className="battle-overlay" role="dialog" aria-modal="true" aria-label="Fullscreen battle mode">
      <div className={`battle-shell mode-${combat.status}`}>
        <header className="battle-topbar">
          <div className="battle-title-block">
            <span className="battle-kicker">Battle mode</span>
            <input
              className="battle-name-input"
              value={combat.name}
              placeholder="Název encounteru"
              onChange={(e) => setCombatLocal({ ...combat, name: e.target.value })}
              onBlur={() => void commitMutation({ state: touch(combat), events: [] })}
            />
          </div>
          <div className="battle-status-block">
            <span className={`round-badge ${combat.status}`}>
              {combat.status === 'setup' ? 'příprava' : combat.status === 'active' ? `kolo ${combat.round}` : 'ukončen'}
            </span>
            {combat.status === 'active' && active && (
              <span className="battle-turn-pill">Na tahu: <strong>{active.name}</strong></span>
            )}
          </div>
          <div className="battle-controls">
            {combat.status === 'setup' && (
              <>
                <button type="button" className="battle-primary" onClick={() => void startCombatNow()} disabled={!ordered.length}>
                  Spustit kolo 1
                </button>
                <button type="button" className="ghost" onClick={() => void rollEnemyInitiatives()} disabled={!enemyCombatants.some((c) => c.initiative === null)}>
                  Hodit nepřátele
                </button>
                <button
                  type="button"
                  className="ghost"
                  title="Na aktivní DR mapě odkrýt jednoznačně namatchované skryté enemy tokeny (s potvrzením)"
                  onClick={() => void revealEnemiesOnDr()}
                  disabled={!!busy || !enemyCombatants.some((c) => !c.defeated)}
                >
                  {busy === 'dr-reveal' ? 'DR…' : 'DR odkrýt'}
                </button>
              </>
            )}
            {combat.status === 'active' && (
              <>
                <button type="button" className="battle-primary" onClick={() => void nextTurn()}>Další tah</button>
                <button
                  type="button"
                  className="ghost"
                  title="Na aktivní DR mapě odkrýt jednoznačně namatchované skryté enemy tokeny (s potvrzením)"
                  onClick={() => void revealEnemiesOnDr()}
                  disabled={!!busy || !enemyCombatants.some((c) => !c.defeated)}
                >
                  {busy === 'dr-reveal' ? 'DR…' : 'DR odkrýt'}
                </button>
                <button type="button" className="ghost" onClick={() => void finishCombat()}>Ukončit</button>
              </>
            )}
            {combat.status === 'finished' && <button type="button" onClick={() => startNewCombat()}>Nový boj</button>}
            <button
              type="button"
              className="ghost"
              title="Projektovat pořadí iniciativy na hráčskou obrazovku (bez HP a poznámek)"
              onClick={() =>
                void window.api.playerShow({
                  kind: 'initiative',
                  title: combat.name || 'Iniciativa',
                  round: combat.round,
                  entries: ordered.map((c) => ({
                    name: c.name,
                    active: c.id === combat.activeId,
                    defeated: c.defeated
                  }))
                })
              }
            >
              📺
            </button>
            <button type="button" className="ghost battle-minimize" onClick={() => setBattleOpen(false)} title="Minimalizovat battle mode (Esc)">
              Minimalizovat
            </button>
          </div>
        </header>

        {combat.status === 'setup' && missingInitiatives.length > 0 && (
          <div className="battle-initiative-banner">
            <strong>Iniciativa:</strong> doplň hráče vlevo, nepřátele hoď tlačítkem. Zbytek se dohodí při startu.
            <span>{missingInitiatives.map((c) => c.name).join(', ')}</span>
          </div>
        )}
        {(error || notice) && (
          <div className="battle-messages">
            {error && <p className="error">{error}</p>}
            {notice && <p className="muted small">{notice}</p>}
          </div>
        )}

        <div className="battle-grid">
          <section className="battle-column battle-players" aria-label="Družina v boji">
            <div className="battle-column-head">
              <div>
                <span className="battle-section-kicker">hráči</span>
                <h3>Družina</h3>
              </div>
              <button type="button" className="small-btn ghost" onClick={() => void syncPartyIntoCombat()}>
                Načíst z Družiny
              </button>
            </div>
            <div className="battle-card-list">
              {pcCombatants.map(renderBattleCard)}
              {!pcCombatants.length && (
                <div className="battle-empty">
                  <p>V boji zatím nejsou žádné postavy z Družiny.</p>
                  <button type="button" onClick={() => void syncPartyIntoCombat()}>Načíst družinu</button>
                </div>
              )}
            </div>
          </section>

          <section className="battle-column battle-actions-col" aria-label="Tah, akce a hody">
            <div className="battle-column-head">
              <div>
                <span className="battle-section-kicker">tah</span>
                <h3>{combat.status === 'setup' ? 'Příprava boje' : 'Tah a hody'}</h3>
              </div>
            </div>

            <div className={`battle-turn-stage ${combat.status}`}>
              {combat.status === 'active' && active ? (
                <div className="battle-active-panel">
                  <span className="battle-section-kicker">na tahu</span>
                  <strong>{active.name}</strong>
                  <span className="muted small">vyber cíl, hoď zásah a poté damage</span>
                </div>
              ) : combat.status === 'finished' ? (
                <div className="battle-active-panel setup">
                  <span className="battle-section-kicker">ukončen</span>
                  <strong>Boj je ukončen</strong>
                  <span className="muted small">výsledky a log zůstávají k dispozici</span>
                </div>
              ) : (
                <div className="battle-active-panel setup">
                  <span className="battle-section-kicker">příprava</span>
                  <strong>{enemyCombatants.length ? '1. iniciativa → 2. kolo 1' : '1. import nepřátel → 2. iniciativa → 3. kolo 1'}</strong>
                  <span className="muted small">hráčské hodnoty piš do karet vlevo, nepřátele můžeš hodit najednou</span>
                </div>
              )}
              {renderActiveActions(true)}

              {combat.status !== 'setup' && (
                <div className="battle-outcomes">
                  <div className="battle-outcome-card attack">
                    <span>poslední zásah</span>
                    <strong>{latestAttackTotal ?? '—'}</strong>
                    <p>{latestAttackEvent?.text ?? 'Zatím žádný hod na zásah.'}</p>
                  </div>
                  <div className="battle-outcome-card damage">
                    <span>poslední damage</span>
                    <strong>{latestDamageTotal ?? '—'}</strong>
                    <p>{latestDamageEvent?.text ?? 'Zatím žádné damage.'}</p>
                  </div>
                </div>
              )}
            </div>

            <div className="battle-order-panel">
              <div className="battle-order-head">
                <div>
                  <span className="battle-section-kicker">pořadí</span>
                  <strong>Iniciativa</strong>
                </div>
                {combat.status === 'setup' && (
                  <button type="button" className="small-btn ghost" onClick={() => void rollAllInitiatives()} disabled={!ordered.some((c) => c.initiative === null)}>
                    Hodit všechny
                  </button>
                )}
              </div>
              <div className="battle-initiative-list">
                {ordered.map((c, index) => (
                  <div key={c.id} className={`battle-order-row ${combat.activeId === c.id ? 'active' : ''} ${c.defeated ? 'defeated' : ''}`}>
                    <span className="battle-order-pos">{index + 1}</span>
                    <span className="battle-order-init">{c.initiative ?? '—'}</span>
                    <span className="battle-order-name">{c.name}</span>
                    <span className="battle-order-hp">{c.hp}/{c.maxHp}</span>
                  </div>
                ))}
                {!ordered.length && <p className="muted small">Importuj nepřátele a načti družinu.</p>}
              </div>
            </div>

            <details className="battle-import" open={combat.status === 'setup' && enemyCombatants.length === 0}>
              <summary>Import a ruční přidání</summary>
              <div className="import-body">{renderImportContent()}</div>
              <h4 className="panel-h">Přidat ručně</h4>
              {renderManualAdd()}
            </details>

            {battleRolls.length > 0 && (
              <>
                <div className="battle-roll-header">
                  <span className="battle-section-kicker">hody</span>
                  <strong>Poslední hody</strong>
                </div>
                {renderRolls()}
              </>
            )}

            <details className="battle-log-drawer">
              <summary>Combat log</summary>
              <div className="combat-log-head battle-log-head">
                <span className="muted small">Trvalý záznam boje</span>
                <div>
                  <button type="button" className="small-btn ghost" onClick={() => void copyLog()} disabled={!events.length}>📋</button>
                  <button type="button" className="small-btn ghost" onClick={() => void appendLog()} disabled={!events.length}>⤵</button>
                </div>
              </div>
              {renderCombatLogEntries(35)}
            </details>
          </section>

          <section className="battle-column battle-enemies" aria-label="Nepřátelé a NPC v boji">
            <div className="battle-column-head">
              <div>
                <span className="battle-section-kicker">oponenti</span>
                <h3>Nepřátelé / NPC</h3>
              </div>
              <span className="muted small">{enemyCombatants.length}×</span>
            </div>
            <div className="battle-card-list enemies-list">
              {enemyCombatants.map(renderBattleCard)}
              {!enemyCombatants.length && <p className="muted small">Zatím žádní nepřátelé — import je ve prostředním sloupci.</p>}
            </div>
          </section>
        </div>
      </div>
    </div>
  ) : null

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
          onBlur={() => combat && void commitMutation({ state: touch(combat), events: [] })}
        />
        {combat && (
          <span className={`round-badge ${combat.status}`}>
            {combat.status === 'setup' ? 'příprava' : combat.status === 'active' ? `kolo ${combat.round}` : 'ukončen'}
          </span>
        )}
      </div>
      <div className="combat-controls">
        {!combat || combat.status === 'setup' ? (
          <button type="button" onClick={() => void beginCombat()} disabled={!combat?.combatants.length} title={!combat?.combatants.length ? 'Nejdřív přidej combatanty' : 'Otevře fullscreen battle mode'}>
            Začít boj
          </button>
        ) : combat.status === 'active' ? (
          <>
            <button type="button" onClick={() => void nextTurn()}>Další tah</button>
            <button type="button" className="ghost" onClick={() => void finishCombat()}>Ukončit</button>
          </>
        ) : (
          <button type="button" onClick={() => startNewCombat()}>Nový boj</button>
        )}
        {combat && (
          <button type="button" className="ghost" onClick={() => setBattleOpen(true)} title="Otevřít fullscreen battle mode">
            ⛶ Battle
          </button>
        )}
        {combat && enemyCombatants.some((c) => !c.defeated) && (
          <button
            type="button"
            className="ghost"
            title="Na aktivní DR mapě odkrýt jednoznačně namatchované skryté enemy tokeny (s potvrzením)"
            onClick={() => void revealEnemiesOnDr()}
            disabled={!!busy}
          >
            {busy === 'dr-reveal' ? 'DR…' : 'DR odkrýt'}
          </button>
        )}
        {combat && <button type="button" className="danger ghost" onClick={() => void resetCombat()}>Reset</button>}
      </div>
      {combat?.status === 'active' && active && (
        <div className="active-combatant">Na tahu: <strong>{active.name}</strong></div>
      )}
      {combat?.status === 'setup' && pcCombatants.length > 0 && (
        <div className="party-autoload-note muted small">
          Družina v boji: {pcCombatants.map((c) => c.name).join(', ')}
        </div>
      )}
      {error && <p className="error">{error}</p>}
      {notice && <p className="muted small">{notice}</p>}

      <div className="combat-import">
        <button type="button" className="ghost import-toggle" onClick={() => setImportOpen(!importOpen)}>
          {importOpen ? '▾' : '▸'} Import z dokumentu
        </button>
        {importOpen && <div className="import-body">{renderImportContent()}</div>}
      </div>

      <div className="party-sync-row">
        <button type="button" className="small-btn ghost" onClick={() => void syncPartyIntoCombat()}>
          Načíst chybějící hráče z Družiny
        </button>
      </div>

      <h4 className="panel-h">Přidat ručně</h4>
      {renderManualAdd()}

      <div className="initiative-head">
        <h4 className="panel-h">Iniciativa</h4>
        {combat?.status === 'setup' && <button type="button" className="small-btn" onClick={() => void rollAllInitiatives()} disabled={!combat.combatants.length}>Hodit všechny</button>}
      </div>
      {!combat || ordered.length === 0 ? (
        <p className="muted">Zatím žádní combatanti. Importuj monstra nebo přidej PC ručně.</p>
      ) : (
        <div className="combatants">
          {ordered.map(renderCompactCombatant)}
        </div>
      )}

      {renderActiveActions()}

      <div className="combat-log-head">
        <h4 className="panel-h">Combat log</h4>
        <div>
          <button type="button" className="small-btn ghost" onClick={() => void copyLog()} disabled={!events.length}>📋 Kopírovat</button>
          <button type="button" className="small-btn ghost" onClick={() => void appendLog()} disabled={!events.length}>⤵ Do dokumentu</button>
        </div>
      </div>
      {renderCombatLogEntries(80)}
      {battleOverlay}
    </div>
  )
}
