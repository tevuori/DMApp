import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildRulesFtsQuery,
  chunkMarkdown,
  chunkPdfText,
  classifyRulesSource,
  excerptAroundQuery,
  formatRulesCitation,
  isRuleLikePath,
  tokenizeSearchQuery
} from '../src/main/rulesChunking.js'

test('markdown chunking keeps parent heading context, line spans and bounded overlap', () => {
  const p1 =
    'Grapple začíná jako unarmed strike. Cíl si vybere STR nebo DEX save. ZÁSADNÍ_CONTEXT je escape DC.'
  const p2 =
    'Únik je akce a používá Athletics nebo Acrobatics. Grappled znamená speed 0.'
  const md = `# Pravidla

## Grapple

${p1}

${p2}

## Hide

Skrývání vyžaduje DC 15 Stealth.
`
  const chunks = chunkMarkdown(md, { maxChars: 130, overlapChars: 45 })
  assert.ok(chunks.length >= 3)
  assert.ok(chunks.every((c) => c.text.length <= 130), 'chunks respect the char budget')

  const grapple = chunks.filter((c) => c.heading === 'Pravidla › Grapple')
  assert.equal(grapple.length, 2)
  assert.equal(grapple[0].startLine, 5)
  assert.equal(grapple[0].endLine, 5)
  assert.equal(grapple[1].startLine, 7)
  assert.match(grapple[0].text, /ZÁSADNÍ_CONTEXT/)
  assert.match(grapple[1].text, /ZÁSADNÍ_CONTEXT/, 'next chunk carries overlap context')
  assert.match(grapple[1].text, /Únik je akce/)

  const hide = chunks.find((c) => c.heading === 'Pravidla › Hide')
  assert.ok(hide)
  assert.match(hide.text, /DC 15 Stealth/)
})

test('oversize markdown block splits with overlap and monotonic overlapping line references', () => {
  const lines = Array.from({ length: 12 }, (_, i) => `řádek-${i + 1} ${'x'.repeat(30)}`)
  const md = `# Rules

## Long section

${lines.join('\n')}
`
  const chunks = chunkMarkdown(md, { maxChars: 100, overlapChars: 20 })
  assert.ok(chunks.length > 1)
  assert.ok(chunks.every((c) => c.text.length <= 100))
  assert.ok(chunks.every((c) => c.heading === 'Rules › Long section'))
  for (let i = 1; i < chunks.length; i++) {
    assert.ok(
      chunks[i].startLine <= chunks[i - 1].endLine,
      `chunk ${i} overlaps the previous line span`
    )
  }
})

test('markdown splitter never exceeds maxChars even when the first boundary is just outside the slice', () => {
  const md = `# Rules\n\n${'a'.repeat(80)} ${'b'.repeat(120)}\n`
  const chunks = chunkMarkdown(md, { maxChars: 80, overlapChars: 0 })
  assert.ok(chunks.length > 1)
  assert.ok(chunks.every((c) => c.text.length <= 80))
})

test('markdown chunking skips fenced code and cleans formatting from headings', () => {
  const chunks = chunkMarkdown(`# **Pravidla** 2024

## \`Saving throws\`

\`\`\`
neindexovaný grapple v kódu
\`\`\`

Viditelný saving throw odstavec.
`)
  const allText = chunks.map((c) => c.text).join('\n')
  assert.equal(chunks[0].heading, 'Pravidla 2024 › Saving throws')
  assert.match(allText, /Viditelný saving throw/)
  assert.doesNotMatch(allText, /neindexovaný grapple/)
})

test('pdf chunking splits form-feed pages and keeps physical page citations', () => {
  const chunks = chunkPdfText(
    'Page one heading\n\nGrapple rules on the first page.\f\nPage two heading\n\nConcentration rules on the second page.\n',
    { maxChars: 120, overlapChars: 20 }
  )
  assert.equal(chunks.length, 2)
  assert.equal(chunks[0].page, 1)
  assert.equal(chunks[1].page, 2)
  assert.match(chunks[0].text, /Grapple rules/)
  assert.match(chunks[1].text, /Concentration rules/)
  assert.equal(chunks[0].heading, '')

  const padded = chunkPdfText('CHA     +4     SPELLCASTING ABILITY\n')
  assert.equal(padded[0]?.text, 'CHA +4 SPELLCASTING ABILITY')

  const numericLines = Array.from({ length: 10 }, (_, i) => (i === 4 ? '13' : `field-${i}`)).join('\n')
  assert.match(chunkPdfText(numericLines)[0]?.text ?? '', /\b13\b/, 'meaningful numeric character-sheet values are retained')
})

