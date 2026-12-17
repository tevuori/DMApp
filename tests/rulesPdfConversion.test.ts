import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function pdftotextOnPath(): boolean {
  try {
    execFileSync('pdftotext', ['-v'], { stdio: 'pipe' })
    return true
  } catch {
    return false
  }
}

function pdfEscape(text: string): string {
  return text.replace(/[\\()]/g, '\\$&')
}

/** Tiny valid one-page PDF with real extractable text. Building it in the test
 * avoids a binary fixture and still exercises the actual poppler conversion. */
function minimalPdf(text: string): string {
  const stream = `BT /F1 18 Tf 72 720 Td (${pdfEscape(text)}) Tj ET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  let out = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out))
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = Buffer.byteLength(out)
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i <= objects.length; i++) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return out
}

test(
  'real pdftotext conversion: searchable pages, fresh cache and persistent conversion errors',
  { skip: !pdftotextOnPath() },
  async () => {
    const userData = mkdtempSync(join(tmpdir(), 'dmapp-rules-pdf-db-test-'))
    const workspace = mkdtempSync(join(tmpdir(), 'dmapp-rules-pdf-ws-test-'))
    process.env.DMAPP_TEST_USERDATA = userData
    const originalBuiltinDisable = process.env.DMAPP_DISABLE_BUILTIN_RULES
    process.env.DMAPP_DISABLE_BUILTIN_RULES = '1'

    try {
      mkdirSync(join(workspace, 'c1'))
      const pdfPath = join(workspace, 'c1', 'integration-reference.pdf')
      writeFileSync(pdfPath, minimalPdf('Grapple PDF integration marker'))
      // Five additional small PDFs exercise the bounded conversion budget:
      // first refresh converts four, the next one finishes the remainder.
      for (let i = 1; i <= 5; i++) {
        writeFileSync(join(workspace, 'c1', `z-extra-${i}.pdf`), minimalPdf(`Extra PDF ${i} marker`))
      }
      writeFileSync(join(userData, 'settings.json'), JSON.stringify({ workspaceRoot: workspace }), 'utf-8')

      const rules = await import('../src/main/rulesIndex.js')
      rules.resetRulesPdfDetectionForTests()

      const first = await rules.refreshRulesIndex('c1')
      assert.equal(first.pdftotextAvailable, true)
      assert.equal(first.pdfFiles, 6)
      assert.equal(first.indexedPdfFiles, 4)
      assert.equal(first.pendingPdfFiles, 2)
      assert.equal(first.reindexedFiles, 4)
      assert.deepEqual(first.errors, [])

      const hit = await rules.searchRulesReference('c1', 'integration marker', 3)
      assert.equal(hit.status.reindexedFiles, 2)
      assert.equal(hit.status.indexedPdfFiles, 6)
      assert.equal(hit.status.pendingPdfFiles, 0)
      assert.equal(hit.hits[0]?.file, 'c1/integration-reference.pdf')
      assert.equal(hit.hits[0]?.kind, 'pdf')
      assert.equal(hit.hits[0]?.page, 1)
      assert.equal(hit.hits[0]?.scope, 'global')
      assert.match(rules.formatRulesSearchForLlm(hit, 'integration marker'), /strana 1/)

      // Unchanged mtime+size uses the persistent conversion cache rather than
      // paying conversion/chunking work again.
      const second = await rules.refreshRulesIndex('c1')
      assert.equal(second.reindexedFiles, 0)
      assert.equal(second.indexedPdfFiles, 6)

      // A changed signature naturally re-converts and replaces the old chunks.
      writeFileSync(pdfPath, minimalPdf('Concentration replacement text'))
      utimesSync(pdfPath, new Date(), new Date(Date.now() + 5000))
      const third = await rules.refreshRulesIndex('c1')
      assert.equal(third.reindexedFiles, 1)
      const replacement = await rules.searchRulesReference('c1', 'replacement', 3)
      assert.equal(replacement.hits[0]?.file, 'c1/integration-reference.pdf')
      const old = await rules.searchRulesReference('c1', 'integration', 3)
      assert.equal(old.hits.length, 0)

      // Conversion errors are sticky only for the same file signature, but the
      // status must keep surfacing them even on later no-op refreshes.
      writeFileSync(pdfPath, 'this is definitely not a PDF payload')
      utimesSync(pdfPath, new Date(), new Date(Date.now() + 10_000))
      const failed = await rules.refreshRulesIndex('c1')
      assert.equal(failed.indexedPdfFiles, 5)
      assert.equal(failed.skippedPdfFiles, 1)
      assert.ok(failed.errors.some((e) => e.includes('integration-reference.pdf')))
      const stillFailed = await rules.refreshRulesIndex('c1')
      assert.equal(stillFailed.reindexedFiles, 0)
      assert.equal(stillFailed.skippedPdfFiles, 1)
      assert.ok(stillFailed.errors.some((e) => e.includes('integration-reference.pdf')))
    } finally {
      if (originalBuiltinDisable === undefined) delete process.env.DMAPP_DISABLE_BUILTIN_RULES
      else process.env.DMAPP_DISABLE_BUILTIN_RULES = originalBuiltinDisable
      rmSync(userData, { recursive: true, force: true })
      rmSync(workspace, { recursive: true, force: true })
    }
  }
)
