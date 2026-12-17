import { spawn, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

const args = process.argv.slice(2)
const value = (name, fallback = '') => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : fallback
}
const base = join(homedir(), '.local/share/dmapp')
const model = value('model', join(base, 'models/Qwen3-4B-Instruct-2507-Q4_K_M.gguf'))
const port = Number(value('port', '18184'))
const useSchema = args.includes('--schema')
const noThinking = args.includes('--no-thinking')
const key = randomBytes(32).toString('hex')
let log = ''
const launchArgs = ['--model', model, '--host', '127.0.0.1', '--port', String(port), '--ctx-size', '4096', '--parallel', '1', '--n-gpu-layers', '99', '--alias', 'local', '--no-webui']
if (value('draft')) launchArgs.push('--model-draft', value('draft'), '--n-gpu-layers-draft', '99', '--spec-type', 'draft-simple')
const child = spawn(join(base, 'llama/llama-server'), launchArgs, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LLAMA_API_KEY: key } })
for (const stream of [child.stdout, child.stderr]) stream.on('data', c => { log = (log + c).slice(-160000) })
try {
  let ready = false
  const loadStarted = performance.now()
  for (let i = 0; i < 240; i++) {
    if (child.exitCode !== null) throw new Error(log.replaceAll(key, '[redacted]'))
    try { ready = (await fetch(`http://127.0.0.1:${port}/health`)).ok } catch {}
    if (ready) break
    await new Promise(r => setTimeout(r, 250))
  }
  if (!ready) throw new Error('runtime did not become ready')
  const loadMs = performance.now() - loadStarted
  const schema = {
    type: 'object',
    properties: {
      c: { type: 'string', minLength: 1, maxLength: 220 },
      k: { type: 'string', enum: ['now', 'npc', 'hook', 'item', 'rules', 'combat', 'readaloud'] },
      e: { type: 'string', enum: ['source', 'uncertain', 'idea'] },
      s: { type: 'array', items: { type: 'string', enum: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'] }, maxItems: 3 }
    },
    required: ['c', 'k', 'e', 's'],
    additionalProperties: false
  }
  const compact = args.includes('--compact')
  const plain = args.includes('--plain')
  const grammar = String.raw`root ::= content "\t" category "\t" evidence "\t" source-list
content ::= [^\t\n]+
category ::= "now" | "npc" | "hook" | "item" | "rules" | "combat" | "readaloud"
evidence ::= "source" | "uncertain" | "idea"
source-list ::= | source | source "," source | source "," source "," source
source ::= "S1" | "S2" | "S3" | "S4" | "S5" | "S6" | "S7"`
  const formatInstruction = compact
    ? 'Jsi tichý DM kopilot české D&D 5e 2024 hry. Piš přirozeně česky. Odpověď je jediná konkrétní věta do 18 slov. Vrať přesně jeden řádek: užitečná věta TAB kategorie TAB evidence TAB zdroje. Kategorie je now|npc|hook|item|rules|combat|readaloud, evidence source|uncertain|idea, zdroje jsou čárkou oddělená ID S1 až S7 nebo prázdné. Bez markdownu.'
    : plain
      ? 'Jsi tichý DM kopilot české D&D 5e 2024 hry. Piš přirozeně česky. Vrať pouze jedinou konkrétní větu do 18 slov, která přímo odpovídá požadavku. Bez úvodu, markdownu, vysvětlování, JSONu a druhé věty.'
      : 'Jsi tichý DM kopilot české D&D 5e 2024 hry. Piš přirozeně česky. Odpověď je jediná konkrétní věta do 25 slov. Vrať pouze NDJSON: {"c":"jedna užitečná věta","k":"now|npc|hook|item|rules|combat|readaloud","e":"source|uncertain|idea","s":["S1"]}. Nejvýše 1 karta. Začni polem c. source = doloženo přiloženou pasáží, idea = nový nápad, uncertain = nejistota.'
  const body = {
    model: 'local', stream: true, stream_options: { include_usage: true }, max_tokens: 110, temperature: 0.2, ...(args.includes('--no-stop') ? {} : { stop: ['\n'] }),
    messages: [
      { role: 'system', content: formatInstruction },
      { role: 'user', content: 'PODKLADY:\n[S1] test/session.md:1\nHostinský Mirek je bývalý hraničář. Ztratil mapu staré věže a nechce, aby hráči věděli o jeho strachu ze sklepa. Ve sklepě je prsten s liškou; je to rodinná památka bez známé magie.\n\nPOŽADAVEK: Co víme o prstenu s liškou? Nevymýšlej mu magické vlastnosti. Kategorie: item.' }
    ],
    ...(useSchema ? { response_format: { type: 'json_schema', json_schema: { name: 'copilot_card', strict: true, schema } } } : {}),
    ...(compact ? { grammar } : {}),
    ...(noThinking ? { chat_template_kwargs: { enable_thinking: false }, reasoning_effort: 'none' } : {})
  }
  const started = performance.now()
  let first = 0
  let firstUseful = 0
  let text = ''
  const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body) })
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`)
  const decoder = new TextDecoder()
  let usage = null
  let buffer = ''
  for await (const bytes of response.body) {
    if (!first) first = performance.now() - started
    buffer += decoder.decode(bytes, { stream: true })
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.startsWith('data:') || line.includes('[DONE]')) continue
      const event = JSON.parse(line.slice(5))
      if (event.usage) usage = event.usage
      const token = event.choices?.[0]?.delta?.content
      if (token) {
        text += token
        const match = compact || plain ? text.split('\t')[0].trim().length >= 8 : text.match(/"(?:content|c)"\s*:\s*"([^"\\]{2})/)
        if (!firstUseful && match) firstUseful = performance.now() - started
      }
    }
  }
  console.log(JSON.stringify({ model, schema: useSchema, noThinking, loadMs, firstTokenMs: first, firstUsefulMs: firstUseful, totalMs: performance.now() - started, usage, text, gpu: execFileSync('nvidia-smi', ['--query-gpu=memory.used,utilization.gpu,temperature.gpu,power.draw,clocks.gr,clocks.mem,clocks_event_reasons.active', '--format=csv,noheader']).toString().trim(), diagnostics: log.split('\n').filter(l => /offload|CUDA|eval time|tokens per second|grammar|schema|error|wrong/i.test(l)).map(l => l.replaceAll(key, '[redacted]')).slice(-24) }, null, 2))
} finally {
  child.kill('SIGTERM')
  await new Promise(resolve => child.exitCode !== null ? resolve() : child.once('exit', resolve))
}
