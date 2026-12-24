import { readdirSync, statSync, existsSync, readFileSync, realpathSync } from 'fs'
import { join, relative, extname, basename, posix, isAbsolute } from 'path'
import type { AudioFile, Campaign, CampaignFile, GalleryImage, GalleryScan, LoreHit } from '../shared/types'
import { getSettings } from './settings'

const MD = new Set(['.md', '.markdown', '.txt'])
const IMG = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'])
const PDF = new Set(['.pdf'])
const ARCHIVE_EXT = new Set([
  ...MD,
  ...IMG,
  ...PDF,
  '.mp3',
  '.ogg',
  '.wav',
  '.m4a',
  '.flac',
  '.opus',
  '.json',
  '.csv',
  '.xml',
  '.yaml',
  '.yml'
])

/** Directories that are tooling/projects, not campaign content */
export const IGNORED_DIRS = new Set([
  'node_modules', 'DMApp', 'DMmap', 'dungeon-revealer', 'dm-screen',
  'DM screen', 'data', 'nimblehold-analysis', 'nimblehold-reference',
  '3d-print', '.git', 'out', 'dist', 'build', 'src', 'public', 'server',
  'gemini-bridge', 'mapgen', '__pycache__',
  'dungeon-revealer-linux-x64', 'dungeon-revealer-linux-x64-map-assets'
])

/** Top-level dirs that are code/tooling projects — matched by prefix */
export const IGNORED_DIR_PREFIXES = ['DMmap-wt-', 'release', 'out-web']

export interface ScanDirOptions {
  /** callers with a different content/tooling boundary (rules reference scan)
   * may override the default campaign ignore list */
  ignoredDirs?: ReadonlySet<string>
  ignoredDirPrefixes?: readonly string[]
}

/** Files never listed/indexed — tooling notes or secrets */
const IGNORED_FILES = new Set([
  'dmpass.txt', 'checksums.txt', 'LICENSE', 'getPassword.sh',
  'AGENTS.md', 'CLAUDE.md', 'DECISIONS.md'
])

function kindOf(ext: string): CampaignFile['kind'] {
  if (MD.has(ext)) return 'markdown'
  if (IMG.has(ext)) return 'image'
  if (PDF.has(ext)) return 'pdf'
  return 'other'
}