test('rules FTS query building folds Czech diacritics and removes question stopwords', () => {
  assert.deepEqual(tokenizeSearchQuery('Jak funguje překvapení v 2024?'), ['prekvapeni', '2024'])
  assert.equal(buildRulesFtsQuery('Jak funguje překvapení v 2024?'), 'prekvapeni* AND 2024*')
  assert.equal(buildRulesFtsQuery('grapple shove', 'or'), 'grapple* OR shove*')
  assert.equal(buildRulesFtsQuery('a ? !'), null)
})

test('deterministic rules source classification: current campaign first, rules/root/PDF global', () => {
  assert.equal(isRuleLikePath('c1/dm-pravidla.md'), true)
  assert.equal(isRuleLikePath('c2/dm-quick-help.md'), true)
  assert.equal(isRuleLikePath('references/Player Handbook 2024.pdf'), true)
  assert.equal(isRuleLikePath('rules/grapple.md'), true)
  assert.equal(isRuleLikePath('c2/session-02.md'), false)

  const current = classifyRulesSource('c1/session.md', 'markdown', 'c1')
  assert.deepEqual(
    { eligible: current.eligible, scope: current.scope, priority: current.priority },
    { eligible: true, scope: 'campaign', priority: 0 }
  )

  const crossCampaignLore = classifyRulesSource('c2/session.md', 'markdown', 'c1')
  assert.equal(crossCampaignLore.eligible, false)
  assert.equal(crossCampaignLore.priority, 3)

  const rootRule = classifyRulesSource('pravidla.md', 'markdown', 'c1')
  assert.equal(rootRule.eligible, true)
  assert.equal(rootRule.scope, 'global')
  assert.equal(rootRule.priority, 1)

  const rootDoc = classifyRulesSource('smer-kampane.md', 'markdown', 'c1')
  assert.equal(rootDoc.eligible, true)
  assert.equal(rootDoc.scope, 'global')
  assert.equal(rootDoc.priority, 2)

  const characterPdf = classifyRulesSource('c2/Kade.pdf', 'pdf', 'c1')
  assert.equal(characterPdf.eligible, true)
  assert.equal(characterPdf.scope, 'global')
  assert.equal(characterPdf.priority, 2)

  const handbookPdf = classifyRulesSource('references/Player Handbook 2024.pdf', 'pdf', 'c1')
  assert.equal(handbookPdf.eligible, true)
  assert.equal(handbookPdf.scope, 'global')
  assert.equal(handbookPdf.priority, 1)
})

test('citations expose markdown line/heading and PDF page; excerpts stay bounded', () => {
  assert.equal(
    formatRulesCitation({
      file: 'c1/dm-pravidla.md',
      line: 59,
      endLine: 63,
      heading: 'Pravidla › Saving throws',
      text: 'x',
      kind: 'markdown',
      scope: 'campaign',
      ruleLike: true,
      sourcePriority: 0
    }),
    'c1/dm-pravidla.md:59–63 (aktuální kampaň, sekce „Pravidla › Saving throws“)'
  )
  assert.equal(
    formatRulesCitation({
      file: 'PHB.pdf',
      page: 12,
      text: 'x',
      kind: 'pdf',
      scope: 'global',
      ruleLike: true,
      sourcePriority: 1
    }),
    'PHB.pdf, strana 12 (PDF, globální reference)'
  )

  const long = `${'předmluva '.repeat(80)}GRAPPLE je zde. ${'vysvětlení '.repeat(120)}`
  const excerpt = excerptAroundQuery(long, 'grapple', 220)
  assert.ok(excerpt.length <= 225)
  assert.match(excerpt, /GRAPPLE je zde/)
  assert.match(excerpt, /^…/)
})
