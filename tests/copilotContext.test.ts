import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

test('copilot context is scene-scoped, index-only and independent of combat state', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'dmapp-context-user-'))
  const workspace = mkdtempSync(join(tmpdir(), 'dmapp-context-workspace-'))
  process.env.DMAPP_TEST_USERDATA = userData
  try {
    mkdirSync(join(workspace, 'c1'))
    writeFileSync(join(workspace, 'c1', 'session.md'), '# Hospoda\nMirek se bojí sklepa.\n## Sklep\nVe sklepě je prsten.\n## Věž\nTajný drak ve věži.\n')
    writeFileSync(join(workspace, 'c1', 'rules.md'), '# Concentration\nKoncentrace na dvou kouzlech není možná.\n')
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ workspaceRoot: workspace }))
    const context = await import('../src/main/assistant/context.js')
    const lore = await import('../src/main/loreIndex.js')
    const rules = await import('../src/main/rulesIndex.js')
    const db = await import('../src/main/db.js')
    assert.equal(context.sceneExcerpt('c1/session.md', 'sklep').text.includes('Tajný drak'), false)
    assert.match(context.sceneExcerpt('c1/session.md', 'sklep').text, /prsten/)
    assert.deepEqual(lore.searchLoreFts('c1', 'prsten', 1, true), [])
    assert.equal((db.getDb().prepare('SELECT COUNT(*) n FROM lore_doc').get() as { n: number }).n, 0)
    lore.refreshLoreIndex('c1')
    await rules.refreshRulesIndex('c1')
    const sessionId = db.startSession('c1', 'c1/session.md', 'test')
    const pcId = db.addPc({ campaign: 'c1', name: 'Alena', player: '', className: 'Wizard', level: 3, ac: 12, maxHp: 18, hp: 18, dexMod: 1, dataJson: '{}', percBonus: 0, insBonus: 0, invBonus: 0, languages: '', conditions: '[]', notes: '' })
    db.addPcItem(pcId, 'Prsten', 'Rodinná památka, bez známé magie.', false)
    const input = { campaign: 'c1', sessionId, fileRel: 'c1/session.md', anchor: 'sklep', transcript: [], profile: 'table' as const, question: 'Co víme o prstenu?' }
    const result = context.buildCopilotContext(input)
    assert.ok(result.sources.some(s => s.file === 'c1/session.md'))
    assert.match(String(result.messages[1].content), /Rodinná památka/)
    assert.doesNotMatch(String(result.messages[1].content), /Tajný drak/)
    assert.match(context.retrievalQueries('Jak funguje koncentrace?').join(' '), /concentration koncentrace/)
    const stable = context.buildCopilotContext({ ...input, question: 'Jiná otázka' })
    assert.equal(result.messages[0].content, stable.messages[0].content)
    assert.doesNotMatch(String(result.messages[1].content), /NEOPAKOVAT/)
    const autoPrompt = context.inferAutoQuestion([{ id: 1, session_id: sessionId, campaign: 'c1', source: 'sys', t0: 0, t1: 1, text: 'Můžu držet dvě koncentrace?', wall: '', ts: '' }], 'rules')
    assert.match(autoPrompt, /pravidlovou otázku/)
    assert.match(autoPrompt, /MLČ/)
    const id = db.insertAssistantHint({ campaign: 'c1', session_id: sessionId, kind: 'auto', content: 'Rada' })
    db.setCopilotMetadata(id, { category: 'item' })
    db.pinAssistantHint(id, true)
    assert.equal(db.getAssistantHint(id)?.pinned, 1)
    assert.equal(JSON.parse(db.getAssistantHint(id)!.metadata_json!).category, 'item')
    for (const name of ['service', 'context']) assert.doesNotMatch(readFileSync(resolve(`src/main/assistant/${name}.ts`), 'utf8'), /getActiveCombat|commitCombat|damagePc|healPc/)
  } finally {
    rmSync(userData, { recursive: true, force: true })
    rmSync(workspace, { recursive: true, force: true })
  }
})
