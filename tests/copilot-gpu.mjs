import { _electron as electron, expect } from '@playwright/test'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const root = await mkdtemp(join(tmpdir(), 'dmapp-copilot-gpu-'))
const userData = join(root, 'user-data')
const workspace = join(root, 'workspace')
await mkdir(userData)
await mkdir(workspace)
await mkdir(join(workspace, 'test'))
await writeFile(join(workspace, 'test', 'session.md'), '# U Stříbrné lišky\nHostinský Mirek je bývalý hraničář. Ztratil mapu staré věže a nechce, aby hráči věděli o jeho strachu ze sklepa. Družina mu slíbila pomoci.\n\n## Sklep\nVe sklepě je prsten s liškou a zavřená truhla. Prsten je rodinná památka, nemá známé magické schopnosti.\n')
await writeFile(join(workspace, 'test', 'rules.md'), '# Concentration — koncentrace\nPokud sesíláš jiné kouzlo vyžadující koncentraci, tvoje koncentrace na předchozí kouzlo končí.\n\n# Opportunity attack\nPři dobrovolném opuštění dosahu nepřítele může nepřítel použít reakci na příležitostný útok. Akce Disengage tomu brání.\n')
await writeFile(join(userData, 'settings.json'), JSON.stringify({ workspaceRoot: workspace, assistant: {
  autoStartWithSession: false, continuousEnabled: false, tickBaseUrl: '', tickModel: 'local', listeningProfile: 'table', copilotMode: 'local',
  serverPath: join(homedir(), '.local/share/dmapp/llama/llama-server'), modelPath: process.env.DMAPP_GPU_MODEL || join(homedir(), '.local/share/dmapp/models/Qwen3-4B-Instruct-2507-Q4_K_M.gguf'), contextTokens: 4096, cpuMode: false
} }))
const env = { ...process.env, DMAPP_TEST_USER_DATA: userData }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
let app
try {
  app = await electron.launch({ args: [resolve('out/main/index.js')], env })
  const main = await app.firstWindow()
  await main.waitForFunction(() => !!window.api)
  await main.evaluate(() => window.api.copilotOpen('test', 'test/session.md'))
  await main.evaluate(() => window.api.copilotRefreshIndex())
  const before = Date.now()
  console.log('GPU test user data', await app.evaluate(({ app }) => app.getPath('userData')))
  console.log('GPU test profile', await main.evaluate(async () => { const s = (await window.api.getSettings()).assistant; return { endpoint: s.tickBaseUrl, modelPath: s.modelPath, mode: s.copilotMode } }))
  console.log('GPU runtime start', await main.evaluate(() => window.api.copilotRuntimeStart()))
  await expect.poll(() => main.evaluate(async () => (await window.api.copilotRuntimeStatus()).running), { timeout: 120000 }).toBe(true)
  const runtime = await main.evaluate(() => window.api.copilotRuntimeStatus())
  assert.ok(runtime.gpuOffload, `GPU offload must be confirmed: ${JSON.stringify(runtime)}`)
  const readyMs = Date.now() - before
  const replay = [
    ['npc', 'Jak může Mirek reagovat na žádost o mapu? Nabídni jednu krátkou repliku.'],
    ['npc', 'Mirek se bojí sklepa. Jak může reagovat, když ho hráči pozvou dolů?'],
    ['item', 'Co víme o prstenu s liškou? Nevymýšlej mu magické vlastnosti.'],
    ['hook', 'Navrhni jeden nenásilný hook navazující na Mirkův slib a starou věž.'],
    ['rules', 'Můžu držet koncentraci na dvou kouzlech, když obě vyžadují koncentraci?'],
    ['combat', 'Postava dobrovolně odchází z dosahu nepřítele. Připomeň pravidlo opportunity attack.'],
    ['now', 'Hráči se zasekli u zavřené truhly ve sklepě. Dej jednu krátkou radu pro DMa.']
  ]
  const wanted = process.env.DMAPP_GPU_REPLAY?.split(',').map(v => v.trim()).filter(Boolean)
  const selected = wanted?.length ? replay.filter(([category]) => wanted.includes(category)) : replay
  const results = []
  for (const [category, question] of selected) {
    const result = await main.evaluate(({ question, category }) => window.api.copilotRequest(question, category), { question, category })
    const snapshot = await main.evaluate(() => window.api.copilotSnapshot())
    const metric = snapshot.metrics.at(-1)
    results.push({ category, ...result, metric, card: snapshot.cards.at(-1)?.content, metadata: snapshot.cards.at(-1)?.metadata_json })
    assert.ok(result.ok, JSON.stringify(results.at(-1)))
    assert.ok(snapshot.cards.length > 0)
  }
  const times = results.map(r => r.metric.firstCardMs).filter(t => t !== null).sort((a,b) => a-b)
  const textTimes = results.map(r => r.metric.firstTextMs).filter(t => t !== null).sort((a,b) => a-b)
  const after = await main.evaluate(() => window.api.copilotRuntimeStatus())
  const report = { model: runtime.model, readyMs, gpuBefore: runtime.gpu, gpuAfter: after.gpu, gpuOffload: after.gpuOffload, p50FirstTextMs: textTimes[Math.floor(textTimes.length / 2)], p50FirstCardMs: times[Math.floor(times.length / 2)], p95FirstCardMs: times[Math.ceil(times.length * .95)-1], results }
  await writeFile(join(root, 'benchmark.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ report: join(root, 'benchmark.json'), ...report }, null, 2))
  await main.evaluate(() => window.api.copilotRuntimeStop())
} finally { await app?.close() }
