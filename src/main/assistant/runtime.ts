import { spawn, execFile, type ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { freemem, totalmem } from 'os'
import { promisify } from 'util'
import { getSettings } from '../settings'
import { copilotEndpoint } from './service'
import { createRuntimeCredential, clearRuntimeCredential } from './localAuth'

const execute = promisify(execFile)
let owned: ChildProcess | null = null
let log = ''
let offloadConfirmed = false
let error: string | null = null
export interface RuntimeStatus {
  running: boolean
  owned: boolean
  model: string
  gpu: string
  freeRamMiB: number
  totalRamMiB: number
  gpuOffload: boolean
  cpuMode: boolean
  error: string | null
  log: string
}
export async function runtimeStatus(): Promise<RuntimeStatus> {
  const cfg = getSettings().assistant
  let gpu = 'NVIDIA GPU není dostupné.'
  try {
    const result = await execute('nvidia-smi', ['--query-gpu=name,memory.total,memory.used,utilization.gpu,temperature.gpu,power.draw,clocks.gr,clocks.mem,clocks_event_reasons.active', '--format=csv,noheader'], { timeout: 3000 })
    gpu = result.stdout.trim()
    if (owned?.pid) {
      const allocations = await execute('nvidia-smi', ['--query-compute-apps=pid,used_gpu_memory', '--format=csv,noheader,nounits'], { timeout: 3000 })
      offloadConfirmed ||= allocations.stdout.split('\n').some(row => {
        const [pid, memory] = row.split(',').map(value => Number(value.trim()))
        return pid === owned?.pid && memory > 256
      })
    }
  } catch {}
  let running = false
  try {
    const endpoint = copilotEndpoint()
    const response = await fetch(`${endpoint.baseUrl.replace(/\/v1\/?$/, '')}/health`, { signal: AbortSignal.timeout(1200), redirect: 'error', headers: endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {} })
    running = response.ok
  } catch {}
  if (running && owned && !cfg.cpuMode && !offloadConfirmed) {
    error = 'Server se spustil bez potvrzeného GPU offloadu. Zastaven místo skrytého pomalého CPU fallbacku.'
    stopLocalRuntime()
    running = false
  }
  return { running, owned: !!owned, model: cfg.modelPath ?? '', gpu,
    freeRamMiB: Math.round(freemem() / 1048576), totalRamMiB: Math.round(totalmem() / 1048576),
    gpuOffload: !!owned && offloadConfirmed,
    cpuMode: cfg.cpuMode === true, error, log: log.slice(-3500) }
}
export async function startLocalRuntime(): Promise<RuntimeStatus> {
  if (owned) return runtimeStatus()
  const cfg = getSettings().assistant
  if (cfg.copilotMode === 'cloud') throw new Error('Nejprve zvol lokální režim.')
  if (!cfg.serverPath || !existsSync(cfg.serverPath)) throw new Error('Chybí llama-server. Nastav cestu k CUDA sestavení nebo spusť instalační skript assistant/setup-llm.sh.')
  if (!cfg.modelPath || !existsSync(cfg.modelPath)) throw new Error('Chybí GGUF model. Nainstaluj model a nastav jeho cestu.')
  const status = await runtimeStatus()
  if (status.running) return status
  if (!cfg.cpuMode && status.gpu.startsWith('NVIDIA GPU není')) throw new Error('GPU není dostupné. Zapni GPU, nebo výslovně povol pomalý CPU režim.')
  const endpoint = new URL(copilotEndpoint().baseUrl)
  if (endpoint.hostname !== '127.0.0.1') throw new Error('Pro spravovaný runtime použij endpoint http://127.0.0.1:18181/v1.')
  error = null
  log = ''
  offloadConfirmed = false
  const apiKey = createRuntimeCredential()
  const child = spawn(cfg.serverPath, ['--model', cfg.modelPath, '--host', '127.0.0.1', '--port', endpoint.port || '18181', '--ctx-size', String(cfg.contextTokens ?? 4096), '--parallel', '1', '--n-gpu-layers', cfg.cpuMode ? '0' : '99', '--alias', cfg.tickModel || 'local', '--no-webui', '--log-verbosity', '4'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LLAMA_API_KEY: apiKey } })
  owned = child
  const record = (chunk: Buffer): void => {
    log = (log + chunk.toString()).replaceAll(apiKey, '[redacted]').slice(-24000)
    offloadConfirmed ||= /offloaded [1-9]\d*\/\d+ layers|offloaded [1-9]\d* layers/i.test(log)
  }
  child.stdout?.on('data', record)
  child.stderr?.on('data', record)
  child.once('error', e => { if (owned === child) { error = e.message; owned = null; clearRuntimeCredential() } })
  child.once('exit', code => { if (owned === child) { owned = null; clearRuntimeCredential(); if (code) error = `llama-server skončil s kódem ${code}.` } })
  return runtimeStatus()
}
export function stopLocalRuntime(): void {
  const child = owned
  owned = null
  clearRuntimeCredential()
  if (!child) return
  child.kill('SIGTERM')
  const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') }, 4000)
  timer.unref()
}
