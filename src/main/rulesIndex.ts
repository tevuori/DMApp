import { execFile } from 'child_process'
import { promisify } from 'util'
import { existsSync, readFileSync, realpathSync, statSync } from 'fs'
import { join, relative, isAbsolute } from 'path'
import { IGNORED_DIRS, scanDir } from './campaigns'
import { getDb } from './db'
import { getSettings } from './settings'
import type {
  CampaignFile,
  RulesHit,
  RulesIndexStatus,
  RulesSearchResult
} from '../shared/types'
import {
  buildRulesFtsQuery,
  chunkMarkdown,
  chunkPdfText,
  classifyRulesSource,
  excerptAroundQuery,
  foldSearchText,
  formatRulesCitation,
  tokenizeSearchQuery,
  type ReferenceChunk,
  type RulesSourceClassification,
  type RulesSourceKind
} from './rulesChunking'

/**
 * Persistent chunk-based rules/reference index.
 *
 * Unlike loreIndex (line-oriented, one campaign at a time) this corpus is
 * deliberately reference-oriented:
 * - markdown is chunked by headings/paragraphs with overlap + parent headings,
 * - PDFs are extracted through the system `pdftotext` and cached by
 *   path+mtime+size (no npm/native dependency added),
 * - current-campaign markdown outranks deterministic global sources
 *   (rule-like markdown, root markdown and PDFs).
 */

const execFileAsync = promisify(execFile)

const RULES_SCAN_DEPTH = 4
const PDF_TIMEOUT_MS = 10_000
const PDF_MAX_BUFFER = 24 * 1024 * 1024
// Extraction flags are part of the logical conversion key, so cached text from
// an older layout-aware implementation is never reused accidentally. Chunking
// changes are handled separately by RULES_INDEX_FORMAT_VERSION below.
const PDF_CACHE_FORMAT = 'pdftotext-raw-v2'
// Version of markdown/PDF chunking and indexing semantics. Bumping this forces
// one incremental rebuild even when files themselves did not change.
const RULES_INDEX_FORMAT_VERSION = 3
const MAX_NEW_PDF_CONVERSIONS_PER_REFRESH = 4
const MAX_STATUS_ERRORS = 4
const FALLBACK_ROW_CAP = 5000
const BUILTIN_RULES_PREFIX = 'srd-5e2024'
const BUILTIN_RULE_FILES = new Set(['spells.md', 'equipment.md', 'playing-the-game.md', 'rules-glossary.md'])

/** Locate the small bundled CC-BY SRD reference. In development/tests it lives
 * in the repository; in the AppImage electron-builder copies it beneath
 * process.resourcesPath. The corpus is deliberately tiny (rules, equipment,
 * spells) compared with a full web/PDF rulebook, but it gives the copilot a
 * deterministic baseline when the user's workspace does not contain one. */
export function builtinRulesReferenceRoot(): string | null {
  if (process.env.DMAPP_DISABLE_BUILTIN_RULES === '1') return null
  const candidates = [
    ...(process.resourcesPath ? [join(process.resourcesPath, 'assistant', 'reference', BUILTIN_RULES_PREFIX)] : []),
    join(process.cwd(), 'assistant', 'reference', BUILTIN_RULES_PREFIX),
    join(__dirname, '..', '..', 'assistant', 'reference', BUILTIN_RULES_PREFIX)
  ]
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isDirectory()) return candidate
    } catch {
      /* try the next packaging/development location */
    }
  }
  return null
}

/** Resolve a citation emitted from the bundled corpus. The prefix is virtual;
 * it is intentionally not a workspace-relative path. */