export function scanDir(
  root: string,
  dir: string,
  depth: number,
  options: ScanDirOptions = {}
): CampaignFile[] {
  const ignoredDirs = options.ignoredDirs ?? IGNORED_DIRS
  const ignoredPrefixes = options.ignoredDirPrefixes ?? IGNORED_DIR_PREFIXES
  const out: CampaignFile[] = []
  const absDir = dir === '.' ? root : join(root, dir)
  let entries
  try {
    entries = readdirSync(absDir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    const abs = join(absDir, e.name)
    const rel = dir === '.' ? e.name : posix.join(dir, e.name)
    if (e.isDirectory()) {
      if (depth > 0 && !ignoredDirs.has(e.name) && !ignoredPrefixes.some((p) => e.name.startsWith(p)))
        out.push(...scanDir(root, rel, depth - 1, options))
      continue
    }
    if (IGNORED_FILES.has(e.name)) continue
    const ext = extname(e.name).toLowerCase()
    const kind = kindOf(ext)
    if (kind === 'other') continue
    try {
      const actualRel = relative(realpathSync(root), realpathSync(abs))
      if (actualRel === '..' || actualRel.startsWith('../') || actualRel.startsWith('..\\') || isAbsolute(actualRel)) continue
      out.push({ rel, name: basename(e.name), abs, kind, size: statSync(abs).size })
    } catch {
      /* skip */
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel, 'cs'))
}

export function scanCampaignArchiveFiles(campaign: string): CampaignFile[] {
  const root = getSettings().workspaceRoot
  const start = campaign === '.' ? root : join(root, campaign)
  const rootReal = realpathSync(root)
  const out: CampaignFile[] = []
  const walk = (absDir: string, relDir: string, depth: number): void => {
    let entries
    try {
      entries = readdirSync(absDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const abs = join(absDir, entry.name)
      const rel = relDir ? posix.join(relDir, entry.name) : entry.name
      if (entry.isDirectory()) {
        if (
          depth > 0 &&
          !IGNORED_DIRS.has(entry.name) &&
          !IGNORED_DIR_PREFIXES.some((prefix) => entry.name.startsWith(prefix))
        ) {
          walk(abs, rel, depth - 1)
        }
        continue
      }
      if (!entry.isFile() || IGNORED_FILES.has(entry.name)) continue
      const ext = extname(entry.name).toLowerCase()
      if (!ARCHIVE_EXT.has(ext)) continue
      try {
        const actualRel = relative(rootReal, realpathSync(abs))
        if (actualRel === '..' || actualRel.startsWith('../') || actualRel.startsWith('..\\') || isAbsolute(actualRel)) {
          continue
        }
        const fullRel = campaign === '.' ? rel : posix.join(campaign, rel)
        out.push({
          rel: fullRel,
          name: basename(entry.name),
          abs,
          kind: kindOf(ext),
          size: statSync(abs).size
        })
      } catch {
        /* skip files that disappear during the scan */
      }
    }
  }
  walk(start, '', campaign === '.' ? 0 : 3)
  return out.sort((a, b) => a.rel.localeCompare(b.rel, 'cs'))
}

/**
 * Campaign = top-level directory that contains at least one markdown file.
 * Root-level .md files (smer-kampane.md etc.) are grouped under "Kampaň".
 */
export function listCampaigns(): Campaign[] {
  const root = getSettings().workspaceRoot
  const campaigns: Campaign[] = []
  if (!existsSync(root)) return campaigns

  const rootFiles = scanDir(root, '.', 0)
  if (rootFiles.length > 0) {
    campaigns.push({ id: '.', name: 'Kampaň (root)', files: rootFiles })
  }

  for (const e of readdirSync(root, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name, 'cs')
  )) {
    if (
      !e.isDirectory() ||
      e.name.startsWith('.') ||
      IGNORED_DIRS.has(e.name) ||
      IGNORED_DIR_PREFIXES.some((p) => e.name.startsWith(p))
    )
      continue
    const files = scanDir(root, e.name, 3).filter((f) => !f.rel.includes('maps/zdroje'))
    if (files.some((f) => f.kind === 'markdown')) {
      campaigns.push({ id: e.name, name: e.name.toUpperCase(), files })
    }
  }
  return campaigns
}

/** diacritic/case-insensitive fold for Czech text matching */
const fold = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()

/**
 * Substring grep over all campaign markdown — fallback for queries the FTS
 * index can't express (single chars, mid-word substrings). The primary lore
 * search is the persistent FTS5 index in `loreIndex.ts`.
 */
export function grepLore(campaign: string, query: string): LoreHit[] {
  const root = getSettings().workspaceRoot
  const q = fold(query.trim())
  if (q.length < 2) return []
  const hits: LoreHit[] = []
  // '.' = workspace root files only; named campaigns scan their subtree
  const files = scanDir(root, campaign, campaign === '.' ? 0 : 3).filter(
    (f) => f.kind === 'markdown'
  )
  for (const f of files) {
    let heading: string | undefined
    let inFence = false
    let lines: string[]
    try {
      lines = readFileSync(f.abs, 'utf-8').split('\n')
    } catch {
      continue
    }
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (/^```/.test(line)) {
        inFence = !inFence
        continue
      }
      const h = line.match(/^#{1,3}\s+(.*)$/)
      if (h) heading = h[1].trim().replace(/\*\*|__|`|\[([^\]]*)\]\([^)]*\)/g, '$1')
      if (!inFence && fold(line).includes(q)) {
        hits.push({ file: f.rel, line: i + 1, text: line.trim().slice(0, 200), heading })
        if (hits.length >= 100) return hits
      }
    }
  }
  return hits
}

/**
 * Gallery scan: every image in the campaign + which markdown files link to it.
 * References are markdown links `](maps/x.png)` / `src="…"` resolved relative to
 * the linking document, so the map<->doc wiring is just normal md links.
 */
