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
await writeFile(join(workspace, 'test', 'session.md'), '# U Stříbrné lišky\nHostinský Mirek je bývalý hraničář. Ztratil mapu staré věže a nechce, aby hráči věděli o jeho strachu ze sklepa. Družina mu slíbila pomoci.\n\n## Sklep\nVe sklepě je prsten s liškou a zavřená truhla. Prsten je rodinná památka, nemá známé magické schopnosti.\n\n## Mage / Vaelor — zradný rádce\n\n**Spellcasting.** The mage is a 9th-level spellcaster. Its spellcasting ability is Intelligence (spell save DC 14, +6 to hit with spell attacks).\n\n- Cantrips (at will): fire bolt, light, mage hand, prestidigitation\n- 1st level (4 slots): detect magic, mage armor, magic missile, shield\n- 3rd level (3 slots): counterspell, fireball, fly\n- 4th level (3 slots): greater invisibility, ice storm\n- 5th level (1 slot): cone of cold\n')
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
    ['rules', 'kolik dmg dává fireball?'],
    ['rules', 'kolik dmg bere longsword?'],
    ['combat', 'Postava dobrovolně odchází z dosahu nepřítele. Připomeň pravidlo opportunity attack.'],
    ['now', 'Hráči se zasekli u zavřené truhly ve sklepě. Dej jednu krátkou radu pro DMa.'],
    ['npc', 'má vaelor fireball?'],
    ['npc', 'má vaelor greater invisibility?'],
    ['npc', 'má vaelor wish?'],
    ['npc', 'jaká kouzla má vaelor?']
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
  const namingQuestion = 'Jak se může jmenovat hostinský? Vytvoř krátkou osobnost.'
  const namingResult = await main.evaluate(({ question }) => window.api.copilotRequest(question, 'npc'), { question: namingQuestion })
  let snapshot = await main.evaluate(() => window.api.copilotSnapshot())
  const namingCard = snapshot.cards.at(-1)?.content ?? ''
  const namingMetric = snapshot.metrics.at(-1)
  assert.ok(namingResult.ok, JSON.stringify({ namingResult, metric: namingMetric, namingCard }))
  assert.match(namingCard, /\bjmenuje se\s+\p{Lu}|^[\p{Lu}][\p{Ll}]{2,}(?:\s+[\p{Lu}][\p{Ll}]{2,})?\s*[,:–—-]/iu, `naming answer must contain an actual NPC name: ${namingCard}`)
  const followupQuestion = `Navazuji na radu: ${namingCard}\nJak vypadá hostinský?`
  const followupResult = await main.evaluate(({ question }) => window.api.copilotRequest(question, 'npc'), { question: followupQuestion })
  snapshot = await main.evaluate(() => window.api.copilotSnapshot())
  const followupCard = snapshot.cards.at(-1)?.content ?? ''
  assert.ok(followupResult.ok, JSON.stringify({ followupResult, metric: snapshot.metrics.at(-1), followupCard }))
  assert.notEqual(followupCard.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(), namingCard.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(), 'follow-up must not re-echo the previous card')
  const wordsOf = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const longestSharedRun = (leftText, rightText) => {
    const left = wordsOf(leftText); const right = wordsOf(rightText); let best = 0
    for (let i = 0; i < left.length; i++) for (let j = 0; j < right.length; j++) {
      let length = 0
      while (left[i + length] && left[i + length] === right[j + length]) length++
      if (length > best) best = length
    }
    return best
  }
  assert.ok(longestSharedRun(namingCard, followupCard) < 5, `follow-up repeated a long phrase: ${namingCard} -> ${followupCard}`)
  const fireballResult = results.find(result => result.card?.startsWith('Fireball:'))
  assert.match(fireballResult?.card ?? '', /8d6 ohnivého poškození/)
  assert.equal(JSON.parse(fireballResult?.metadata ?? '{}').evidence, 'source')
  const longswordResult = results.find(result => result.card?.startsWith('Longsword:'))
  assert.match(longswordResult?.card ?? '', /1d8 sečného poškození jednoručně, 1d10 sečného poškození obouručně/)
  assert.equal(JSON.parse(longswordResult?.metadata ?? '{}').evidence, 'source')
  assert.match(results.find(result => result.category === 'hook')?.card ?? '', /slib|mapu|věže/, 'hook must use concrete scene facts')
  assert.match(results.find(result => result.category === 'now')?.card ?? '', /truhl|prsten/, 'now advice must use concrete scene facts')
  const spellCards = results.filter(result => result.category === 'npc').map(result => result.card ?? '')
  assert.ok(spellCards.some(card => /^Ano/.test(card) && /fireball/i.test(card) && /3\. úroveň/.test(card)), `fireball possession must be confirmed from the statblock: ${spellCards.join(' | ')}`)
  assert.ok(spellCards.some(card => /^Ano/.test(card) && /greater invisibility/i.test(card)), `greater invisibility possession must be confirmed: ${spellCards.join(' | ')}`)
  assert.ok(spellCards.some(card => /^Ne /.test(card) && /nemá wish/i.test(card)), `wish must be honestly denied: ${spellCards.join(' | ')}`)
  assert.ok(spellCards.some(card => /— kouzla:/.test(card) && /cone of cold/.test(card)), `generic spell list must enumerate the statblock: ${spellCards.join(' | ')}`)
  results.push(
    { category: 'npc-naming', ...namingResult, metric: namingMetric, card: namingCard, metadata: '' },
    { category: 'npc-followup', ...followupResult, metric: snapshot.metrics.at(-1), card: followupCard, metadata: '' }
  )
  const times = results.map(r => r.metric.firstCardMs).filter(t => t !== null).sort((a,b) => a-b)
  const textTimes = results.map(r => r.metric.firstTextMs).filter(t => t !== null).sort((a,b) => a-b)
  const after = await main.evaluate(() => window.api.copilotRuntimeStatus())
  const report = { model: runtime.model, readyMs, gpuBefore: runtime.gpu, gpuAfter: after.gpu, gpuOffload: after.gpuOffload, p50FirstTextMs: textTimes[Math.floor(textTimes.length / 2)], p50FirstCardMs: times[Math.floor(times.length / 2)], p95FirstCardMs: times[Math.ceil(times.length * .95)-1], results }
  await writeFile(join(root, 'benchmark.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ report: join(root, 'benchmark.json'), ...report }, null, 2))
  await main.evaluate(() => window.api.copilotRuntimeStop())
} finally { await app?.close() }
