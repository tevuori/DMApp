import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('bundled SRD reference supplies deterministic fireball and longsword passages', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'dmapp-builtin-rules-db-test-'))
  const workspace = mkdtempSync(join(tmpdir(), 'dmapp-builtin-rules-ws-test-'))
  process.env.DMAPP_TEST_USERDATA = userData
  try {
    mkdirSync(join(workspace, 'c1'))
    writeFileSync(join(workspace, 'c1', 'session.md'), '# Prázdná scéna\n', 'utf-8')
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ workspaceRoot: workspace }), 'utf-8')
    const rules = await import('../src/main/rulesIndex.js')
    const status = await rules.refreshRulesIndex('c1')
    assert.ok(status.indexedFiles >= 4)
    const fireball = await rules.searchRulesReference('c1', 'Fireball spell damage', 4)
    const fireballSpell = fireball.hits.find(hit => hit.file === 'srd-5e2024/spells.md')
    assert.ok(fireballSpell)
    assert.match(fireballSpell.text, /8d6 Fire damage/)
    assert.equal(fireballSpell.ruleLike, true)
    const longsword = await rules.searchRulesReference('c1', 'Longsword weapon damage', 4)
    assert.equal(longsword.hits[0]?.file, 'srd-5e2024/equipment.md')
    assert.match(longsword.hits[0]?.text ?? '', /\| Longsword \| 1d8 Slashing \| Versatile \(1d10\)/)
    assert.match(rules.resolveBuiltinRulesReference('srd-5e2024/spells.md') ?? '', /assistant\/reference\/srd-5e2024\/spells\.md$/)
    assert.equal(rules.resolveBuiltinRulesReference('srd-5e2024/../spells.md'), null)
    const context = await import('../src/main/assistant/context.js')
    const fireballContext = context.buildCopilotContext({ campaign: 'c1', sessionId: null, fileRel: 'c1/session.md', anchor: null, transcript: [], profile: 'table', question: 'kolik dmg dává fireball' })
    assert.ok(fireballContext.sources.some(source => source.file === 'srd-5e2024/spells.md' && source.text.includes('8d6 Fire damage')), JSON.stringify(fireballContext.sources.map(source => [source.file, source.heading])))
    const longswordContext = context.buildCopilotContext({ campaign: 'c1', sessionId: null, fileRel: 'c1/session.md', anchor: null, transcript: [], profile: 'table', question: 'kolik dmg bere longsword' })
    assert.ok(longswordContext.sources.some(source => source.file === 'srd-5e2024/equipment.md' && source.text.includes('| Longsword | 1d8 Slashing | Versatile (1d10)')), JSON.stringify(longswordContext.sources.map(source => [source.file, source.heading])))
  } finally {
    rmSync(userData, { recursive: true, force: true })
    rmSync(workspace, { recursive: true, force: true })
  }
})
