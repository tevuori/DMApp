import { _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, writeFile, copyFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'

// E2E evaluation against a real copy of campaign c4. The harness only collects
// answers, evidence and validation diagnostics — evaluation is done externally.
const root = await mkdtemp(join(tmpdir(), 'dmapp-c4-e2e-'))
const userData = join(root, 'user-data')
const workspace = join(root, 'workspace')
await mkdir(userData)
await mkdir(workspace)
await mkdir(join(workspace, 'c4'))
const real = join(homedir(), 'Documents', 'DnD', 'c4')
for (const file of ['campaign.md', 'base_of_c4.md', 'mapa-analyza.md']) {
  await copyFile(join(real, file), join(workspace, 'c4', file))
}
await writeFile(join(userData, 'settings.json'), JSON.stringify({ workspaceRoot: workspace, assistant: {
  autoStartWithSession: false, continuousEnabled: false, tickBaseUrl: '', tickModel: 'local', listeningProfile: 'table', copilotMode: 'local',
  serverPath: join(homedir(), '.local/share/dmapp/llama/llama-server'), modelPath: process.env.DMAPP_GPU_MODEL || join(homedir(), '.local/share/dmapp/models/Qwen3-4B-Instruct-2507-Q4_K_M.gguf'), contextTokens: 4096, cpuMode: false
} }))
const env = { ...process.env, DMAPP_TEST_USER_DATA: userData }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL

const QUESTIONS = [
  // deterministic facts
  { q: 'má vaelor fireball?', note: 'spell possession yes' },
  { q: 'jaká kouzla má vaelor?', note: 'spell list' },
  { q: 'kolik dmg dává fireball?', note: 'SRD rule damage' },
  { q: 'kolik dmg bere longsword?', note: 'SRD weapon damage' },
  // lore extraction
  { q: 'co je cílem Vaelora?', note: 'npc motive' },
  { q: 'jaké jsou vazby královy kletby?', note: 'lore three bonds' },
  { q: 'co víme o králi Aendirovi?', note: 'lore king' },
  { q: 'death dog kolik má hp?', note: 'statblock hp' },
  // creative npc reaction
  { q: 'jak zareaguje Vaelor, když mu hráči ukážou amulet strážce?', note: 'npc reaction creative' },
  { q: 'zahraj krátkou repliku Vaelora na obvinění družiny', note: 'npc line creative' },
  // situational advice
  { q: 'hráči se zasekli u audience s králem a neví, co dál. Dej jednu krátkou radu.', note: 'now advice' },
  { q: 'navrhni hook navazující na kultistu, kterého družina zajala', note: 'hook' },
  // rules
  { q: 'může kouzelník seslat fireball a misty step v jednom kole?', note: 'rules bonus action' },
  { q: 'jak funguje opportunity attack?', note: 'rules opportunity' },
  // user-reported failures
  { q: 'co chce vaelor?', note: 'motive surface form' },
  { q: 'jaký level je spell fireball?', note: 'spell level' },
  { q: 'řekni mi náhodné jméno pro nepřítele trpaslíka a uveď stat block', note: 'creature naming statblock' }
]

let app
try {
  app = await electron.launch({ args: [resolve('out/main/index.js')], env })
  const main = await app.firstWindow()
  await main.waitForFunction(() => !!window.api)
  await main.evaluate(() => window.api.copilotOpen('c4', 'c4/campaign.md'))
  await main.evaluate(() => window.api.copilotRefreshIndex())
  console.log('runtime start…')
  await main.evaluate(() => window.api.copilotRuntimeStart())
  const deadline = Date.now() + 120000
  for (;;) {
    const status = await main.evaluate(() => window.api.copilotRuntimeStatus())
    if (status.running) break
    if (Date.now() > deadline) throw new Error('runtime did not start: ' + JSON.stringify(status))
    await new Promise(r => setTimeout(r, 1000))
  }
  console.log('runtime running')
  const out = []
  for (const { q, note } of QUESTIONS) {
    const before = (await main.evaluate(() => window.api.copilotSnapshot())).cards.length
    const result = await main.evaluate(({ q }) => window.api.copilotRequest(q), { q })
    const snapshot = await main.evaluate(() => window.api.copilotSnapshot())
    const card = snapshot.cards.length > before ? snapshot.cards.at(-1) : null
    const metric = snapshot.metrics.at(-1)
    out.push({
      note, q, ok: result.ok, error: result.error ?? null,
      card: card?.content ?? null,
      evidence: card?.metadata_json ? JSON.parse(card.metadata_json).evidence : null,
      totalMs: metric?.totalMs ?? null,
      validationFailures: metric?.validationFailures ?? [],
      llm: (metric?.completionTokens ?? 0) > 0
    })
    console.log(`${result.ok ? 'OK ' : 'ERR'} [${note}] ${card?.content ?? result.error ?? '(no card)'}`)
  }
  await writeFile(join(root, 'c4-e2e.json'), JSON.stringify(out, null, 2))
  console.log('REPORT', join(root, 'c4-e2e.json'))
  await main.evaluate(() => window.api.copilotRuntimeStop())
} finally { await app?.close() }
