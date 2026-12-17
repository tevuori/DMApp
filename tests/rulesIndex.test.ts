import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('rules reference index: incremental chunks, source ranking, PDF cache and missing pdftotext', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'dmapp-rules-db-test-'))
  const workspace = mkdtempSync(join(tmpdir(), 'dmapp-rules-ws-test-'))
  const originalPath = process.env.PATH ?? ''
  const originalBuiltinDisable = process.env.DMAPP_DISABLE_BUILTIN_RULES
  process.env.DMAPP_DISABLE_BUILTIN_RULES = '1'
  process.env.DMAPP_TEST_USERDATA = userData
  // Hide the system converter before the module probes it. Markdown must keep
  // working and cached PDF conversions must still be usable.
  process.env.PATH = ''

  try {
    mkdirSync(join(workspace, 'c1'))
    mkdirSync(join(workspace, 'c2'))

    writeFileSync(
      join(workspace, 'c1', 'session.md'),
      [
        '# Session c1',
        '',
        '## Domácí grapple',
        '',
        'Grapple v této kampani používá domácí escape DC 13.',
        '',
        '## Překvapení',
        '',
        'Překvapení dává disadvantage na iniciativu.'
      ].join('\n'),
      'utf-8'
    )
    writeFileSync(join(workspace, 'c1', 'lore.md'), '# Lore\n\nlokální ZZZTERM poznámka.\n', 'utf-8')
    writeFileSync(join(workspace, 'c1', 'prompt-image.txt'), 'PROMPTSECRET image generation instructions\n', 'utf-8')
    writeFileSync(join(workspace, 'c1', 'rules.txt'), 'RULESTXTSECRET textové pravidlo.\n', 'utf-8')
    writeFileSync(
      join(workspace, 'rules.md'),
      '# Rules\n\nGrapple generic rules. Grapple grapple grapple.\n',
      'utf-8'
    )
    writeFileSync(join(workspace, 'smer-kampane.md'), '# Směr\n\nROOTTERM cross campaign dokument.\n', 'utf-8')
    writeFileSync(
      join(workspace, 'c2', 'dm-pravidla.md'),
      '# DM pravidla c2\n\nGrapple starší globální poznámka.\n',
      'utf-8'
    )
    writeFileSync(
      join(workspace, 'c2', 'session.md'),
      '# C2 session\n\nCROSSONLY grapple z jiné kampaně.\n',
      'utf-8'
    )
    const pdfPath = join(workspace, 'c1', 'character.pdf')
    writeFileSync(pdfPath, '%PDF-1.4 fake test fixture (conversion is cache-fed in this test)')

    writeFileSync(
      join(userData, 'settings.json'),
      JSON.stringify({ workspaceRoot: workspace }),
      'utf-8'
    )

    const rules = await import('../src/main/rulesIndex.js')
    const db = await import('../src/main/db.js')
    rules.resetRulesPdfDetectionForTests()

    // 1) Graceful degradation without pdftotext: markdown indexing succeeds,
    // the PDF is represented as a clear skipped status, and nothing throws.
    const first = await rules.refreshRulesIndex('c1')
    assert.equal(first.scannedFiles, 8)
    assert.equal(first.eligibleFiles, 7)
    assert.equal(first.reindexedFiles, 6)
    assert.equal(first.pdfFiles, 1)
    assert.equal(first.indexedPdfFiles, 0)
    assert.equal(first.skippedPdfFiles, 1)
    assert.equal(first.pdftotextAvailable, false)

    // 2) Incremental no-op: unchanged mtime+size rows are not reparsed. A
    // stale internal chunk-format version is the deliberate exception — it
    // rebuilds one file even when the filesystem signature is unchanged.
    const second = await rules.refreshRulesIndex('c1')
    assert.equal(second.reindexedFiles, 0)
    db.getDb().prepare("UPDATE rules_doc SET format_version = 0 WHERE rel = 'rules.md'").run()
    const afterFormatBump = await rules.refreshRulesIndex('c1')
    assert.equal(afterFormatBump.reindexedFiles, 1)

    // 3) Current-campaign markdown outranks global rule-like sources even when
    // the global document repeats the term more often.
    const grapple = await rules.searchRulesReference('c1', 'grapple', 6)
    assert.ok(grapple.hits.length >= 2)
    assert.equal(grapple.hits[0].file, 'c1/session.md')
    assert.equal(grapple.hits[0].scope, 'campaign')
    assert.equal(grapple.hits[0].sourcePriority, 0)
    assert.equal(grapple.hits[0].heading, 'Session c1 › Domácí grapple')
    assert.equal(grapple.hits[0].line, 5)
    assert.match(grapple.hits[0].text, /escape DC 13/)
    assert.ok(grapple.hits.some((h) => h.file === 'rules.md' && h.scope === 'global'))
    assert.ok(grapple.hits.some((h) => h.file === 'c2/dm-pravidla.md' && h.ruleLike))

    // diacritic-insensitive Czech matching in the chunk index
    const surprise = await rules.searchRulesReference('c1', 'prekvapeni disadvantage', 3)
    assert.ok(surprise.hits.length > 0)
    assert.equal(surprise.hits[0].file, 'c1/session.md')

    // recall cascade: exact AND first, ranked OR when one question token is
    // absent, then substring fallback for mid-word matches FTS prefixes miss
    const orRecall = await rules.searchRulesReference('c1', 'grapple ZZZ_MISSING_TOKEN', 3)
    assert.ok(orRecall.hits.some((h) => h.text.toLowerCase().includes('grapple')))
    const substring = await rules.searchRulesReference('c1', 'advantage', 3)
    assert.ok(substring.hits.some((h) => h.file === 'c1/session.md'))

    // root markdown is global reference; non-rule markdown from another
    // campaign is not part of this campaign's rules corpus
    const rootHit = await rules.searchRulesReference('c1', 'ROOTTERM', 3)
    assert.equal(rootHit.hits[0]?.file, 'smer-kampane.md')
    assert.equal(rootHit.hits[0]?.scope, 'global')
    assert.equal(rootHit.hits[0]?.sourcePriority, 2)
    const cross = await rules.searchRulesReference('c1', 'CROSSONLY', 3)
    assert.equal(cross.hits.length, 0)
    const promptNoise = await rules.searchRulesReference('c1', 'PROMPTSECRET', 3)
    assert.equal(promptNoise.hits.length, 0)
    const ruleTxt = await rules.searchRulesReference('c1', 'RULESTXTSECRET', 3)
    assert.equal(ruleTxt.hits[0]?.file, 'c1/rules.txt')

    // Campaign ownership is evaluated at query/refresh time, not baked into
    // indexed rows. Switching to c2 excludes c1 markdown and newly indexes the
    // previously ineligible c2/session.md as current-campaign material.
    const c2Grapple = await rules.searchRulesReference('c2', 'grapple', 6)
    assert.ok(c2Grapple.hits.length > 0)
    assert.ok(c2Grapple.hits.every((h) => h.file !== 'c1/session.md'))
    assert.equal(c2Grapple.hits[0].scope, 'campaign')
    assert.ok(c2Grapple.hits[0].file.startsWith('c2/'))
    const crossAsC2 = await rules.searchRulesReference('c2', 'CROSSONLY', 3)
    assert.equal(crossAsC2.hits[0]?.file, 'c2/session.md')
    assert.equal(crossAsC2.hits[0]?.scope, 'campaign')

    // 4) Conversion cache is keyed by rel path + mtime + size. Even with
    // pdftotext unavailable, a fresh cached conversion is indexed and cited by page.
    const pdfStat = statSync(pdfPath)
    db.getDb()
      .prepare(
        `INSERT INTO rules_pdf_cache (rel, mtime, size, text, pages, converter_version)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        'c1/character.pdf',
        Math.floor(pdfStat.mtimeMs),
        pdfStat.size,
        'Character sheet\n\nShield Māra je připravené kouzlo.\fSecond page\n\nGrapple PDF záznam na druhé straně.\n',
        2,
        'pdftotext-raw-v2; test-cache'
      )

    const cachedRefresh = await rules.refreshRulesIndex('c1')
    assert.equal(cachedRefresh.reindexedFiles, 1)
    assert.equal(cachedRefresh.indexedPdfFiles, 1)
    assert.equal(cachedRefresh.pdftotextAvailable, false)

    const pdfHit = await rules.searchRulesReference('c1', 'shield mara', 4)
    const pdf = pdfHit.hits.find((h) => h.kind === 'pdf')
    assert.ok(pdf)
    assert.equal(pdf.file, 'c1/character.pdf')
    assert.equal(pdf.page, 1)
    assert.equal(pdf.line, undefined)
    assert.equal(pdf.scope, 'global')
    assert.equal(pdf.sourcePriority, 2)

    const secondPage = await rules.searchRulesReference('c1', 'druhe strane', 4)
    assert.equal(secondPage.hits[0]?.file, 'c1/character.pdf')
    assert.equal(secondPage.hits[0]?.page, 2)

    const rendered = rules.formatRulesSearchForLlm(pdfHit, 'shield mara')
    assert.match(rendered, /NALEZENÉ REFERENCE PASÁŽE/)
    assert.match(rendered, /c1\/character\.pdf, strana 1/)
    assert.match(rendered, /pdftotext není dostupný/)

    // 5) mtime+size incremental refresh picks up exactly the edited markdown.
    const sessionPath = join(workspace, 'c1', 'session.md')
    writeFileSync(
      sessionPath,
      `${readFileSync(sessionPath, 'utf-8')}\nNové domácí pravidlo koncentrace.\n`,
      'utf-8'
    )
    utimesSync(sessionPath, new Date(), new Date(Date.now() + 5000))
    const afterEdit = await rules.refreshRulesIndex('c1')
    assert.equal(afterEdit.reindexedFiles, 1)
    const concentration = await rules.searchRulesReference('c1', 'koncentrace', 3)
    assert.equal(concentration.hits[0]?.file, 'c1/session.md')

    // 6) deleted files disappear from the persistent corpus.
    rmSync(join(workspace, 'smer-kampane.md'))
    await rules.refreshRulesIndex('c1')
    const deleted = await rules.searchRulesReference('c1', 'ROOTTERM', 3)
    assert.equal(deleted.hits.length, 0)
  } finally {
    process.env.PATH = originalPath
    if (originalBuiltinDisable === undefined) delete process.env.DMAPP_DISABLE_BUILTIN_RULES
    else process.env.DMAPP_DISABLE_BUILTIN_RULES = originalBuiltinDisable
    rmSync(userData, { recursive: true, force: true })
    rmSync(workspace, { recursive: true, force: true })
  }
})
