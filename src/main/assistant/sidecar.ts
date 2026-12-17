import { app } from 'electron'
import { spawn, spawnSync, type ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import { getSettings } from '../settings'
import { broadcastAssistant, publishTranscript } from './events'
import {
  foldText,
  getActiveSession,
  insertTranscriptSegment,
  listEntities,
  listTranscriptCorrections,
  upsertTranscriptCorrection
} from '../db'
import { buildEntityIndex, correctTranscriptText, isEchoDuplicate, looksLikeNonCzechGarbage } from './correct'
import type { AssistantStatus, TranscriptSource } from '../../shared/types'

/**
 * Lifecycle manager for the python STT sidecar (assistant/stt_sidecar.py).
 * Parses NDJSON events from its stdout, persists transcript segments into
 * SQLite and pushes everything to the renderer. Restarts on unexpected exit
 * with backoff; a clean stop() disables the restart logic.
 */

type GetWindow = () => { webContents: { send: (channel: string, payload: unknown) => void } } | null

let getWindow: GetWindow = () => null

/** called once from ipc registration — the module pushes events to the renderer itself,
 * so server-side autostart needs no renderer involvement */
export function initAssistantEvents(resolveWindow: GetWindow): void {
  getWindow = resolveWindow
}

interface SidecarEvents {
  onSegment: (seg: {
    id: number
    source: TranscriptSource
    t0: number
    t1: number
    text: string
    wall: string
  }) => void
  onStatus: (status: AssistantStatus) => void
}

const listener: SidecarEvents = {
  onSegment: (seg) => publishTranscript({ ...seg, campaign: getActiveSession()?.campaign ?? campaign ?? '', session_id: getActiveSession()?.id ?? null, ts: seg.wall }),
  onStatus: (st) => broadcastAssistant('assistant:status', st)
}

let proc: ChildProcess | null = null
let stopping = false
let restartAttempts = 0
let restartTimer: ReturnType<typeof setTimeout> | null = null
let campaign: string | null = null
/** recent sys segments for echo dedup of the mic channel (audio-time window) */
const recentSys: { text: string; t1: number }[] = []

const status: AssistantStatus = {
  state: 'off',
  sources: { mic: 'off', sys: 'off' },
  startedAt: null
}

function pushStatus(): void {
  listener.onStatus({ ...status, sources: { ...status.sources } })
}

export function assistantRunning(): boolean {
  return proc !== null
}

export function assistantStatus(): AssistantStatus {
  return { ...status, sources: { ...status.sources } }
}

function sidecarScriptPath(): string {
  // appPath differs per launch style: project root with electron-vite dev,
  // out/main with a direct `electron out/main/index.js` — walk upwards until
  // the assistant dir is found. Packaged builds will need extraResources (phase 4).
  const start = app.getAppPath()
  for (let depth = 0; depth < 5; depth++) {
    const prefix = depth === 0 ? start : join(start, ...Array<string>(depth).fill('..'))
    const candidate = join(prefix, 'assistant', 'stt_sidecar.py')
    if (existsSync(candidate)) return candidate
  }
  return join(start, 'assistant', 'stt_sidecar.py')
}

export function startAssistant(campaignId: string): { ok: boolean; error?: string } {
  if (proc) return { ok: true } // already running — idempotent
  campaign = campaignId
  restartAttempts = 0
  stopping = false
  return spawnSidecar()
}

function spawnSidecar(): { ok: boolean; error?: string } {
  const cfg = getSettings().assistant
  const script = sidecarScriptPath()
  if (!existsSync(cfg.pythonPath)) {
    status.state = 'error'
    status.error = `python nenalezen: ${cfg.pythonPath} — spusť assistant/setup.sh`
    pushStatus()
    return { ok: false, error: status.error }
  }
  if (!existsSync(script)) {
    status.state = 'error'
    status.error = `sidecar script nenalezen: ${script}`
    pushStatus()
    return { ok: false, error: status.error }
  }
  if (!existsSync(join(cfg.modelDir, 'encoder.int8.onnx'))) {
    status.state = 'error'
    status.error = `model nenalezen v ${cfg.modelDir} — spusť assistant/setup.sh`
    pushStatus()
    return { ok: false, error: status.error }
  }

  status.state = 'starting'
  status.error = undefined
  status.startedAt = new Date().toISOString()
  pushStatus()

  const args = [
    script,
    '--model-dir', cfg.modelDir,
    '--vad-model', cfg.vadModel,
    '--mic-device', cfg.micDevice,
    '--sys-device', cfg.sysDevice,
    '--threads', '4'
  ]
  let child: ChildProcess
  try {
    child = spawn(cfg.pythonPath, args, {
      stdio: ['pipe', 'pipe', 'pipe']
    })
  } catch (err) {
    status.state = 'error'
    status.error = `spawn selhal: ${err}`
    pushStatus()
    return { ok: false, error: status.error }
  }
  proc = child

  let buffer = ''
  child.stdout?.setEncoding('utf-8')
  child.stdout?.on('data', (chunk: string) => {
    buffer += chunk
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() ?? ''
    for (const line of lines) handleLine(line)
  })
  child.stderr?.setEncoding('utf-8')
  child.stderr?.on('data', (chunk: string) => {
    for (const line of chunk.split(/\r?\n/)) {
      if (line.trim()) console.log('[stt-sidecar]', line.slice(0, 300))
    }
  })
  child.on('error', (err) => {
    status.state = 'error'
    status.error = `sidecar error: ${err.message}`
    pushStatus()
  })
  child.on('exit', (code) => {
    const wasStopping = stopping
    proc = null
    status.sources = { mic: 'off', sys: 'off' }
    if (wasStopping) {
      status.state = 'off'
      status.error = undefined
      pushStatus()
      return
    }
    // unexpected exit — restart with backoff, bounded
    restartAttempts += 1
    if (restartAttempts <= 3) {
      status.state = 'starting'
      status.error = `sidecar spadl (kód ${code}), restart ${restartAttempts}/3…`
      pushStatus()
      restartTimer = setTimeout(() => {
        if (!stopping && campaign) spawnSidecar()
      }, 1500 * restartAttempts)
    } else {
      status.state = 'error'
      status.error = `sidecar opakovaně padá (kód ${code}) — zkontroluj nastavení`
      pushStatus()
    }
  })
  return { ok: true }
}

function handleLine(line: string): void {
  if (!line.trim()) return
  let msg: Record<string, unknown>
  try {
    msg = JSON.parse(line) as Record<string, unknown>
  } catch {
    console.log('[stt-sidecar] non-json output:', line.slice(0, 200))
    return
  }
  if (msg.type === 'status') {
    if (msg.state === 'ready') {
      status.state = 'ready'
      status.error = undefined
      restartAttempts = 0
    } else if (msg.state === 'error') {
      status.state = 'error'
      status.error = String(msg.error ?? 'neznámá chyba sidecaru')
    }
    pushStatus()
    return
  }
  if (msg.type === 'source') {
    const src = msg.source === 'mic' ? 'mic' : 'sys'
    const state = msg.state === 'up' || msg.state === 'down' || msg.state === 'off' ? msg.state : 'down'
    status.sources[src] = state
    if (typeof msg.warn === 'string' && msg.warn) {
      status.sourceWarnings = { ...(status.sourceWarnings ?? {}), [src]: msg.warn }
    } else if (status.sourceWarnings && (state !== 'up' || msg.warn === '')) {
      delete status.sourceWarnings[src]
    }
    pushStatus()
    return
  }
  if (msg.type === 'segment') {
    let text = String(msg.text ?? '').trim()
    if (!text) return
    const session = getActiveSession()
    const camp = session?.campaign ?? campaign
    if (!camp) return
    const source: TranscriptSource = msg.source === 'mic' ? 'mic' : 'sys'
    const t0 = Number(msg.t0) || 0
    const t1 = Number(msg.t1) || 0
    const wall = String(msg.wall ?? '')

    // language-flip filter: on degraded acoustics the multilingual ASR
    // hallucinates whole segments in polish/russian — never valid czech output
    if (source === 'mic' && looksLikeNonCzechGarbage(text)) {
      console.log('[stt-sidecar] dropping non-czech mic garbage:', text.slice(0, 80))
      return
    }

    // echo dedup: the mic acoustically hears what the sys channel already
    // transcribed digitally — drop the strictly worse copy (generous time
    // window; the two capture clocks can skew by a second or two)
    if (source === 'mic') {
      const windowed = recentSys.filter((s) => Math.abs(s.t1 - t1) <= 10).map((s) => s.text)
      if (windowed.length > 0 && isEchoDuplicate(text, windowed, foldText)) return
    } else {
      recentSys.push({ text, t1 })
      if (recentSys.length > 30) recentSys.splice(0, recentSys.length - 30)
    }

    // entity-aware correction: fix ASR-mangled proper nouns against the
    // campaign's entities/aliases; recurring mishearings seed the exact map
    try {
      const entities = buildEntityIndex(
        listEntities(camp).map((e) => ({ name: e.name, aliases: e.aliases })),
        foldText
      )
      if (entities.length > 0) {
        const mapRows = listTranscriptCorrections(camp)
        const result = correctTranscriptText(
          text,
          entities,
          mapRows.map((r) => ({ mishearingFold: r.mishearing_fold, canonical: r.canonical })),
          foldText
        )
        if (result.hits.length > 0) {
          text = result.text
          for (const hit of result.hits) {
            if (!hit.fromMap) {
              upsertTranscriptCorrection(camp, foldText(hit.original.replace(/^[\p{P}]+|[\p{P}]+$/gu, '')), hit.entity, 'auto')
            }
          }
        }
      }
    } catch (err) {
      console.log('[stt-sidecar] correction failed (continuing raw):', err)
    }

    try {
      const id = insertTranscriptSegment({
        session_id: session?.id ?? null,
        campaign: camp,
        source,
        t0,
        t1,
        text,
        wall
      })
      listener.onSegment({ id, source, t0, t1, text, wall })
    } catch (err) {
      console.log('[stt-sidecar] segment insert failed:', err)
    }
  }
}

export function stopAssistant(): void {
  stopping = true
  if (restartTimer) {
    clearTimeout(restartTimer)
    restartTimer = null
  }
  if (proc) {
    try {
      // closing stdin signals graceful shutdown; SIGTERM as backup
      proc.stdin?.end()
      proc.kill('SIGTERM')
    } catch {
      /* already dead */
    }
    const p = proc
    setTimeout(() => {
      if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL')
    }, 3000)
  } else {
    status.state = 'off'
    status.error = undefined
    status.sources = { mic: 'off', sys: 'off' }
  }
}

/** verify the python/model/audio prerequisites — surfaced in Settings as a health check */
export function assistantHealthCheck(): { label: string; ok: boolean; detail: string }[] {
  const cfg = getSettings().assistant
  const items: { label: string; ok: boolean; detail: string }[] = []

  const pythonOk = existsSync(cfg.pythonPath)
  items.push({
    label: 'Python sidecar (venv)',
    ok: pythonOk,
    detail: pythonOk ? cfg.pythonPath : `nenalezen: ${cfg.pythonPath} — spusť assistant/setup.sh`
  })

  const script = sidecarScriptPath()
  const scriptOk = existsSync(script)
  items.push({
    label: 'Sidecar script',
    ok: scriptOk,
    detail: scriptOk ? script : 'assistant/stt_sidecar.py nenalezen'
  })

  const modelFiles = ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']
  const missing = modelFiles.filter((f) => !existsSync(join(cfg.modelDir, f)))
  items.push({
    label: 'Parakeet model (int8)',
    ok: missing.length === 0,
    detail:
      missing.length === 0
        ? cfg.modelDir
        : `chybí ${missing.join(', ')} v ${cfg.modelDir} — spusť assistant/setup.sh`
  })

  const vadOk = existsSync(cfg.vadModel)
  items.push({
    label: 'Silero VAD model',
    ok: vadOk,
    detail: vadOk ? cfg.vadModel : `nenalezen: ${cfg.vadModel} — spusť assistant/setup.sh`
  })

  const parec = process.platform === 'win32'
    ? spawnSync(cfg.pythonPath, ['-c', 'import soundcard'], { encoding: 'utf-8', timeout: 10000 })
    : spawnSync('which', ['parec'], { encoding: 'utf-8' })
  const parecOk = parec.status === 0
  items.push({
    label: process.platform === 'win32' ? 'WASAPI capture' : 'parec (PipeWire capture)',
    ok: parecOk,
    detail: parecOk ? 'ok' : process.platform === 'win32' ? 'SoundCard import selhal' : 'nenalezen — nainstaluj pipewire-utils'
  })

  // python deps sanity: can the venv import onnxruntime?
  if (pythonOk) {
    const probe = spawnSync(cfg.pythonPath, ['-c', 'import sherpa_onnx, numpy'], {
      encoding: 'utf-8',
      timeout: 10000
    })
    items.push({
      label: 'Python závislosti (sherpa-onnx)',
      ok: probe.status === 0,
      detail: probe.status === 0 ? 'ok' : `import selhal — spusť assistant/setup.sh`
    })
  }

  return items
}

/** app shutdown hook — kill the sidecar without restart logic */
export function disposeAssistant(): void {
  stopAssistant()
}
