import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DocMeta, DocScene, Hook, PlayerCharacter, SessionRun } from '../../../shared/types'
import { SessionLog } from './SessionLog'
import { parseRecapDraft, serializeSessionEvents, type RecapDraft } from '../lib/sessionRecap'
import { findSimilarFacts } from '../../../shared/canonWorkflow'
import { passiveScore } from '../../../shared/partyMath'
import { extractSoundtrack } from '../lib/audio'
import { formatRecapForDiscord, playerRecapMarkdown } from '../lib/recapExport'
import {
  cleanSceneTitle,
  computeScenePacing,
  findNextSceneAnchor,
  normalizeCurrentScene,
  parseChecklistData,
  parseSceneStartsJson,
  projectPace,
  type CurrentSceneState,
  type PacingScene,
  type SceneStartState
} from '../lib/sessionPacing'
import { buildSceneTableSummary, monsterMentionsForScene } from '../lib/sceneTable'
import { extractSection } from '../lib/markdown'
import { redactDiscordWebhookUrls } from '../../../shared/discordWebhook'
import { SessionPreflight } from './SessionPreflight'

interface Props {
  campaignId: string | null
  fileRel: string | null
  docMeta: DocMeta | null
  docContent: string
  llmReady: boolean
  onOpenSettings: () => void
  onShowPlayer: (title: string, showParty: boolean) => void
  onCurtainPlayer: () => void
}

const fmtMin = (sec: number): string => `${Math.round(sec / 60)} min`

/** section anchor → elapsed seconds when checked (persisted as JSON in SQLite) */
type CheckState = Record<string, number>

