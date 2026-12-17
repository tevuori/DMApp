import { _electron as electron, expect } from '@playwright/test'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const root = await mkdtemp(join(tmpdir(), 'dmapp-copilot-auto-gpu-'))
const userData = join(root, 'user-data')
const workspace = join(root, 'workspace')
await mkdir(userData)
await mkdir(workspace)
await mkdir(join(workspace, 'test'))
await writeFile(join(workspace, 'test', 'session.md'), '# U Stříbrné lišky\nHostinský Mirek je bývalý hraničář. Ztratil mapu staré věže a nechce, aby hráči věděli o jeho strachu ze sklepa. Družina mu slíbila pomoci.\n\n## Sklep\nVe sklepě je prsten s liškou a zavřená truhla. Prsten je rodinná památka, nemá známé magické schopnosti.\n')
await writeFile(join(workspace, 'test', 'rules.md'), '# Concentration — koncentrace\nPokud sesíláš jiné kouzlo vyžadující koncentraci, tvoje koncentrace na předchozí kouzlo končí.\n\n# Opportunity attack\nPři dobrovolném opuštění dosahu nepřítele může nepřítel použít reakci na příležitostný útok. Akce Disengage tomu brání.\n')
const fakeAsr = join(root, 'fake-asr.cjs')
const asrInput = join(root, 'segments.json')
await writeFile(asrInput, '[]')
await writeFile(join(root, 'encoder.int8.onnx'), '')
await writeFile(fakeAsr, `#!/usr/bin/env node\nconst fs = require('node:fs'); let cursor = 0; console.log(JSON.stringify({type:'status',state:'ready'})); setInterval(() => { const rows = JSON.parse(fs.readFileSync(${JSON.stringify(asrInput)},'utf8')); while(cursor < rows.length) console.log(JSON.stringify({type:'segment',source:'sys',t0:cursor,t1:++cursor,text:rows[cursor-1],wall:new Date().toISOString()})); }, 50); process.stdin.resume(); process.stdin.on('end', () => process.exit(0));\n`, { mode: 0o755 })
await writeFile(join(userData, 'settings.json'), JSON.stringify({ workspaceRoot: workspace, assistant: {
  pythonPath: fakeAsr, modelDir: root, autoStartWithSession: true, continuousEnabled: true, tickBaseUrl: '', tickModel: 'local', memoryTickInterval: 100,
  listeningProfile: 'table', copilotMode: 'local', serverPath: join(homedir(), '.local/share/dmapp/llama/llama-server'),
  modelPath: process.env.DMAPP_GPU_MODEL || join(homedir(), '.local/share/dmapp/models/Qwen3-4B-Instruct-2507-Q4_K_M.gguf'), contextTokens: 4096, cpuMode: false
} }))
const env = { ...process.env, DMAPP_TEST_USER_DATA: userData }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function waitValue(read, started, timeout = 10000) {
  while (Date.now() - started < timeout) {
    const value = await read()
    if (value) return { value, ms: Date.now() - started }
    await sleep(20)
  }
  return null
}
let app
try {
  app = await electron.launch({ args: [resolve('out/main/index.js')], env })
  const main = await app.firstWindow()
  await main.waitForFunction(() => !!window.api)
  console.log('runtime start', await main.evaluate(() => window.api.copilotRuntimeStart()))
  await expect.poll(() => main.evaluate(async () => (await window.api.copilotRuntimeStatus()).running), { timeout: 120000 }).toBe(true)
  const pc = await main.evaluate(() => window.api.addPc({ campaign: 'test', name: 'Kade', player: '', className: 'Fighter', level: 9, ac: 16, maxHp: 80, hp: 80, dexMod: 2, dataJson: '{}', percBonus: 0, insBonus: 0, invBonus: 0, languages: '', conditions: '[]', notes: '' }))
  assert.equal(pc.ok, true, JSON.stringify(pc))
  assert.equal((await main.evaluate(pcId => window.api.addPcItem(pcId, 'Longsword', '1× · 3 lb', false), pc.id)).ok, true)
  const session = await main.evaluate(() => window.api.startSession('test', 'test/session.md', 'Auto GPU test'))
  assert.equal(session.ok, true)
  await main.evaluate(() => window.api.copilotOpen('test', 'test/session.md'))
  await expect.poll(() => main.evaluate(async () => (await window.api.assistantStatus()).state), { timeout: 10000 }).toBe('ready')
  const rows = []
  const emit = async text => { rows.push(text); await writeFile(asrInput, JSON.stringify(rows)) }
  const snapshot = () => main.evaluate(() => window.api.copilotSnapshot())
  const observations = []
  const cases = [
    ['direct-npc', 'Asistente, jak by mohl hostinský Mirek reagovat, když ho hráči pozvou do sklepa?', true],
    ['ordinary-npc-noise', 'NPC v pozadí jen vynáší talíře, hráči si povídají o počasí a nic důležitého se neděje.', false],
    ['scene-transition-noise', 'Vstupujeme do hospody a nic zvláštního se neděje.', false],
    ['combat-action', 'Zahajujeme souboj, utočím na strážného a potom z jeho dosahu odcházím.', true],
    ['rules-question', 'Můžu držet koncentraci na dvou kouzlech, když obě vyžadují koncentraci?', true],
    ['inventory-longsword', 'Asistente, Long Sword máš ho?', true]
  ]
  const wanted = process.env.DMAPP_AUTO_REPLAY?.split(',').map(v => v.trim()).filter(Boolean)
  for (const [name, text, expectCard] of (wanted?.length ? cases.filter(([name]) => wanted.includes(name)) : cases)) {
    const beforeCards = (await snapshot()).cards.length
    const beforeMetrics = (await snapshot()).metrics.length
    const started = Date.now()
    await emit(text)
    let draftMs = null
    let cardMs = null
    let metricMs = null
    let final = await snapshot()
    const waitBudget = expectCard ? 12000 : 1600
    while (Date.now() - started < waitBudget) {
      final = await snapshot()
      if (draftMs === null && final.draft) draftMs = Date.now() - started
      if (cardMs === null && final.cards.length > beforeCards) cardMs = Date.now() - started
      if (metricMs === null && final.metrics.length > beforeMetrics) metricMs = Date.now() - started
      if ((cardMs !== null || (metricMs !== null && !final.busy)) && metricMs !== null) break
      await sleep(20)
    }
    final = await snapshot()
    const metric = final.metrics.length > beforeMetrics ? final.metrics.at(-1) : null
    const created = final.cards.length > beforeCards ? final.cards.at(-1) : null
    observations.push({
      name, text, expectCard,
      transcriptToDraftMs: draftMs,
      transcriptToCardMs: cardMs,
      scanCompleted: metricMs !== null,
      cardCreated: !!created,
      card: created?.content ?? null,
      evidence: created?.metadata_json ? JSON.parse(created.metadata_json).evidence : null,
      metric
    })
    await sleep(250)
  }
  await writeFile(join(root, 'auto-benchmark.json'), JSON.stringify({ report: join(root, 'auto-benchmark.json'), observations }, null, 2))
  console.log(JSON.stringify({ report: join(root, 'auto-benchmark.json'), observations }, null, 2))
  if (!wanted?.length) {
    const byName = Object.fromEntries(observations.map(observation => [observation.name, observation]))
    assert.ok(byName['direct-npc'].cardCreated, 'direct assistant question must produce a card')
    assert.match(byName['direct-npc'].card ?? '', /sklep|strach|mapu/, 'direct NPC answer must use the concrete motivation, not only a biography')
    assert.ok(byName['direct-npc'].transcriptToDraftMs !== null || (byName['direct-npc'].transcriptToCardMs !== null && byName['direct-npc'].transcriptToCardMs < 500), 'direct advice must stream an early draft or return a deterministic card immediately')
    assert.equal(byName['ordinary-npc-noise'].cardCreated, false, 'ordinary noise must not create a card')
    assert.equal(byName['ordinary-npc-noise'].scanCompleted, false, 'ordinary noise must not trigger a scan')
    assert.equal(byName['scene-transition-noise'].cardCreated, false, 'scene transition without a need must not create a card')
    assert.ok(byName['combat-action'].card?.includes('příležitostný útok'), 'combat must use the exact opportunity-attack rule')
    assert.equal(byName['combat-action'].evidence, 'source')
    assert.ok(byName['rules-question'].card?.includes('koncentrace na předchozí kouzlo končí'), 'rules must use the exact concentration sentence')
    assert.equal(byName['rules-question'].evidence, 'source')
    assert.match(byName['inventory-longsword'].card ?? '', /Kade má Longsword/)
    assert.equal(byName['inventory-longsword'].evidence, 'source')
  }
  await main.evaluate(() => window.api.copilotRuntimeStop())
} finally { await app?.close() }
