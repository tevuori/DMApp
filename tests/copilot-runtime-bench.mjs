import { spawn, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { homedir, freemem } from 'node:os'
import { join } from 'node:path'

const base = join(homedir(), '.local/share/dmapp')
const variants = [[], ['--threads', '4', '--threads-batch', '4', '--flash-attn', 'on'], ['--threads', '1', '--threads-batch', '4', '--flash-attn', 'on']]
for (const flags of variants) {
  const key = randomBytes(32).toString('hex')
  let log = ''
  const child = spawn(join(base, 'llama/llama-server'), ['--model', join(base, 'models/Qwen3-4B-Instruct-2507-Q4_K_M.gguf'), '--host', '127.0.0.1', '--port', '18183', '--ctx-size', '4096', '--parallel', '1', '--n-gpu-layers', '99', '--alias', 'local', '--api-key', key, '--no-webui', '--perf', '--log-verbosity', '4', ...flags], { stdio: ['ignore', 'pipe', 'pipe'] })
  for (const stream of [child.stdout, child.stderr]) stream.on('data', c => { log = (log + c).slice(-200000) })
  try {
    let ready = false
    for (let i = 0; i < 240; i++) {
      if (child.exitCode !== null) throw new Error(log.replaceAll(key, '[redacted]'))
      try { ready = (await fetch('http://127.0.0.1:18183/health')).ok } catch {}
      if (ready) break
      await new Promise(r => setTimeout(r, 250))
    }
    if (!ready) throw new Error('Runtime did not become ready')
    const started = performance.now()
    let first = 0
    let text = ''
    const response = await fetch('http://127.0.0.1:18183/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify({ model: 'local', stream: true, stream_options: { include_usage: true }, max_tokens: 64, messages: [{ role: 'system', content: 'Jsi stručný český DM kopilot. Odpověz česky, pouze jednou větou.' }, { role: 'user', content: 'Co udělá hostinský, když najde ve sklepě zloděje?' }] }) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const decoder = new TextDecoder()
    for await (const bytes of response.body) { if (!first) first = performance.now() - started; text += decoder.decode(bytes, { stream: true }) }
    console.log(JSON.stringify({ flags, firstMs: first, totalMs: performance.now() - started, freeRamMiB: Math.round(freemem()/1048576), gpu: execFileSync('nvidia-smi', ['--query-gpu=clocks.gr,clocks.mem,power.draw,power.limit,temperature.gpu,utilization.gpu,utilization.memory', '--format=csv,noheader']).toString().trim(), text, diagnostics: log.split('\n').filter(l => /offload|CUDA|buffer size|eval time|tokens per second/.test(l)).map(l => l.replaceAll(key, '[redacted]')) }, null, 2))
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.exitCode !== null ? resolve() : child.once('exit', resolve))
  }
}