export function SessionPanel({
  campaignId,
  fileRel,
  docMeta,
  docContent,
  llmReady,
  onOpenSettings,
  onShowPlayer,
  onCurtainPlayer
}: Props): React.JSX.Element {
  const sections = useMemo(
    () => (docMeta?.headings ?? []).filter((h) => h.depth === 2),
    [docMeta]
  )
  const sceneByAnchor = useMemo(() => {
    const m = new Map<string, DocScene>()
    for (const s of docMeta?.scenes ?? []) m.set(s.anchor, s)
    return m
  }, [docMeta])
  const monstersByScene = useMemo(() => {
    const m = new Map<string, string[]>()
    const monsters = docMeta?.monsters ?? []
    for (const section of sections) {
      const labels = monsterMentionsForScene(monsters, section.anchor)
      if (labels.length) m.set(section.anchor, labels)
    }
    return m
  }, [docMeta, sections])

  const storageKey = `dmapp.checklist.${fileRel ?? 'none'}`
  const [checked, setChecked] = useState<CheckState>({})
  const [hooks, setHooks] = useState<Hook[]>([])
  const [hookPc, setHookPc] = useState('')
  const [hookText, setHookText] = useState('')

  const addHook = async (): Promise<void> => {
    if (!campaignId || !hookText.trim()) return
    await window.api.addHook(campaignId, hookPc.trim(), hookText.trim())
    setHookText('')
    window.api.listHooks(campaignId).then(setHooks)
  }

  useEffect(() => {
    if (campaignId) window.api.listHooks(campaignId).then(setHooks)
  }, [campaignId])

  // party PCs — passive skill surfacing + hook assignment dropdown
  const [pcs, setPcs] = useState<PlayerCharacter[]>([])
  const [showPassives, setShowPassives] = useState(true)
  const [showPartyOnPlayer, setShowPartyOnPlayer] = useState(false)
  useEffect(() => setShowPartyOnPlayer(false), [campaignId])
  useEffect(() => {
    if (!campaignId) return
    const load = (): void => {
      window.api.listPcs(campaignId).then(setPcs)
    }
    load()
    const t = setInterval(load, 15000)
    return () => clearInterval(t)
  }, [campaignId])

  const soundtrack = useMemo(() => extractSoundtrack(docContent), [docContent])

  // ---- persistent checklist + timer (SQLite, with one-way localStorage migration) ----
  const [elapsed, setElapsed] = useState(0)
  const [running, setRunning] = useState(false)
  const startedAt = useRef<number>(0)
  const accumulated = useRef<number>(0)
  const [uiStateLoaded, setUiStateLoaded] = useState(false)
  const [currentScene, setCurrentSceneState] = useState<CurrentSceneState | null>(null)
  const currentSceneRef = useRef<CurrentSceneState | null>(null)
  const [sceneStarts, setSceneStartsState] = useState<SceneStartState>({})
  const sceneStartsRef = useRef<SceneStartState>({})
  const [suggestedNextAnchor, setSuggestedNextAnchor] = useState<string | null>(null)

  const setCurrentScene = useCallback((next: CurrentSceneState | null): void => {
    currentSceneRef.current = next
    setCurrentSceneState(next)
  }, [])

  const setSceneStarts = useCallback((next: SceneStartState): void => {
    sceneStartsRef.current = next
    setSceneStartsState(next)
  }, [])

  const saveUiSnapshot = useCallback(
    async (
      checklist: CheckState,
      elapsedMs: number,
      runningSinceMs: number | null,
      scene: CurrentSceneState | null = currentSceneRef.current,
      starts: SceneStartState = sceneStartsRef.current
    ): Promise<void> => {
      if (!campaignId || !fileRel) return
      try {
        await window.api.saveSessionUiState({
          campaign: campaignId,
          fileRel,
          checklistJson: JSON.stringify(checklist),
          elapsedMs,
          runningSinceMs,
          currentSceneAnchor: scene?.anchor ?? null,
          currentSceneStartedSec: scene?.startedSec ?? null,
          sceneStartsJson: JSON.stringify(starts)
        })
      } catch (err) {
        console.error('session ui state save failed', err)
      }
    },
    [campaignId, fileRel]
  )

  useEffect(() => {
    let cancelled = false
    setUiStateLoaded(false)
    setChecked({})
    accumulated.current = 0
    startedAt.current = 0
    setElapsed(0)
    setRunning(false)
    setCurrentScene(null)
    setSceneStarts({})
    setSuggestedNextAnchor(null)

    const load = async (): Promise<void> => {
      if (!campaignId || !fileRel) {
        if (!cancelled) setUiStateLoaded(true)
        return
      }
      let nextChecked: CheckState = {}
      let nextSceneStarts: SceneStartState = {}
      let nextElapsed = 0
      let nextRunningSince: number | null = null
      let nextCurrentScene: CurrentSceneState | null = null
      try {
        const stored = await window.api.getSessionUiState(campaignId, fileRel)
        if (stored) {
          const checklistData = parseChecklistData(stored.checklistJson)
          nextChecked = checklistData.checked
          nextSceneStarts = {
            ...checklistData.sceneStarts,
            ...parseSceneStartsJson(stored.sceneStartsJson)
          }
          nextElapsed = stored.elapsedMs
          nextRunningSince = stored.runningSinceMs
          nextCurrentScene = normalizeCurrentScene(
            stored.currentSceneAnchor,
            stored.currentSceneStartedSec
          )
        } else {
          // one-way migration from the pre-SQLite checklist storage
          const legacyRaw = localStorage.getItem(storageKey)
          if (legacyRaw) {
            nextChecked = parseChecklistData(legacyRaw).checked
            await saveUiSnapshot(nextChecked, 0, null)
          }
        }
      } catch (err) {
        console.error('session ui state load failed', err)
      }
      if (cancelled) return
      accumulated.current = nextElapsed
      if (nextRunningSince !== null) {
        startedAt.current = nextRunningSince
        setRunning(true)
        setElapsed(nextElapsed + Date.now() - nextRunningSince)
      } else {
        setElapsed(nextElapsed)
      }
      setCurrentScene(nextCurrentScene)
      setSceneStarts(nextSceneStarts)
      setChecked(nextChecked)
      setUiStateLoaded(true)
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [campaignId, fileRel, storageKey, saveUiSnapshot, setCurrentScene, setSceneStarts])

  useEffect(() => {
    if (!running) return
    const t = setInterval(() => {
      setElapsed(accumulated.current + Date.now() - startedAt.current)
    }, 1000)
    return () => clearInterval(t)
  }, [running])

  const persistUiState = useCallback(
    (nextChecked: CheckState = checked): void => {
      if (!uiStateLoaded) return
      // invariant in SQLite: elapsed_ms excludes the active running segment;
      // otherwise reload would double-count time since running_since_ms
      void saveUiSnapshot(
        nextChecked,
        accumulated.current,
        running ? startedAt.current : null
      )
    },
    [checked, running, saveUiSnapshot, uiStateLoaded]
  )

  // running timers survive restart; while the app is open, checkpoint regularly
  useEffect(() => {
    if (!running || !uiStateLoaded) return
    const t = setInterval(() => persistUiState(), 10000)
    return () => clearInterval(t)
  }, [running, uiStateLoaded, persistUiState])

  const elapsedSec = Math.floor(elapsed / 1000)

  // ---- scene pacing model: all h2 checklist rows, enriched by numbered DocScene metadata ----
  const pacingScenes = useMemo<PacingScene[]>(
    () =>
      sections.map((heading) => {
        const scene = sceneByAnchor.get(heading.anchor)
        return {
          anchor: heading.anchor,
          title: heading.text,
          num: scene?.num,
          budgetMin: scene?.budgetMin,
          optional: scene?.optional
        }
      }),
    [sections, sceneByAnchor]
  )
  const pacingInfos = useMemo(
    () => computeScenePacing(pacingScenes, checked, currentScene, elapsedSec, { sceneStarts }),
    [pacingScenes, checked, currentScene, elapsedSec, sceneStarts]
  )
  const pacingByAnchor = useMemo(
    () => new Map(pacingInfos.map((info) => [info.anchor, info])),
    [pacingInfos]
  )
  const paceProjection = useMemo(
    () => projectPace(pacingScenes, pacingInfos, elapsedSec),
    [pacingScenes, pacingInfos, elapsedSec]
  )
  const currentHeading = currentScene
    ? sections.find((heading) => heading.anchor === currentScene.anchor) ?? null
    : null
  const currentPacing = currentScene ? pacingByAnchor.get(currentScene.anchor) ?? null : null
  const currentTableSummary = useMemo(() => {
    if (!currentScene || !docContent) return null
    const section = extractSection(docContent, currentScene.anchor)
    if (section === null) return null
    return buildSceneTableSummary(section, docMeta?.monsters ?? [], currentScene.anchor)
  }, [currentScene, docContent, docMeta])
  const suggestedNextHeading = suggestedNextAnchor
    ? sections.find((heading) => heading.anchor === suggestedNextAnchor) ?? null
    : null

  // ---- live session lifecycle ----
  const [activeSession, setActiveSession] = useState<SessionRun | null>(null)
  const [recapSession, setRecapSession] = useState<SessionRun | null>(null)
  const [sessionError, setSessionError] = useState('')
  const activeCurrentSession =
    activeSession && activeSession.campaign === campaignId && activeSession.file_rel === (fileRel ?? '')
      ? activeSession
      : null

  const refreshSessions = useCallback(async (): Promise<void> => {
    const active = await window.api.getActiveSession()
    setActiveSession(active)
    if (!campaignId) {
      setRecapSession(null)
      return
    }
    const recent = await window.api.listRecentSessions(campaignId, fileRel ?? undefined, 10)
    const latestEnded = recent.find((s) => s.ended_at)
    setRecapSession(latestEnded ?? null)
  }, [campaignId, fileRel])

  useEffect(() => {
    void refreshSessions()
  }, [refreshSessions])

  const startSessionLog = useCallback(async (): Promise<SessionRun | null> => {
    if (!campaignId) return null
    const existing = await window.api.getActiveSession()
    if (existing) {
      setActiveSession(existing)
      return existing
    }
    const title = fileRel
      ? (fileRel.split('/').pop()?.replace(/\.md$/i, '') ?? fileRel)
      : 'Session'
    const res = await window.api.startSession(campaignId, fileRel ?? '', title)
    if (!res.ok) {
      setSessionError(res.error)
      return null
    }
    setSessionError('')
    const created = await window.api.getActiveSession()
    setActiveSession(created)
    return created
  }, [campaignId, fileRel])

  const sceneLabel = useCallback(
    (anchor: string): string => {
      const scene = pacingScenes.find((s) => s.anchor === anchor)
      if (!scene) return anchor
      const title = cleanSceneTitle(scene.title)
      return scene.num ? `${scene.num}. ${title}` : title
    },
    [pacingScenes]
  )

  const logSceneEvent = useCallback(
    (text: string, scene: PacingScene): void => {
      if (!activeCurrentSession) return
      void window.api.addSessionEvent(activeCurrentSession.id, 'note', text, {
        sceneAnchor: scene.anchor,
        sceneNum: scene.num ?? null,
        sceneUi: true
      })
    },
    [activeCurrentSession]
  )

  const startScene = (scene: PacingScene): void => {
    const nextCurrent = { anchor: scene.anchor, startedSec: elapsedSec }
    // Exact starts are useful after completion, but an unfinished scene stops
    // being measurable when the DM explicitly moves the table elsewhere. For an
    // already checked scene the live restart uses only the current-scene columns;
    // its historical measured duration is not overwritten unless the DM explicitly
    // finishes the restarted run again.
    const nextStarts: SceneStartState = { ...sceneStartsRef.current }
    if (!(scene.anchor in checked)) nextStarts[scene.anchor] = elapsedSec
    for (const anchor of Object.keys(nextStarts)) {
      if (anchor !== scene.anchor && !(anchor in checked)) delete nextStarts[anchor]
    }
    setSceneStarts(nextStarts)
    setCurrentScene(nextCurrent)
    setSuggestedNextAnchor(null)
    if (uiStateLoaded) {
      void saveUiSnapshot(
        checked,
        accumulated.current,
        running ? startedAt.current : null,
        nextCurrent,
        nextStarts
      )
    }
    logSceneEvent(`Scéna začala: ${sceneLabel(scene.anchor)}`, scene)
    document.getElementById(scene.anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const clearStaleCurrentScene = (): void => {
    const nextStarts = { ...sceneStartsRef.current }
    for (const anchor of Object.keys(nextStarts)) {
      if (!(anchor in checked)) delete nextStarts[anchor]
    }
    setSceneStarts(nextStarts)
    setCurrentScene(null)
    if (uiStateLoaded) {
      void saveUiSnapshot(checked, accumulated.current, running ? startedAt.current : null, null, nextStarts)
    }
  }

  const stopCurrentScene = (): void => {
    const current = currentSceneRef.current
    if (!current) return
    const scene = pacingScenes.find((s) => s.anchor === current.anchor)
    const nextStarts = { ...sceneStartsRef.current }
    // Incomplete scenes have no meaningful end timestamp once nothing is on
    // the table, so all half-open measurements are discarded. Completed scenes
    // keep their historical exact spans.
    for (const anchor of Object.keys(nextStarts)) {
      if (!(anchor in checked)) delete nextStarts[anchor]
    }
    setSceneStarts(nextStarts)
    setCurrentScene(null)
    setSuggestedNextAnchor(null)
    if (uiStateLoaded) {
      void saveUiSnapshot(
        checked,
        accumulated.current,
        running ? startedAt.current : null,
        null,
        nextStarts
      )
    }
    if (scene) logSceneEvent(`Scéna sundaná ze stolu bez dokončení: ${sceneLabel(scene.anchor)}`, scene)
  }

  const completeScene = (anchor: string): void => {
    const scene = pacingScenes.find((s) => s.anchor === anchor)
    const current = currentSceneRef.current
    const next = { ...checked, [anchor]: elapsedSec }
    const nextStarts = { ...sceneStartsRef.current }
    // Older rows (or a crash before the first checkpoint) can have the active
    // start only in the dedicated current-scene columns. Promote it at completion
    // so historical per-scene duration survives clearing `current`. When a checked
    // scene is explicitly restarted, finishing it again deliberately replaces the
    // old measurement with the new explicit span.
    if (current?.anchor === anchor) {
      nextStarts[anchor] = current.startedSec
    }
    setSceneStarts(nextStarts)
    setChecked(next)

    if (scene) {
      logSceneEvent(`Scéna dokončena: ${sceneLabel(anchor)}`, scene)
      // completion only *suggests* the next scene. It never destructively jumps
      // away from another scene the DM explicitly started.
      if (!current || current.anchor === anchor) {
        if (current?.anchor === anchor) setCurrentScene(null)
        setSuggestedNextAnchor(findNextSceneAnchor(pacingScenes, next, anchor))
      }
    }
    persistUiState(next)
  }

  const reopenScene = (anchor: string): void => {
    const next = { ...checked }
    delete next[anchor]
    const nextStarts = { ...sceneStartsRef.current }
    // Re-opening a scene invalidates its previous start; without an explicit
    // new start, pacing falls back to completion-order inference.
    delete nextStarts[anchor]
    setSceneStarts(nextStarts)
    setChecked(next)
    if (suggestedNextAnchor === anchor) setSuggestedNextAnchor(null)
    persistUiState(next)
  }

  const toggle = (anchor: string): void => {
    if (anchor in checked) reopenScene(anchor)
    else completeScene(anchor)
  }

  const pauseTimer = (): void => {
    if (running) {
      accumulated.current += Date.now() - startedAt.current
      setElapsed(accumulated.current)
    }
    setRunning(false)
    startedAt.current = 0
    if (uiStateLoaded) void saveUiSnapshot(checked, accumulated.current, null)
  }

  const toggleTimer = (): void => {
    if (running) {
      pauseTimer()
    } else {
      void startSessionLog()
      startedAt.current = Date.now()
      // accumulated.current is already the paused/base elapsed time
      setRunning(true)
      if (uiStateLoaded) void saveUiSnapshot(checked, accumulated.current, startedAt.current)
    }
  }
  const resetTimer = (): void => {
    accumulated.current = 0
    startedAt.current = 0
    setElapsed(0)
    setRunning(false)
    const resetCurrent = currentSceneRef.current
      ? { ...currentSceneRef.current, startedSec: 0 }
      : null
    let nextStarts = sceneStartsRef.current
    if (resetCurrent) {
      nextStarts = { ...sceneStartsRef.current, [resetCurrent.anchor]: 0 }
      setSceneStarts(nextStarts)
      setCurrentScene(resetCurrent)
    }
    if (uiStateLoaded) void saveUiSnapshot(checked, 0, null, resetCurrent, nextStarts)
  }

  const endSessionLog = async (): Promise<void> => {
    const active = await window.api.getActiveSession()
    if (!active) return
    await window.api.endSession(active.id)
    pauseTimer()
    setActiveSession(null)
    setShowDebrief(true)
    await refreshSessions()
  }
  const mm = String(Math.floor(elapsed / 60000)).padStart(2, '0')
  const ss = String(Math.floor((elapsed % 60000) / 1000)).padStart(2, '0')

  // ---- pacing display aggregate (detailed computation lives in pure sessionPacing helpers) ----
  const done = sections.filter((section) => section.anchor in checked).length

  // ---- debrief ----
  const [showDebrief, setShowDebrief] = useState(false)
  const [dbHappened, setDbHappened] = useState('')
  const [dbLoot, setDbLoot] = useState('')
  const [dbFeedback, setDbFeedback] = useState('')
  const [dbBusy, setDbBusy] = useState(false)
  const [dbDiscordBusy, setDbDiscordBusy] = useState(false)
  const [dbOut, setDbOut] = useState('')
  const [dbNotice, setDbNotice] = useState('')
  const [parsedRecap, setParsedRecap] = useState<RecapDraft | null>(null)
  const [selectedCanon, setSelectedCanon] = useState<Set<number>>(new Set())
  const [selectedHooks, setSelectedHooks] = useState<Set<number>>(new Set())

  const recapTarget = activeCurrentSession ?? recapSession
  const recapSessionName =
    recapTarget?.title || (fileRel ? (fileRel.split('/').pop() ?? fileRel) : recapTarget?.file_rel || '')

  const genDebrief = async (): Promise<void> => {
    if (dbBusy || !campaignId) return
    setDbBusy(true)
    setDbOut('')
    setDbNotice('')
    setParsedRecap(null)
    const events = recapTarget ? await window.api.listSessionEvents(recapTarget.id) : []
    const liveLog = events.length && recapTarget
      ? serializeSessionEvents(events, recapTarget.started_at, 12000)
      : 'Žádný live log — použij hlavně doplňující ruční poznámky.'
    const facts = await window.api.listCanon(campaignId)
    const canon = facts.filter((f) => f.status === 'confirmed').map((f) => `- ${f.fact}`).join('\n')
    // rolling memory of what was actually SAID at the table (continuous assistant,
    // phase 3) — the live log only knows clicks, the transcript knows the game
    const transcriptMemory = recapTarget ? await window.api.assistantMemory(recapTarget.id) : ''
    const res = await window.api.llmChat([
      {
        role: 'system',
        content:
          'Jsi český asistent DM. Z chronologického live logu session vytvoř stručný, faktický souhrn. ' +
          'Výstup musí mít přesně tyto tři markdown H2 sekce v tomto pořadí:\n' +
          '## Recap\n## Canon návrhy\n## Hooky na příště\n\n' +
          'Recap: stručné věty/odrážky o průběhu. Canon návrhy: vytáhni VŠECHNY atomické trvalé fakty ' +
          '(každý fakt = jedna krátká věta v kanonickém tvaru "podmět — vztah — doplněk", bez dočasných detailů ' +
          'jako přesné počty zranění), které DM může potvrdit; nic neprezentuj jako automaticky potvrzené. ' +
          'Fakty nijak nespojuj do souvětí — raději víc jednoduchých návrhů. ' +
          'Hooky: konkrétní otevřené možnosti na příští session. ' +
          'Nerozporuj potvrzený kanon. Bez omáčky mimo tyto sekce.\n\n' +
          (canon ? `KANON (nerozporovat):\n${canon}\n\n` : '') +
          (docContent ? `Dokument session (kontext):\n${docContent.slice(0, 30000)}` : '')
      },
      {
        role: 'user',
        content:
          (transcriptMemory
            ? `PAMĚŤ TRANSKRIPTU — kondenzované shrnutí toho, co se u stolu skutečně řeklo (z kontinuálního asistenta; obsahuje improvizace, sliby NPC a jména, které live log nezachycuje). Použij jako primární zdroj pro obsah recapu, live log doplňuje přesná herní data:\n${transcriptMemory}\n\n`
            : '') +
          `LIVE LOG (chronologicky, čas od začátku session; JSON na konci řádků je strukturovaná data):\n${liveLog}\n\n` +
          `Doplňující poznámky / věci mimo log:\n${dbHappened || '—'}\n\n` +
          `Loot poznámky / rozdělení:\n${dbLoot || '—'}\n\n` +
          `Hráčský feedback / dojmy:\n${dbFeedback || '—'}`
      }
    ])
    setDbBusy(false)
    setDbOut(res.ok ? res.content : `⚠ ${res.error}`)
    if (res.ok) {
      const parsed = parseRecapDraft(res.content)
      setParsedRecap(parsed)
      setSelectedCanon(new Set(parsed.canon.map((_, i) => i)))
      setSelectedHooks(new Set(parsed.hooks.map((_, i) => i)))
    }
  }

  const toggleInSet = (
    setter: React.Dispatch<React.SetStateAction<Set<number>>>,
    index: number
  ): void => {
    setter((prev) => {
      const next = new Set(prev)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }

  const writeSelectedCanon = async (): Promise<void> => {
    if (!campaignId || !parsedRecap || selectedCanon.size === 0) return
    const existing = await window.api.listCanon(campaignId)
    let written = 0
    let dupes = 0
    let near = 0
    for (const index of [...selectedCanon].sort((a, b) => a - b)) {
      const fact = parsedRecap.canon[index]?.trim()
      if (!fact) continue
      const similar = findSimilarFacts(fact, existing)
      if (similar.some((m) => m.kind === 'exact')) {
        dupes++
        continue
      }
      if (similar.length > 0) near++
      await window.api.addCanon({
        campaign: campaignId,
        session: recapSessionName,
        fact,
        status: 'proposed',
        source: 'session-log',
        source_ref: fileRel ?? ''
      })
      existing.push({
        id: -1 - written,
        campaign: campaignId,
        session: recapSessionName,
        fact,
        status: 'proposed',
        source: 'session-log',
        source_ref: fileRel ?? ''
      })
      written++
    }
    setParsedRecap((prev) =>
      prev ? { ...prev, canon: prev.canon.filter((_, i) => !selectedCanon.has(i)) } : prev
    )
    setSelectedCanon(new Set())
    setDbNotice(
      `Zapsáno ${written} canon návrhů jako proposed.` +
        (dupes ? ` ${dupes}× přeskočeno jako přesná duplicita.` : '') +
        (near ? ` ⚠ ${near}× podobný fakt už v kanonu je — zkontroluj v 📜 tabu.` : '')
    )
  }

  const writeSelectedHooks = async (): Promise<void> => {
    if (!campaignId || !parsedRecap || selectedHooks.size === 0) return
    let written = 0
    for (const index of [...selectedHooks].sort((a, b) => a - b)) {
      const text = parsedRecap.hooks[index]
      if (!text) continue
      await window.api.addHook(campaignId, '', text)
      written++
    }
    setParsedRecap((prev) =>
      prev ? { ...prev, hooks: prev.hooks.filter((_, i) => !selectedHooks.has(i)) } : prev
    )
    setSelectedHooks(new Set())
    window.api.listHooks(campaignId).then(setHooks)
    setDbNotice(`Přidáno ${written} hooků.`)
  }

  const sendRecapToDiscord = async (): Promise<void> => {
    if (dbDiscordBusy || !dbOut.trim()) return
    setDbDiscordBusy(true)
    setDbNotice('')
    try {
      const payload = formatRecapForDiscord(recapSessionName, dbOut)
      const res = await window.api.discordSend(payload)
      setDbNotice(
        res.ok
          ? 'Hráčský recap byl odeslán na Discord.'
          : `⚠ Discord recap neodeslán: ${res.error} Webhook nastavíš v ⚙ Nastavení.`
      )
    } catch (err) {
      setDbNotice(
        `⚠ Discord recap neodeslán: ${redactDiscordWebhookUrls(err instanceof Error ? err.message : String(err))}`
      )
    } finally {
      setDbDiscordBusy(false)
    }
  }

  return (
    <div className="session-panel">
      <SessionPreflight
        campaignId={campaignId}
        timerRunning={running}
        timerHasTime={elapsedSec > 0 || running}
        llmReady={llmReady}
        pcs={pcs}
        sessionTitle={recapSessionName || 'Session'}
        onOpenSettings={onOpenSettings}
        onStartTimer={() => {
          if (!running) toggleTimer()
        }}
      />
      <div className="session-timer">
        <span className={`timer-display ${running ? 'running' : ''}`}>
          {mm}:{ss}
        </span>
        <button onClick={toggleTimer}>{running ? 'Pauza' : 'Start'}</button>
        <button
          className="ghost"
          onClick={resetTimer}
          title="Resetuje jen stopky; live session log zůstává zachovaný"
        >
          Reset
        </button>
        {activeSession && (
          <button className="danger" onClick={() => void endSessionLog()}>
            ■ Konec session
          </button>
        )}
      </div>
      {sessionError && <p className="error small">⚠ {sessionError}</p>}

      <div className="session-progress muted small">
        {done}/{sections.length} sekcí
        <div className="progress-bar">
          <div
            className="progress-fill"
            style={{ width: sections.length ? `${(done / sections.length) * 100}%` : 0 }}
          />
        </div>
      </div>

      {paceProjection.projectedTotalSec !== null && paceProjection.projectedSlipSec !== null && (
        <div
          className={`pace-row projection ${
            paceProjection.state === 'behind' ? 'behind' : paceProjection.state === 'ahead' ? 'ahead' : 'neutral'
          }`}
          title="Projekce používá poměr skutečně odohraného času k časovým cílům dokončených scén; extrémy jsou pro stabilitu mírně omezené."
        >
          Odhad tempa: celkem ~{fmtMin(paceProjection.projectedTotalSec)} oproti plánu ~{fmtMin(paceProjection.totalBudgetSec)}
          {Math.abs(paceProjection.projectedSlipSec) < 60
            ? ' — zhruba v plánu'
            : paceProjection.projectedSlipSec > 0
              ? ` — zpoždění ~${Math.round(paceProjection.projectedSlipSec / 60)} min`
              : ` — rezerva ~${Math.round(Math.abs(paceProjection.projectedSlipSec) / 60)} min`}
          <span className="muted"> · podle {paceProjection.basisCount} dokončených scén</span>
          {paceProjection.unbudgetedRemaining > 0 && (
            <span className="muted"> · {paceProjection.unbudgetedRemaining} scén bez cíle není v odhadu</span>
          )}
        </div>
      )}

      {currentScene && !currentHeading && (
        <div className="next-scene-suggestion stale-scene">
          <span>
            Uložená aktuální scéna už v dokumentu není (anchor <code>{currentScene.anchor}</code>). Nic se automaticky nemění.
          </span>
          <button type="button" className="ghost small-btn" onClick={clearStaleCurrentScene}>
            Zrušit aktuální scénu
          </button>
        </div>
      )}

      {suggestedNextHeading && !currentHeading && (
        <div className="next-scene-suggestion">
          <span>
            Navazovat má <strong>{sceneLabel(suggestedNextHeading.anchor)}</strong> — bez automatického přepnutí.
          </span>
          <button
            type="button"
            className="small-btn"
            onClick={() => {
              const scene = pacingScenes.find((s) => s.anchor === suggestedNextHeading.anchor)
              if (scene) startScene(scene)
            }}
          >
            ▶ Začít navazující
          </button>
          <button type="button" className="ghost small-btn" onClick={() => setSuggestedNextAnchor(null)}>
            Teď ne
          </button>
        </div>
      )}

      {currentHeading && currentScene && (
        <section className={`now-on-table ${currentPacing?.overtime ? 'overtime' : ''}`}>
          <div className="now-head">
            <span className="now-kicker">⚑ Nyní na stole</span>
            <span className="now-actions">
              <button
                type="button"
                className="small-btn"
                title={
                  currentHeading.anchor in checked
                    ? 'Znovu dokončit scénu a nahradit předchozí měření novým přesným časem'
                    : 'Označit aktuální scénu jako dokončenou a navrhnout navazující scénu'
                }
                onClick={() => completeScene(currentHeading.anchor)}
              >
                ✓ {currentHeading.anchor in checked ? 'znovu dokončit' : 'dokončit'}
              </button>
              <button
                type="button"
                className="ghost small-btn"
                title="Sundat scénu ze stolu bez označení jako hotové"
                onClick={stopCurrentScene}
              >
                ■ sundat
              </button>
              <button
                type="button"
                className="ghost small-btn"
                onClick={() =>
                  document.getElementById(currentHeading.anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }
              >
                ↗ dokument
              </button>
              <label className="now-player-party" title="Na hráčskou obrazovku pošle jen jména a HP družiny">
                <input
                  type="checkbox"
                  checked={showPartyOnPlayer}
                  onChange={(event) => setShowPartyOnPlayer(event.target.checked)}
                />
                Družina
              </label>
              <button
                type="button"
                className="small-btn"
                onClick={() => onShowPlayer(sceneLabel(currentHeading.anchor), showPartyOnPlayer)}
                title="Zobrazí název scény a pouze výslovně povolené údaje družiny"
              >
                Zobrazit hráčům
              </button>
              <button
                type="button"
                className="ghost small-btn"
                onClick={onCurtainPlayer}
                title="Okamžitě skryje obsah hráčské obrazovky"
              >
                Zatáhnout
              </button>
            </span>
          </div>
          <div className="now-title">{sceneLabel(currentHeading.anchor)}</div>
          <div className="now-meta">
            <span>⏱ {fmtMin(currentPacing?.currentElapsedSec ?? 0)}</span>
            {currentPacing && currentPacing.budgetSec !== null && (
              <span className={currentPacing.overtime ? 'now-over' : 'now-budget'}>
                cíl ~{fmtMin(currentPacing.budgetSec)} ·{' '}
                {(currentPacing.currentElapsedSec ?? 0) <= currentPacing.budgetSec
                  ? `zbývá ~${fmtMin(currentPacing.budgetSec - (currentPacing.currentElapsedSec ?? 0))}`
                  : `přes +${fmtMin((currentPacing.currentElapsedSec ?? 0) - currentPacing.budgetSec)}`}
              </span>
            )}
            {sceneByAnchor.get(currentHeading.anchor)?.optional && <span className="now-optional">volitelné</span>}
          </div>
          {currentPacing?.overtime && (
            <div className="now-warning">⚠ Scéna je výrazně přes časový cíl — zvaž zkrácení, přeskočení volitelných částí nebo přesun do příště.</div>
          )}
          {currentTableSummary?.monsters.length ? (
            <div className="now-row">👹 {currentTableSummary.monsters.join(', ')}</div>
          ) : null}
          {currentTableSummary && currentTableSummary.references.length > 0 && (
            <div className="now-row">
              🗺 {currentTableSummary.references.slice(0, 4).map((ref, index) => (
                <span key={`${ref.kind}-${ref.target}-${index}`} className="now-ref" title={ref.target}>
                  {ref.kind === 'image' ? ' obrázek ' : ' odkaz '}
                  {ref.label}
                </span>
              ))}
              {currentTableSummary.references.length > 4 && ` +${currentTableSummary.references.length - 4}`}
            </div>
          )}
          {currentTableSummary && currentTableSummary.subsections.length > 0 && (
            <div className="now-row muted">§ {currentTableSummary.subsections.slice(0, 5).join(' · ')}</div>
          )}
          {currentTableSummary && currentTableSummary.readAloudCount > 0 && (
            <div className="now-row now-readaloud" title={currentTableSummary.readAloudPreview ?? undefined}>
              📖 read-aloud ×{currentTableSummary.readAloudCount}
              {currentTableSummary.readAloudPreview && <span> — {currentTableSummary.readAloudPreview.slice(0, 90)}</span>}
            </div>
          )}
        </section>
      )}

      {pcs.length > 0 && (
        <>
          <h4 className="panel-h">
            <button className="ghost small-btn" onClick={() => setShowPassives(!showPassives)}>
              {showPassives ? '▾' : '▸'} Pasivní smysly družiny
            </button>
          </h4>
          {showPassives && (
            <table className="passive-table">
              <thead>
                <tr>
                  <th>postava</th>
                  <th title="Pasivní Vnímání">👁 Vnímání</th>
                  <th title="Pasivní Vhled">🧠 Vhled</th>
                  <th title="Pasivní Pátrání">🔍 Pátrání</th>
                  <th>HP</th>
                </tr>
              </thead>
              <tbody>
                {[...pcs]
                  .sort((a, b) => passiveScore(b.percBonus) - passiveScore(a.percBonus))
                  .map((p) => (
                    <tr key={p.id}>
                      <td>{p.name}</td>
                      <td className="pv">{passiveScore(p.percBonus)}</td>
                      <td className="pv">{passiveScore(p.insBonus)}</td>
                      <td className="pv">{passiveScore(p.invBonus)}</td>
                      <td className={p.hp === 0 ? 'error' : ''}>
                        {p.hp}/{p.maxHp}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </>
      )}

      <SessionLog
        campaignId={campaignId}
        fileRel={fileRel}
        docMeta={docMeta}
        activeSession={activeSession}
        onEndSession={endSessionLog}
      />

      <div className="section-checklist">
        {sections.map((h) => {
          const scene = sceneByAnchor.get(h.anchor)
          const pacingScene = pacingScenes.find((s) => s.anchor === h.anchor)
          const pacing = pacingByAnchor.get(h.anchor)
          const isDone = h.anchor in checked
          const isCurrent = pacing?.isCurrent === true
          const actual = pacing?.actualSec
          const mons = monstersByScene.get(h.anchor)
          const showMeta =
            scene?.budgetMin !== undefined ||
            actual != null ||
            pacing?.currentElapsedSec != null ||
            (mons?.length ?? 0) > 0
          return (
            <div key={h.anchor} className={`check-row ${isCurrent ? 'current' : ''}`}>
              <div className="scene-line">
                <label className={`check-item ${isDone ? 'done' : ''}`}>
                  <input
                    type="checkbox"
                    checked={isDone}
                    onChange={() => toggle(h.anchor)}
                  />
                  <span
                    onClick={(e) => {
                      e.preventDefault()
                      document.getElementById(h.anchor)?.scrollIntoView({ behavior: 'smooth' })
                    }}
                  >
                    {h.text}
                    {scene?.optional && <em className="opt-tag">volitelné</em>}
                  </span>
                </label>
                {pacingScene && (
                  isCurrent ? (
                    <span className="current-scene-pill" title="Tato scéna je právě na stole">
                      ● aktuální
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="ghost small-btn scene-start"
                      title={isDone ? 'Znovu začít tuto scénu od aktuálního času' : 'Označit jako aktuální scénu'}
                      onClick={() => startScene(pacingScene)}
                    >
                      {isDone ? '↻ znovu' : '▶ začít'}
                    </button>
                  )
                )}
              </div>
              {showMeta ? (
                <div className="scene-meta">
                  {scene?.budgetMin !== undefined && (
                    <span className="scene-budget">~{scene.budgetMin} min</span>
                  )}
                  {isCurrent && pacing?.currentElapsedSec !== null && pacing?.currentElapsedSec !== undefined && (
                    <span className={`scene-actual ${pacing.overtime ? 'over' : 'ok'}`}>
                      aktuálně {fmtMin(pacing.currentElapsedSec)}
                    </span>
                  )}
                  {isDone && actual !== null && actual !== undefined && (
                    <span
                      className={`scene-actual ${pacing?.overtime ? 'over' : 'ok'}`}
                      title={
                        sceneStarts[h.anchor] !== undefined
                          ? 'Přesné měření od explicitního zahájení scény'
                          : 'Odhadnutá délka z pořadí dokončení starších záznamů'
                      }
                    >
                      → {fmtMin(actual)}
                    </span>
                  )}
                  {mons && <span className="scene-mons">👹 {mons.join(', ')}</span>}
                </div>
              ) : null}
            </div>
          )
        })}
        {sections.length === 0 && <p className="muted">Otevři session dokument (h2 sekce = scény).</p>}
      </div>

      {soundtrack.length > 0 && (
        <>
          <h4 className="panel-h">Soundtrack</h4>
          {soundtrack.map((s, i) => (
            <a key={i} className="track-row" href={s.url} target="_blank" rel="noreferrer">
              ♫ {s.scene}
            </a>
          ))}
        </>
      )}

      <h4 className="panel-h">Dohrát / hooky</h4>
      {hooks.map((h) => (
        <label key={h.id} className="hook-row check-item">
          <input
            type="checkbox"
            onChange={async () => {
              await window.api.setHookStatus(h.id, 'done')
              if (campaignId) window.api.listHooks(campaignId).then(setHooks)
            }}
          />
          <span>
            <strong>{h.pc}</strong> {h.text}
          </span>
        </label>
      ))}
      {campaignId && (
        <div className="hook-add">
          <input
            placeholder="PC (nepovinné)"
            list="hook-pc-list"
            value={hookPc}
            onChange={(e) => setHookPc(e.target.value)}
            className="hook-pc"
          />
          <datalist id="hook-pc-list">
            {pcs.map((p) => (
              <option key={p.id} value={p.name} />
            ))}
          </datalist>
          <input
            placeholder="co dohrát / nezapomenout…"
            value={hookText}
            onChange={(e) => setHookText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addHook()}
          />
          <button onClick={addHook} disabled={!hookText.trim()}>
            +
          </button>
        </div>
      )}

      <h4 className="panel-h">
        <button className="ghost small-btn" onClick={() => setShowDebrief(!showDebrief)}>
          {showDebrief ? '▾' : '▸'} Debrief po session
        </button>
      </h4>
      {showDebrief &&
        (llmReady ? (
          <div className="debrief">
            {recapTarget ? (
              <p className="muted small">
                Zdroj: live log „{recapTarget.title || recapTarget.file_rel || 'session'}“
                {recapTarget.ended_at ? ' (ukončený)' : ' (stále běží)'}
              </p>
            ) : (
              <p className="muted small">Žádný live log — recap použije jen ruční poznámky.</p>
            )}
            <textarea
              rows={3}
              placeholder="Doplňující poznámky / věci mimo log"
              value={dbHappened}
              onChange={(e) => setDbHappened(e.target.value)}
            />
            <textarea
              rows={2}
              placeholder="Loot poznámky / rozdělení"
              value={dbLoot}
              onChange={(e) => setDbLoot(e.target.value)}
            />
            <textarea
              rows={2}
              placeholder="Hráčský feedback / dojmy"
              value={dbFeedback}
              onChange={(e) => setDbFeedback(e.target.value)}
            />
            <button onClick={genDebrief} disabled={dbBusy}>
              {dbBusy ? '…' : 'Generuj recap + canon + hooky z live logu'}
            </button>
            {dbNotice && <p className="muted small">{dbNotice}</p>}
            {dbOut && (
              <>
                <textarea
                  rows={12}
                  className="debrief-out"
                  value={dbOut}
                  onChange={(e) => setDbOut(e.target.value)}
                />
                {parsedRecap && (parsedRecap.canon.length > 0 || parsedRecap.hooks.length > 0) && (
                  <div className="recap-review">
                    {parsedRecap.canon.length > 0 && (
                      <>
                        <h5>Canon návrhy — review před zápisem</h5>
                        {parsedRecap.canon.map((fact, i) => (
                          <label key={`c-${i}`} className="check-item recap-choice">
                            <input
                              type="checkbox"
                              checked={selectedCanon.has(i)}
                              onChange={() => toggleInSet(setSelectedCanon, i)}
                            />
                            <input
                              className="recap-edit-input"
                              value={fact}
                              onChange={(e) =>
                                setParsedRecap((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        canon: prev.canon.map((c, ci) =>
                                          ci === i ? e.target.value : c
                                        )
                                      }
                                    : prev
                                )
                              }
                            />
                          </label>
                        ))}
                        <button
                          className="small-btn"
                          disabled={selectedCanon.size === 0}
                          onClick={() => void writeSelectedCanon()}
                        >
                          Zapsat vybrané canon návrhy jako proposed
                        </button>
                      </>
                    )}
                    {parsedRecap.hooks.length > 0 && (
                      <>
                        <h5>Hooky na příště — review před zápisem</h5>
                        {parsedRecap.hooks.map((hook, i) => (
                          <label key={`${hook}-${i}`} className="check-item recap-choice">
                            <input
                              type="checkbox"
                              checked={selectedHooks.has(i)}
                              onChange={() => toggleInSet(setSelectedHooks, i)}
                            />
                            <span>{hook}</span>
                          </label>
                        ))}
                        <button
                          className="small-btn"
                          disabled={selectedHooks.size === 0}
                          onClick={() => void writeSelectedHooks()}
                        >
                          Přidat vybrané hooky
                        </button>
                      </>
                    )}
                    <button
                      className="ghost small-btn"
                      onClick={() => {
                        const parsed = parseRecapDraft(dbOut)
                        setParsedRecap(parsed)
                        setSelectedCanon(new Set(parsed.canon.map((_, i) => i)))
                        setSelectedHooks(new Set(parsed.hooks.map((_, i) => i)))
                        setDbNotice('Návrhy byly znovu načteny z editovaného textu.')
                      }}
                    >
                      Znovu načíst návrhy z editovaného textu
                    </button>
                  </div>
                )}
                <div className="monster-actions">
                  <button
                    onClick={async () => {
                      await navigator.clipboard.writeText(dbOut)
                      setDbNotice('Zkopírováno.')
                    }}
                  >
                    📋 Kopírovat
                  </button>
                  <button
                    title="Bezspoilerový markdown pro hráče — zkopíruje do schránky"
                    onClick={async () => {
                      await navigator.clipboard.writeText(playerRecapMarkdown(recapSessionName, dbOut))
                      setDbNotice('Hráčský recap (markdown, bez spoilerů) zkopírován.')
                    }}
                  >
                    🧑‍🤝‍🧑 Export MD pro hráče
                  </button>
                  <button
                    title="Bezspoilerová verze zformátovaná do jedné Discord zprávy"
                    onClick={async () => {
                      await navigator.clipboard.writeText(formatRecapForDiscord(recapSessionName, dbOut))
                      setDbNotice('Discord recap (bez spoilerů, max ~1900 znaků) zkopírován.')
                    }}
                  >
                    💬 Discord formát
                  </button>
                  <button
                    title="Ručně pošle bezspoilerový recap přes uložený Discord webhook; nikdy se neposílá automaticky"
                    disabled={dbDiscordBusy}
                    onClick={() => void sendRecapToDiscord()}
                  >
                    {dbDiscordBusy ? '…' : '📨 Poslat recap na Discord'}
                  </button>
                  <button
                    className="ghost"
                    disabled={!fileRel}
                    onClick={async () => {
                      if (!fileRel) return
                      const res = await window.api.appendFile(
                        fileRel,
                        `\n\n## Potvrzený stav po session\n\n${dbOut}\n`
                      )
                      setDbNotice(res.ok ? 'Vloženo do dokumentu.' : `Chyba: ${res.error}`)
                    }}
                  >
                    ⤵ Do dokumentu
                  </button>
                </div>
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