export function scanGallery(campaign: string): GalleryScan {
  const root = getSettings().workspaceRoot
  const files = scanDir(root, campaign, campaign === '.' ? 0 : 3).filter(
    (f) => !f.rel.includes('maps/zdroje')
  )
  const images = files.filter((f) => f.kind === 'image')
  const campPrefix = campaign === '.' ? '' : campaign + '/'
  const byRel = new Map<string, GalleryImage>()
  for (const f of images) {
    byRel.set(f.rel, {
      rel: f.rel,
      name: f.name,
      abs: f.abs,
      dir: f.rel.slice(campPrefix.length).replace(/[^/]+$/, '').replace(/\/$/, ''),
      size: f.size,
      refs: []
    })
  }
  const cleanHeading = (raw: string): string =>
    raw.trim().replace(/\*\*|__|`|\[([^\]]*)\]\([^)]*\)/g, '$1')
  for (const f of files) {
    if (f.kind !== 'markdown') continue
    let heading: string | undefined
    let inFence = false
    let lines: string[]
    try {
      lines = readFileSync(f.abs, 'utf-8').split('\n')
    } catch {
      continue
    }
    const mdDir = f.rel.replace(/[^/]+$/, '')
    for (const line of lines) {
      if (/^```/.test(line)) {
        inFence = !inFence
        continue
      }
      if (inFence) continue
      const h = line.match(/^#{1,3}\s+(.*)$/)
      if (h) heading = cleanHeading(h[1])
      for (const m of line.matchAll(/(?:\]\(|src=")([^")<>\s]+\.(?:png|jpe?g|gif|webp|svg))/gi)) {
        const target = decodeURIComponent(m[1])
        if (/^[a-z]+:/i.test(target)) continue
        const resolved = posix.join('/', mdDir, target).slice(1) // normalize ../ and ./
        const img = byRel.get(resolved)
        if (img && !img.refs.some((r) => r.file === f.rel && r.heading === heading)) {
          img.refs.push({ file: f.rel, heading })
        }
      }
    }
  }
  return { campaign, images: [...byRel.values()] }
}

const AUDIO_EXT = new Set(['.mp3', '.ogg', '.wav', '.m4a', '.flac', '.opus'])

/** Scan local playable audio in a campaign. Kept separate from the document
 * tree so ambient folders don't clutter the markdown sidebar. */
export function scanAudio(campaign: string): AudioFile[] {
  const root = getSettings().workspaceRoot
  const start = campaign === '.' ? root : join(root, campaign)
  if (!existsSync(start)) return []
  const out: AudioFile[] = []
  const walk = (absDir: string, relDir: string, depth: number): void => {
    let entries
    try {
      entries = readdirSync(absDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const abs = join(absDir, e.name)
      const rel = relDir ? posix.join(relDir, e.name) : e.name
      if (e.isDirectory()) {
        if (depth > 0 && !IGNORED_DIRS.has(e.name) && !IGNORED_DIR_PREFIXES.some((p) => e.name.startsWith(p))) {
          walk(abs, rel, depth - 1)
        }
        continue
      }
      if (!AUDIO_EXT.has(extname(e.name).toLowerCase())) continue
      try {
        const fullRel = campaign === '.' ? rel : posix.join(campaign, rel)
        out.push({
          rel: fullRel,
          name: basename(e.name),
          abs,
          dir: relDir,
          size: statSync(abs).size
        })
      } catch {
        /* skip disappearing files */
      }
    }
  }
  walk(start, '', campaign === '.' ? 1 : 4)
  return out.sort((a, b) => a.rel.localeCompare(b.rel, 'cs'))
}

export function resolveInWorkspace(relPath: string): string | null {
  if (typeof relPath !== 'string' || !relPath || isAbsolute(relPath)) return null
  try {
    const root = realpathSync(getSettings().workspaceRoot)
    const abs = realpathSync(join(root, relPath))
    const rel = relative(root, abs)
    if (rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) return null
    return abs
  } catch { return null }
}