export function resolveBuiltinRulesReference(rel: string): string | null {
  const prefix = `${BUILTIN_RULES_PREFIX}/`
  if (!rel.startsWith(prefix) || rel.includes('..')) return null
  const root = builtinRulesReferenceRoot()
  if (!root) return null
  const abs = join(root, rel.slice(prefix.length))
  try {
    const realRoot = realpathSync(root)
    const realAbs = realpathSync(abs)
    const relInside = relative(realRoot, realAbs)
    if (relInside === '..' || relInside.startsWith('../') || isAbsolute(relInside)) return null
    return realAbs
  } catch {
    return null
  }
}

// dm-screen directories are tooling noise for the campaign sidebar, but they are
// first-class rules references for this retrieval layer.
const RULES_IGNORED_DIRS = new Set(
  [...IGNORED_DIRS].filter((name) => name !== 'dm-screen' && name !== 'DM screen')
)

interface ClassifiedSource {
  file: CampaignFile
  kind: RulesSourceKind
  classification: RulesSourceClassification
}

interface RulesDocRow {
  rel: string
  kind: RulesSourceKind
  owner_campaign: string
  rule_like: number
  mtime: number
  size: number
  status: string
  error: string
  format_version: number
}

interface RulesFtsRow {
  text: string
  heading: string
  file: string
  line_start: number
  line_end: number
  page: number
  kind: RulesSourceKind
  owner_campaign: string
  rule_like: number
  source_priority: number
  /** sqlite bm25 (more negative = better); absent in JS fallback scans */
  bm?: number
}

interface PdfCacheRow {
  text: string
  pages: number
}

let pdftotextAvailability: boolean | null = null
let pdftotextVersion = ''

/** test hook: PATH is process-global, so tests reset this memo before hiding
 * or restoring pdftotext. Production code simply benefits from the memo. */
export function resetRulesPdfDetectionForTests(): void {
  pdftotextAvailability = null
  pdftotextVersion = ''
}

async function detectPdftotext(): Promise<boolean> {
  if (pdftotextAvailability !== null) return pdftotextAvailability
  try {
    const { stdout, stderr } = await execFileAsync('pdftotext', ['-v'], { timeout: 5000 })
    const first = `${stdout ?? ''}${stderr ?? ''}`.split('\n')[0]?.trim() ?? ''
    pdftotextVersion = first
    pdftotextAvailability = true
  } catch {
    pdftotextVersion = ''
    pdftotextAvailability = false
  }
  return pdftotextAvailability
}

function scanBuiltinRulesFiles(): ClassifiedSource[] {
  const root = builtinRulesReferenceRoot()
  if (!root) return []
  return scanDir(root, '.', 0, { ignoredDirs: new Set(), ignoredDirPrefixes: [] })
    .filter((file) => file.kind === 'markdown' && BUILTIN_RULE_FILES.has(file.name))
    .map((file) => ({
      file: { ...file, rel: `${BUILTIN_RULES_PREFIX}/${file.rel}` },
      kind: file.kind as RulesSourceKind,
      classification: {
        ownerCampaign: '.',
        ruleLike: true,
        eligible: true,
        scope: 'global' as const,
        priority: 1
      }
    }))
}

function scanRulesFiles(root: string, campaign: string): ClassifiedSource[] {
  return scanDir(root, '.', RULES_SCAN_DEPTH, { ignoredDirs: RULES_IGNORED_DIRS })
    .filter((f) => f.kind === 'markdown' || f.kind === 'pdf')
    .map((f) => {
      const kind = f.kind as RulesSourceKind
      return {
        file: f,
        kind,
        classification: classifyRulesSource(f.rel, kind, campaign)
      }
    })
    .filter((source) => {
      const filename = source.file.name.toLowerCase()
      // dm-screen directories are valuable rules references, but they also
      // contain image-generation prompts as .txt. Those are tooling inputs,
      // not rules/lore passages the agent should cite.
      if (filename.startsWith('prompt-')) return false
      // scanDir treats .txt as markdown for lore compatibility. In the rules
      // corpus, however, arbitrary campaign .txt files are usually generation
      // notes/extraction artifacts; keep them only when the deterministic path
      // itself says they are rules/reference material.
      if (filename.endsWith('.txt') && !source.classification.ruleLike) return false
      return true
    })
}

