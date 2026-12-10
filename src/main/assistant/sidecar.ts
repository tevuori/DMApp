import { app } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import { getSettings } from '../settings'
import { getActiveSession, insertTranscriptSegment } from '../db'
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
  onSegment: (seg) => getWindow()?.webContents.send('assistant:segment', seg),
  onStatus: (st) => getWindow()?.webContents.send('assistant:status', st)
}

let proc: ChildProcess | null = null
let stopping = false
let restartAttempts = 0
let restartTimer: ReturnType<typeof setTimeout> | null = null
let campaign: string | null = null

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
    '--threads', '2'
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
    pushStatus()
    return
  }
  if (msg.type === 'segment') {
    const text = String(msg.text ?? '').trim()
    if (!text) return
    const session = getActiveSession()
    const camp = session?.campaign ?? campaign
    if (!camp) return
    try {
      const id = insertTranscriptSegment({
        session_id: session?.id ?? null,
        campaign: camp,
        source: msg.source === 'mic' ? 'mic' : 'sys',
        t0: Number(msg.t0) || 0,
        t1: Number(msg.t1) || 0,
        text,
        wall: String(msg.wall ?? '')
      })
      listener.onSegment({
        id,
        source: msg.source === 'mic' ? 'mic' : 'sys',
        t0: Number(msg.t0) || 0,
        t1: Number(msg.t1) || 0,
        text,
        wall: String(msg.wall ?? '')
      })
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
      if (p.exitCode === null && !p.killed) p.kill('SIGKILL')
    }, 3000)
  } else {
    status.state = 'off'
    status.error = undefined
    status.sources = { mic: 'off', sys: 'off' }
  }
}

/** app shutdown hook — kill the sidecar without restart logic */
export function disposeAssistant(): void {
  stopAssistant()
}
