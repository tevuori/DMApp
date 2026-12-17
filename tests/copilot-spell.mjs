import { _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

// Deterministic spell-possession extraction must work without any LLM server:
// the whole point is that the copilot stops hallucinating these answers.
const root = await mkdtemp(join(tmpdir(), 'dmapp-copilot-spell-'))
const userData = join(root, 'user-data')
const workspace = join(root, 'workspace')
await mkdir(userData)
await mkdir(workspace)
await mkdir(join(workspace, 'test'))
await writeFile(join(workspace, 'test', 'session.md'), '# U Stříbrné lišky\nHostinský Mirek je bývalý hraničář. Ztratil mapu staré věže a nechce, aby hráči věděli o jeho strachu ze sklepa. Družina mu slíbila pomoci.\n\n## Sklep\nVe sklepě je prsten s liškou a zavřená truhla. Prsten je rodinná památka, nemá známé magické schopnosti.\n\n## Mage / Vaelor — zradný rádce\n\n**Spellcasting.** The mage is a 9th-level spellcaster. Its spellcasting ability is Intelligence (spell save DC 14, +6 to hit with spell attacks).\n\n- Cantrips (at will): fire bolt, light, mage hand, prestidigitation\n- 1st level (4 slots): detect magic, mage armor, magic missile, shield\n- 3rd level (3 slots): counterspell, fireball, fly\n- 4th level (3 slots): greater invisibility, ice storm\n- 5th level (1 slot): cone of cold\n')
await writeFile(join(userData, 'settings.json'), JSON.stringify({ workspaceRoot: workspace, assistant: {
  autoStartWithSession: false, continuousEnabled: false, tickBaseUrl: '', tickModel: 'local', listeningProfile: 'table', copilotMode: 'local',
  serverPath: join(homedir(), '.local/share/dmapp/llama/llama-server'), modelPath: join(homedir(), '.local/share/dmapp/models/Qwen3-4B-Instruct-2507-Q4_K_M.gguf'), contextTokens: 4096, cpuMode: false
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
  const ask = async question => {
    const before = (await main.evaluate(() => window.api.copilotSnapshot())).cards.length
    const result = await main.evaluate(({ question }) => window.api.copilotRequest(question, 'npc'), { question })
    const snapshot = await main.evaluate(() => window.api.copilotSnapshot())
    return { result, card: snapshot.cards.length > before ? snapshot.cards.at(-1)?.content ?? '' : '', metric: snapshot.metrics.at(-1) }
  }
  const fireball = await ask('má vaelor fireball?')
  assert.ok(fireball.result.ok, JSON.stringify(fireball))
  assert.match(fireball.card, /^Ano — Vaelor má fireball/, `fireball yes: ${fireball.card}`)
  assert.match(fireball.card, /3\. úroveň/, `fireball level: ${fireball.card}`)
  assert.match(fireball.card, /DC 14/, `fireball DC: ${fireball.card}`)
  console.log('fireball:', fireball.card)

  const invisibility = await ask('má vaelor greater invisibility?')
  assert.ok(invisibility.result.ok, JSON.stringify(invisibility))
  assert.match(invisibility.card, /^Ano — Vaelor má greater invisibility/, `invisibility yes: ${invisibility.card}`)
  console.log('greater invisibility:', invisibility.card)

  const wish = await ask('má vaelor wish?')
  assert.ok(wish.result.ok, JSON.stringify(wish))
  assert.match(wish.card, /^Ne — Vaelor nemá wish/, `wish honest no: ${wish.card}`)
  assert.match(wish.card, /cone of cold|ice storm|greater invisibility/, `wish alternatives: ${wish.card}`)
  console.log('wish:', wish.card)

  const list = await ask('jaká kouzla má vaelor?')
  assert.ok(list.result.ok, JSON.stringify(list))
  assert.match(list.card, /fireball/, `list fireball: ${list.card}`)
  assert.match(list.card, /cone of cold/, `list cone of cold: ${list.card}`)
  assert.match(list.card, /greater invisibility/, `list invisibility: ${list.card}`)
  console.log('list:', list.card)

  const capitalized = await ask('Má Vaelor counterspell?')
  assert.ok(capitalized.result.ok, JSON.stringify(capitalized))
  assert.match(capitalized.card, /^Ano — Vaelor má counterspell/, `capitalized yes: ${capitalized.card}`)
  console.log('counterspell:', capitalized.card)

  // non-spell possession must not be hijacked by the spell path
  const amulet = await ask('má vaelor amulet?')
  console.log('amulet (LLM/uncertain path, no spell answer):', amulet.card || '(no card)')
  assert.ok(!/mezi připravenými kouzly/.test(amulet.card), `item possession must not use the spell path: ${amulet.card}`)
  // scene detail extraction must still use campaign sources after the ruleLike filter
  const askNow = async (question, category) => {
    const before = (await main.evaluate(() => window.api.copilotSnapshot())).cards.length
    const result = await main.evaluate(({ question, category }) => window.api.copilotRequest(question, category), { question, category })
    const snapshot = await main.evaluate(() => window.api.copilotSnapshot())
    return { result, card: snapshot.cards.length > before ? snapshot.cards.at(-1)?.content ?? '' : '' }
  }
  const now = await askNow('Hráči se zasekli u zavřené truhly ve sklepě. Dej jednu krátkou radu pro DMa.', 'now')
  assert.ok(now.result.ok, JSON.stringify(now))
  assert.match(now.card, /truhl|prsten|sklep/i, `now must use concrete scene facts, not SRD text: ${now.card}`)
  assert.ok(!/wizard|spell|blast/i.test(now.card), `now must not quote English rules text: ${now.card}`)
  console.log('now:', now.card)
  const hook = await askNow('Navrhni jeden nenásilný hook navazující na Mirkův slib a starou věž.', 'hook')
  assert.ok(hook.result.ok, JSON.stringify(hook))
  assert.match(hook.card, /slib|mapu|věže/i, `hook must use concrete scene facts: ${hook.card}`)
  console.log('hook:', hook.card)
  console.log('SPELL TEST PASS')
} finally { await app?.close() }