/** markdown is cheap and always indexed first; PDF conversion work is ordered
 * so current-campaign and rule-like PDFs reach the bounded conversion budget
 * before unrelated large character/reference exports. */
function compareSources(currentCampaign: string): (a: ClassifiedSource, b: ClassifiedSource) => number {
  const pdfGroup = (s: ClassifiedSource): number => {
    if (s.kind === 'markdown') return 0
    if (s.classification.ownerCampaign === currentCampaign) return 1
    if (s.classification.ruleLike) return 2
    return 3
  }
  return (a, b) =>
    pdfGroup(a) - pdfGroup(b) ||
    a.file.size - b.file.size ||
    a.file.rel.localeCompare(b.file.rel, 'cs')
}

function readFreshPdfCache(rel: string, mtime: number, size: number): PdfCacheRow | null {
  const row = getDb()
    .prepare(
      `SELECT text, pages FROM rules_pdf_cache
       WHERE rel = ? AND mtime = ? AND size = ? AND converter_version LIKE ?`
    )
    .get(rel, mtime, size, `${PDF_CACHE_FORMAT}%`) as PdfCacheRow | undefined
  return row ?? null
}

function storePdfCache(rel: string, mtime: number, size: number, text: string): void {
  const pages = text.split('\f').filter((p) => p.trim()).length
  getDb()
    .prepare(
      `INSERT INTO rules_pdf_cache (rel, mtime, size, text, pages, converter_version)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(rel) DO UPDATE SET
         mtime = excluded.mtime,
         size = excluded.size,
         text = excluded.text,
         pages = excluded.pages,
         converter_version = excluded.converter_version,
         created_at = datetime('now')`
    )
    .run(rel, mtime, size, text, pages, `${PDF_CACHE_FORMAT}; ${pdftotextVersion || 'unknown'}`)
}

