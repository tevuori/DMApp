import { _electron as electron, expect } from '@playwright/test'
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'

const root = await mkdtemp(join(tmpdir(), 'dmapp-copilot-'))
const userData = join(root, 'user-data')
const workspace = join(root, 'workspace')
await mkdir(userData)
await mkdir(workspace)
await mkdir(join(workspace, 'test'))
await writeFile(join(workspace, 'test', 'session.md'), '# Hospoda\nHostinský Mirek slíbil družině mapu.\n\n## Sklep\nVe sklepě je stříbrný prsten.\n')
await writeFile(join(workspace, 'test', 'rules.md'), '# Concentration\nKoncentrace končí při seslání jiného kouzla vyžadujícího koncentraci.\n')
const fakeAsr = join(root, 'fake-asr.cjs')
const asrInput = join(root, 'segments.json')
await writeFile(asrInput, '[]')
await writeFile(join(root, 'encoder.int8.onnx'), '')
await writeFile(fakeAsr, `#!/usr/bin/env node\nconst fs = require('node:fs'); let cursor = 0; console.log(JSON.stringify({type:'status',state:'ready'})); setInterval(() => { const rows = JSON.parse(fs.readFileSync(${JSON.stringify(asrInput)},'utf8')); while(cursor < rows.length) console.log(JSON.stringify({type:'segment',source:'sys',t0:cursor,t1:++cursor,text:rows[cursor-1],wall:new Date().toISOString()})); }, 100); process.stdin.resume(); process.stdin.on('end', () => process.exit(0));\n`, { mode: 0o755 })
let calls = 0
let delay = 0
const prompts = []
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  if (req.url === '/tokenize') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ tokens: Array(Math.ceil(JSON.parse(body).content.length / 3)).fill(1) })); return }
  if (req.url === '/health') { res.end('{}'); return }
  if (req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return }
  calls++
  prompts.push(JSON.parse(body))
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const number = calls
  await new Promise(r => setTimeout(r, delay))
  if (res.destroyed) return
  const card = `Mirek nabídne mapu výměnou za pomoc ve sklepě. Návrh ${number}.\n`
  for (const token of [card.slice(0, 45), card.slice(45)]) {
    if (!res.destroyed) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: token } }] })}\n\n`)
    await new Promise(r => setTimeout(r, 180))
  }
  if (!res.destroyed) { res.write('data: {"choices":[],"usage":{"prompt_tokens":500,"completion_tokens":60}}\n\ndata: [DONE]\n\n'); res.end() }
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const port = server.address().port
await writeFile(join(userData, 'settings.json'), JSON.stringify({ workspaceRoot: workspace, assistant: {
  pythonPath: fakeAsr, modelDir: root, autoStartWithSession: true, continuousEnabled: true, tickBaseUrl: `http://127.0.0.1:${port}/v1`, tickModel: 'test-local', tickIntervalSec: 75, memoryTickInterval: 100, listeningProfile: 'table', copilotMode: 'local'
} }))
const env = { ...process.env, DMAPP_TEST_USER_DATA: userData }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
let app
try {
  app = await electron.launch({ args: [resolve('out/main/index.js')], env })
  const main = await app.firstWindow()
  await main.waitForFunction(() => !!window.api)
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), userData)
  const session = await main.evaluate(() => window.api.startSession('test', 'test/session.md', 'Test session'))
  assert.equal(session.ok, true)
  const newWindow = app.waitForEvent('window')
  await main.evaluate(() => window.api.copilotOpen('test', 'test/session.md'))
  const copilot = await newWindow
  await copilot.getByRole('heading', { name: 'AI ucho', exact: true }).waitFor()
  await expect.poll(() => copilot.evaluate(async () => (await window.api.assistantStatus()).state)).toBe('ready')
  const start = Date.now()
  await writeFile(asrInput, JSON.stringify(['Asistente, hráči se zasekli a neví, co dál.']))
  await copilot.getByLabel('Rozepsaná odpověď').waitFor()
  const firstDraftMs = Date.now() - start
  await copilot.locator('.copilot-card.assistant-hint').first().waitFor()
  assert.ok(Date.now() - start < 4000, 'event path must not wait for legacy polling/debounce')
  assert.ok(firstDraftMs < 1200, 'automatic advice must expose streaming text before card validation')
  assert.equal(calls, 1, 'one inference despite two windows')
  const snapshot = await main.evaluate(() => window.api.copilotSnapshot())
  assert.equal(snapshot.cards.length, 1)
  assert.equal(snapshot.draft, null, 'validated card replaces the provisional draft')
  assert.equal(snapshot.profile, 'table')
  assert.ok(prompts[0].messages[1].content.includes('stůl (mluvčí nerozlišen)'))
  const id = snapshot.cards[0].id
  await copilot.getByRole('button', { name: 'Připnout', exact: true }).click()
  await expect.poll(() => main.evaluate(async id => (await window.api.copilotSnapshot()).cards.find(c => c.id === id)?.pinned, id)).toBe(1)
  await main.evaluate(() => window.api.copilotOpen('test', 'test/session.md'))
  assert.equal((await app.windows()).length, 2, 'open is idempotent')
  await copilot.evaluate(() => window.api.copilotFullscreen(true))
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.getTitle().includes('kopilot'))?.isFullScreen())).toBe(true)
  await new Promise(r => setTimeout(r, 1000))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.getTitle().includes('kopilot'))?.focus())
  await copilot.bringToFront()
  await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows().find(w => w.getTitle().includes('kopilot')); globalThis.copilotKeys = []; win.webContents.on('before-input-event', (_e, input) => { globalThis.copilotKeys.push({ key: input.key, type: input.type, full: win.isFullScreen() }) }) })
  await copilot.keyboard.press('Escape')
  console.log('escape events', await app.evaluate(() => globalThis.copilotKeys))
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.getTitle().includes('kopilot'))?.isFullScreen())).toBe(false)
  await copilot.getByRole('button', { name: 'Pozastavit rady' }).click()
  await writeFile(asrInput, JSON.stringify(['Asistente, jak by mohl hostinský reagovat na žádost o mapu?', 'Asistente, co dělá prsten?']))
  await expect.poll(() => copilot.evaluate(async () => (await window.api.copilotSnapshot()).transcript.length)).toBe(2)
  assert.equal(calls, 1, 'pause does not stop transcript but suppresses generation')
  await copilot.screenshot({ path: join(root, 'copilot.png'), fullPage: true })
  await copilot.close()
  assert.equal((await main.evaluate(() => window.api.assistantStatus())).state, 'ready')
  const reopen = app.waitForEvent('window')
  await main.evaluate(() => window.api.copilotOpen('test', 'test/session.md'))
  const second = await reopen
  await second.locator('.copilot-card').waitFor()
  delay = 1500
  await second.evaluate(() => { void window.api.copilotRequest('Pozdní odpověď se nesmí uložit.') })
  await expect.poll(() => second.evaluate(async () => (await window.api.copilotSnapshot()).busy)).toBe(true)
  await main.evaluate(id => window.api.endSession(id), session.id)
  await new Promise(r => setTimeout(r, 1800))
  assert.equal((await second.evaluate(() => window.api.copilotSnapshot())).cards.length, 1, 'no stale writes after session end')
  await main.close()
  assert.equal((await app.windows()).length, 1, 'copilot survives closing main window')
  await second.getByRole('heading', { name: 'AI ucho', exact: true }).waitFor()
  console.log(JSON.stringify({ ok: true, calls, screenshot: join(root, 'copilot.png'), metrics: snapshot.metrics }, null, 2))
} finally {
  await app?.close()
  await new Promise(r => server.close(r))
}