function writeDocumentChunks(
  source: ClassifiedSource,
  mtime: number,
  size: number,
  chunks: ReferenceChunk[],
  status: 'ok' | 'missing-converter' | 'pending' | 'error',
  error = ''
): void {
  const db = getDb()
  const rel = source.file.rel
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM rules_fts WHERE file = ?').run(rel)
    const insert = db.prepare(
      `INSERT INTO rules_fts
       (text, heading, file, line_start, line_end, page, kind, owner_campaign, rule_like)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    for (const chunk of chunks) {
      insert.run(
        chunk.text,
        chunk.heading,
        rel,
        chunk.startLine,
        chunk.endLine,
        chunk.page ?? 0,
        source.kind,
        source.classification.ownerCampaign,
        source.classification.ruleLike ? 1 : 0
      )
    }
    db.prepare(
      `INSERT INTO rules_doc
       (rel, kind, owner_campaign, rule_like, mtime, size, status, error, format_version, indexed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(rel) DO UPDATE SET
         kind = excluded.kind,
         owner_campaign = excluded.owner_campaign,
         rule_like = excluded.rule_like,
         mtime = excluded.mtime,
         size = excluded.size,
         status = excluded.status,
         error = excluded.error,
         format_version = excluded.format_version,
         indexed_at = datetime('now')`
    ).run(
      rel,
      source.kind,
      source.classification.ownerCampaign,
      source.classification.ruleLike ? 1 : 0,
      mtime,
      size,
      status,
      error,
      RULES_INDEX_FORMAT_VERSION
    )
  })
  tx()
}

function indexMarkdownSource(source: ClassifiedSource, mtime: number, size: number): void {
  const text = readFileSync(source.file.abs, 'utf-8')
  writeDocumentChunks(source, mtime, size, chunkMarkdown(text), 'ok')
}

async function convertPdf(abs: string): Promise<string> {
  // Deliberately no -layout: on multi-column reference sheets it interleaves
  // unrelated columns into one physical line, which corrupts chunk semantics.
  // poppler's default reading order is much better for retrieval and citations.
  const { stdout } = await execFileAsync('pdftotext', ['-enc', 'UTF-8', abs, '-'], {
    timeout: PDF_TIMEOUT_MS,
    maxBuffer: PDF_MAX_BUFFER
  })
  const text = String(stdout ?? '').replace(/\0/g, '')
  if (!text.trim()) throw new Error('pdftotext vrátil prázdný text (možná scan bez textové vrstvy)')
  return text
}

async function indexPdfSource(
  source: ClassifiedSource,
  mtime: number,
  size: number,
  converterAvailable: boolean,
  conversionBudget: { used: number }
): Promise<{ state: 'ok' | 'missing' | 'error' | 'deferred'; error?: string }> {
  const rel = source.file.rel
  const cached = readFreshPdfCache(rel, mtime, size)
  let text = cached?.text ?? ''
  if (!text) {
    if (!converterAvailable) {
      writeDocumentChunks(source, mtime, size, [], 'missing-converter', 'pdftotext není dostupný')
      return { state: 'missing' }
    }
    if (conversionBudget.used >= MAX_NEW_PDF_CONVERSIONS_PER_REFRESH) {
      // Mark the current file signature as pending instead of serving chunks
      // converted from an older signature. The next search/refresh picks the
      // file up, so first-time PDF indexing is incremental rather than a
      // multi-minute stall in the middle of a live session.
      writeDocumentChunks(source, mtime, size, [], 'pending', 'čeká na postupnou konverzi')
      return { state: 'deferred' }
    }
    conversionBudget.used++
    try {
      text = await convertPdf(source.file.abs)
      storePdfCache(rel, mtime, size, text)
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 500)
      writeDocumentChunks(source, mtime, size, [], 'error', message)
      return { state: 'error', error: `${rel}: ${message}` }
    }
  }
  const chunks = chunkPdfText(text)
  if (!chunks.length) {
    const message = 'z PDF se nepodařilo vytvořit žádný textový chunk'
    writeDocumentChunks(source, mtime, size, [], 'error', message)
    return { state: 'error', error: `${rel}: ${message}` }
  }
  writeDocumentChunks(source, mtime, size, chunks, 'ok')
  return { state: 'ok' }
}

function countCorpusRows(campaign: string): { kind: RulesSourceKind; status: string; n: number }[] {
  return getDb()
    .prepare(
      `SELECT kind, status, COUNT(*) AS n FROM rules_doc
       WHERE owner_campaign = ? OR owner_campaign = '.' OR rule_like = 1 OR kind = 'pdf'
       GROUP BY kind, status`
    )
    .all(campaign) as { kind: RulesSourceKind; status: string; n: number }[]
}

/** persistent conversion/read errors for the current corpus. Errors are sticky
 * per file signature, so surfacing only errors from this refresh would make the
 * status look healed on the next no-op refresh even though files stay skipped. */
function persistentCorpusErrors(campaign: string, limit: number): string[] {
  return (getDb()
    .prepare(
      `SELECT rel, error FROM rules_doc
       WHERE status = 'error' AND error != ''
         AND (owner_campaign = ? OR owner_campaign = '.' OR rule_like = 1 OR kind = 'pdf')
       ORDER BY indexed_at DESC
       LIMIT ?`
    )
    .all(campaign, limit) as { rel: string; error: string }[])
    .map((r) => `${r.rel}: ${r.error}`)
}

function emptyStatus(): RulesIndexStatus {
  return {
    scannedFiles: 0,
    eligibleFiles: 0,
    reindexedFiles: 0,
    indexedFiles: 0,
    pdfFiles: 0,
    indexedPdfFiles: 0,
    skippedPdfFiles: 0,
    pendingPdfFiles: 0,
    pdftotextAvailable: null,
    errors: []
  }
}

async function refreshRulesIndexUncached(campaign: string): Promise<RulesIndexStatus> {
  const root = getSettings().workspaceRoot
  // Never treat a temporarily missing/unmounted workspace as “all files
  // deleted”; that would destroy the persistent index and PDF conversion cache.
  let rootIsDirectory = false
  try {
    rootIsDirectory = existsSync(root) && statSync(root).isDirectory()
  } catch {
    rootIsDirectory = false
  }
  if (!rootIsDirectory) {
    const status = emptyStatus()
    status.errors = [`workspace root není dostupný: ${root}`]
    return status
  }
  const scanned = [...scanRulesFiles(root, campaign), ...scanBuiltinRulesFiles()]
  const eligible = scanned.filter((s) => s.classification.eligible).sort(compareSources(campaign))
  const db = getDb()
  const known = new Map(
    (db.prepare('SELECT rel, kind, owner_campaign, rule_like, mtime, size, status, error, format_version FROM rules_doc').all() as RulesDocRow[])
      .map((r) => [r.rel, r])
  )
  const seen = new Set(scanned.map((s) => s.file.rel))
  const hasPdf = eligible.some((s) => s.kind === 'pdf')
  const pdfAvailable = hasPdf ? await detectPdftotext() : null
  const conversionBudget = { used: 0 }
  const errors: string[] = []
  let reindexed = 0

  for (const source of eligible) {
    let mtime = 0
    let size = source.file.size
    try {
      const st = statSync(source.file.abs)
      mtime = Math.floor(st.mtimeMs)
      size = st.size
    } catch {
      continue
    }
    const prev = known.get(source.file.rel)
    const unchanged =
      prev !== undefined &&
      prev.mtime === mtime &&
      prev.size === size &&
      prev.format_version === RULES_INDEX_FORMAT_VERSION
    // Conversion/read errors are treated as persistent for the same file
    // signature; otherwise every rules query would repeatedly pay the same
    // failing pdftotext/IO cost during a live session. Editing the file resets
    // the signature and naturally retries. missing-converter is not sticky —
    // installing pdftotext or gaining a cache entry must heal it.
    if (unchanged && (prev.status === 'ok' || prev.status === 'error')) continue

    if (source.kind === 'markdown') {
      try {
        indexMarkdownSource(source, mtime, size)
        reindexed++
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        try {
          writeDocumentChunks(source, mtime, size, [], 'error', message.slice(0, 500))
        } catch {
          /* DB error reporting is best-effort */
        }
        errors.push(`${source.file.rel}: ${message.slice(0, 500)}`)
      }
      continue
    }

    const result = await indexPdfSource(source, mtime, size, pdfAvailable === true, conversionBudget)
    if (result.state === 'ok') reindexed++
    if (result.error) errors.push(result.error)
  }

  // Drop files which disappeared from the workspace. This is intentionally
  // independent of eligibility — a file can be indexed while current and then
  // become ineligible after a campaign switch, but deletion must always win.
  const tx = db.transaction(() => {
    for (const rel of known.keys()) {
      if (seen.has(rel)) continue
      db.prepare('DELETE FROM rules_fts WHERE file = ?').run(rel)
      db.prepare('DELETE FROM rules_doc WHERE rel = ?').run(rel)
      db.prepare('DELETE FROM rules_pdf_cache WHERE rel = ?').run(rel)
    }
  })
  tx()

  const counts = countCorpusRows(campaign)
  const count = (kind: RulesSourceKind | null, statuses: string[]): number =>
    counts
      .filter((r) => (!kind || r.kind === kind) && statuses.includes(r.status))
      .reduce((sum, r) => sum + r.n, 0)
  const pdfFiles = eligible.filter((s) => s.kind === 'pdf').length
  const indexedPdfFiles = count('pdf', ['ok'])
  const skippedPdfFiles = count('pdf', ['missing-converter', 'error'])
  const status = emptyStatus()
  status.scannedFiles = scanned.length
  status.eligibleFiles = eligible.length
  status.reindexedFiles = reindexed
  status.indexedFiles = count(null, ['ok'])
  status.pdfFiles = pdfFiles
  status.indexedPdfFiles = indexedPdfFiles
  status.skippedPdfFiles = skippedPdfFiles
  status.pendingPdfFiles = Math.max(0, pdfFiles - indexedPdfFiles - skippedPdfFiles)
  status.pdftotextAvailable = pdfAvailable
  status.errors = [...new Set([...errors, ...persistentCorpusErrors(campaign, MAX_STATUS_ERRORS)])].slice(
    0,
    MAX_STATUS_ERRORS
  )
  return status
}

const refreshInFlight = new Map<string, Promise<RulesIndexStatus>>()

/** Bring the rules corpus up to date for a campaign. Concurrent searches share
 * one refresh instead of duplicating filesystem scans and PDF conversions. */
export function refreshRulesIndex(campaign: string): Promise<RulesIndexStatus> {
  const key = campaign || '.'
  const existing = refreshInFlight.get(key)
  if (existing) return existing
  const promise = refreshRulesIndexUncached(key).finally(() => refreshInFlight.delete(key))
  refreshInFlight.set(key, promise)
  return promise
}

const SOURCE_PRIORITY_CASE = `CASE
  WHEN kind = 'markdown' AND owner_campaign = ? THEN 0
  WHEN rule_like = 1 THEN 1
  WHEN kind = 'pdf' OR owner_campaign = '.' THEN 2
  ELSE 3
END`

const ELIGIBLE_CORPUS_WHERE = `(owner_campaign = ? OR owner_campaign = '.' OR rule_like = 1 OR kind = 'pdf')`

function queryFtsRows(campaign: string, match: string, limit: number): RulesFtsRow[] | null {
  try {
    return getDb()
      .prepare(
        `SELECT text, heading, file, line_start, line_end, page, kind, owner_campaign, rule_like,
                ${SOURCE_PRIORITY_CASE} AS source_priority,
                bm25(rules_fts) AS bm
         FROM rules_fts
         WHERE rules_fts MATCH ? AND ${ELIGIBLE_CORPUS_WHERE}
         ORDER BY rank
         LIMIT ?`
      )
      .all(campaign, match, campaign, limit) as RulesFtsRow[]
  } catch {
    return null
  }
}

function eligibleRowsForFallback(campaign: string): RulesFtsRow[] {
  try {
    return getDb()
      .prepare(
        `SELECT text, heading, file, line_start, line_end, page, kind, owner_campaign, rule_like,
                ${SOURCE_PRIORITY_CASE} AS source_priority
         FROM rules_fts
         WHERE ${ELIGIBLE_CORPUS_WHERE}
         ORDER BY source_priority, file, line_start
         LIMIT ?`
      )
      .all(campaign, campaign, FALLBACK_ROW_CAP) as RulesFtsRow[]
  } catch {
    return []
  }
}

/** JS substring/token fallback used when MATCH cannot express the query or the
 * FTS query itself fails. It is not the primary ranking path — just a graceful
 * degradation that keeps exact phrase/substring searches useful. */
function fallbackRows(campaign: string, query: string): RulesFtsRow[] {
  const phrase = foldSearchText(query).replace(/\s+/g, ' ').trim()
  const tokens = tokenizeSearchQuery(query)
  if (!tokens.length && phrase.length < 2) return []
  const scored: { row: RulesFtsRow; score: number }[] = []
  for (const row of eligibleRowsForFallback(campaign)) {
    const haystack = foldSearchText(`${row.heading}\n${row.text}`)
    const phraseHit = phrase.length >= 2 && haystack.includes(phrase)
    const matched = tokens.filter((t) => haystack.includes(t)).length
    const required = tokens.length > 1 ? Math.ceil(tokens.length / 2) : 1
    if (!phraseHit && matched < required) continue
    let score = matched * 10 - row.source_priority * 2
    if (phraseHit) score += 100
    if (row.heading && tokens.some((t) => foldSearchText(row.heading).includes(t))) score += 5
    scored.push({ row, score })
  }
  return scored
    .sort((a, b) => b.score - a.score || a.row.file.localeCompare(b.row.file, 'cs') || a.row.line_start - b.row.line_start)
    .map((s) => s.row)
}

function rowToHit(row: RulesFtsRow, campaign: string): RulesHit {
  return {
    file: row.file,
    line: row.kind === 'markdown' && row.line_start > 0 ? row.line_start : undefined,
    endLine: row.kind === 'markdown' && row.line_end > 0 ? row.line_end : undefined,
    page: row.kind === 'pdf' && row.page > 0 ? row.page : undefined,
    heading: row.heading || undefined,
    text: row.text,
    kind: row.kind,
    scope: row.kind === 'markdown' && row.owner_campaign === campaign ? 'campaign' : 'global',
    ruleLike: row.rule_like === 1,
    sourcePriority: row.source_priority
  }
}

/**
 * Hybrid deterministic ranking. SQLite BM25 measures actual lexical relevance;
 * source tiers are a bounded boost rather than an absolute partition. That keeps
 * current-campaign homebrew ahead in close calls while still allowing a much
 * more relevant PHB/DM-screen/character-PDF passage to beat weak campaign noise.
 */
function hybridRowScore(row: RulesFtsRow, query: string): number {
  const bmRelevance = row.bm === undefined ? 0 : -row.bm
  const sourceBoost = row.source_priority === 0 ? 0.9 : row.source_priority === 1 ? 0.35 : 0.1
  const tokens = tokenizeSearchQuery(query)
  const haystack = foldSearchText(`${row.heading}\n${row.text}`)
  const matched = tokens.filter((t) => haystack.includes(t)).length
  const coverage = tokens.length ? matched / tokens.length : 0
  const phrase = foldSearchText(query).replace(/\s+/g, ' ').trim()
  let score = bmRelevance + sourceBoost + coverage * 0.45
  if (phrase.length >= 4 && haystack.includes(phrase)) score += 0.45
  if (row.heading && tokens.some((t) => foldSearchText(row.heading).includes(t))) score += 0.2
  return score
}

function rankHybridRows(rows: RulesFtsRow[], query: string): RulesFtsRow[] {
  return rows
    .map((row) => ({ row, score: hybridRowScore(row, query) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.row.source_priority - b.row.source_priority ||
        (a.row.bm ?? 0) - (b.row.bm ?? 0) ||
        a.row.file.localeCompare(b.row.file, 'cs') ||
        a.row.line_start - b.row.line_start
    )
    .map((s) => s.row)
}

/** Exact duplicate exports/print variants are common in DM-screen workspaces.
 * Keep the best-ranked citation for an identical chunk instead of spending the
 * small LLM context budget on the same text two or three times. Overlapping
 * chunks are intentionally not deduplicated — their bodies differ. */
function dedupeExactRows(rows: RulesFtsRow[]): RulesFtsRow[] {
  const seen = new Set<string>()
  const out: RulesFtsRow[] = []
  for (const row of rows) {
    const key = foldSearchText(row.text).replace(/\s+/g, ' ').trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(row)
  }
  return out
}

export function searchCachedRules(campaign: string, query: string, limit = 3): RulesHit[] {
  return searchIndexedRows(campaign, query, Math.max(1, Math.min(limit, 8))).map(r => rowToHit(r, campaign))
}

function searchIndexedRows(campaign: string, query: string, limit: number): RulesFtsRow[] {
  const tokens = tokenizeSearchQuery(query)
  if (!tokens.length) return dedupeExactRows(fallbackRows(campaign, query)).slice(0, limit)
  // Hybrid rescoring needs a wider candidate pool than the user-visible limit;
  // otherwise a strict lexical ordering could hide the best global PDF passage.
  const candidateLimit = Math.max(24, limit * 4)
  const andMatch = buildRulesFtsQuery(query, 'and')
  let rows: RulesFtsRow[] | null = andMatch ? queryFtsRows(campaign, andMatch, candidateLimit) : null
  // Natural-language questions are lossy even after stopword removal. If the
  // precise AND query has no answer, retry as ranked OR before the substring
  // fallback; this keeps recall without diluting successful precise searches.
  if ((!rows || rows.length === 0) && tokens.length > 1) {
    const orMatch = buildRulesFtsQuery(query, 'or')
    rows = orMatch ? queryFtsRows(campaign, orMatch, candidateLimit) : null
  }
  if (rows && rows.length) return dedupeExactRows(rankHybridRows(rows, query)).slice(0, limit)
  return dedupeExactRows(fallbackRows(campaign, query)).slice(0, limit)
}

/** Refresh incrementally, then search the persistent rules/reference corpus. */
export async function searchRulesReference(
  campaign: string,
  query: string,
  limit = 8
): Promise<RulesSearchResult> {
  const status = await refreshRulesIndex(campaign || '.')
  const safeLimit = Math.max(1, Math.min(Math.floor(limit) || 8, 12))
  if (!query.trim()) return { hits: [], status }
  const rows = searchIndexedRows(campaign || '.', query, safeLimit)
  return { hits: rows.map((r) => rowToHit(r, campaign || '.')), status }
}

/** compact Czech/plaintext rendering for the LLM tool response. It deliberately
 * includes grounding instructions in the observation itself, because small local
 * models otherwise tend to treat retrieval output as optional trivia. */
export function formatRulesSearchForLlm(result: RulesSearchResult, query: string): string {
  const notes: string[] = []
  const s = result.status
  if (s.pdfFiles > 0) {
    if (s.pdftotextAvailable === false) {
      notes.push(
        `PDF poznámka: systémový pdftotext není dostupný — indexováno ${s.indexedPdfFiles}/${s.pdfFiles} PDF (fungují jen dříve cacheované konverze).`
      )
    } else if (s.indexedPdfFiles < s.pdfFiles) {
      const parts = [`PDF poznámka: indexováno ${s.indexedPdfFiles}/${s.pdfFiles} PDF`]
      if (s.pendingPdfFiles) parts.push(`${s.pendingPdfFiles} čeká na postupnou konverzi`)
      if (s.skippedPdfFiles) parts.push(`${s.skippedPdfFiles} přeskočeno kvůli chybě`)
      notes.push(`${parts.join(', ')}.`)
    }
  }
  if (s.errors.length) {
    notes.push(`Indexační chyby: ${s.errors.slice(0, 2).join(' | ')}`)
  }

  if (!result.hits.length) {
    return [
      ...notes,
      'Nic nenalezeno v pravidlovém/reference indexu. Pokud jde o pravidlo, výslovně řekni, že relevantní pasáž nebyla nalezena, případně odpověz jen obecnou nejistou radou — nikdy si nevymýšlej citaci ani přesné znění.'
    ]
      .filter(Boolean)
      .join('\n')
  }

  const lines = result.hits.map((hit, i) => {
    const excerpt = excerptAroundQuery(hit.text, query, 700)
    return `[${i + 1}] ${formatRulesCitation(hit)}\n${excerpt}`
  })
  return [
    ...notes,
    'NALEZENÉ REFERENCE PASÁŽE — pravidlovou odpověď zakotvi v těchto citacích (soubor:řádky/sekce nebo strana PDF). Nepoužívej je jako výmluvu pro halucinaci: když pasáže otázku nezodpovídají, řekni nejistotu.',
    ...lines
  ]
    .filter(Boolean)
    .join('\n\n')
}
