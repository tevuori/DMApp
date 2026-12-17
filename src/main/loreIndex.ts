import { readFileSync, statSync } from 'fs'
import { grepLore, scanDir } from './campaigns'
import { getSettings } from './settings'
import { getDb } from './db'
import type { LoreHit } from '../shared/types'

/**
 * Persistent FTS5 index of all campaign markdown lines.
 * Incremental: `lore_doc` tracks mtime+size per file, only changed/new files
 * are re-parsed and files missing on disk are dropped. unicode61 tokenizer
 * with remove_diacritics=2 keeps matching diacritics-insensitive.
 */

interface FtsRow {
  text: string
  file: string
  line_no: number
  heading: string
}

function indexFile(campaign: string, rel: string, abs: string, mtime: number, size: number): void {
  const db = getDb()
  db.prepare('DELETE FROM lore_fts WHERE campaign = ? AND file = ?').run(campaign, rel)
  let lines: string[]
  try {
    lines = readFileSync(abs, 'utf-8').split('\n')
  } catch {
    return
  }
  const insert = db.prepare(
    'INSERT INTO lore_fts (text, file, line_no, heading, campaign) VALUES (?, ?, ?, ?, ?)'
  )
  let heading = ''
  let inFence = false
  const tx = db.transaction(() => {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (/^```/.test(line)) {
        inFence = !inFence
        continue
      }
      if (inFence) continue
      const h = line.match(/^#{1,3}\s+(.*)$/)
      if (h) heading = h[1].trim().replace(/\*\*|__|`|\[([^\]]*)\]\([^)]*\)/g, '$1')
      const text = line.trim()
      if (text) insert.run(text.slice(0, 500), rel, i + 1, heading, campaign)
    }
    db.prepare(
      `INSERT INTO lore_doc (campaign, rel, mtime, size) VALUES (?, ?, ?, ?)
       ON CONFLICT(campaign, rel) DO UPDATE SET mtime = excluded.mtime, size = excluded.size`
    ).run(campaign, rel, mtime, size)
  })
  tx()
}

/**
 * Bring the index up to date for one campaign. Cheap when nothing changed:
 * just readdir+stat per file. Returns number of reindexed files.
 */
export function refreshLoreIndex(campaign: string): number {
  const root = getSettings().workspaceRoot
  const files = scanDir(root, campaign, campaign === '.' ? 0 : 3).filter(
    (f) => f.kind === 'markdown'
  )
  const db = getDb()
  const known = new Map(
    (
      db.prepare('SELECT rel, mtime, size FROM lore_doc WHERE campaign = ?').all(campaign) as {
        rel: string
        mtime: number
        size: number
      }[]
    ).map((r) => [r.rel, r])
  )
  const seen = new Set<string>()
  let reindexed = 0
  for (const f of files) {
    seen.add(f.rel)
    let mtime = 0
    try {
      mtime = Math.floor(statSync(f.abs).mtimeMs)
    } catch {
      continue
    }
    const prev = known.get(f.rel)
    if (prev && prev.mtime === mtime && prev.size === f.size) continue
    try {
      indexFile(campaign, f.rel, f.abs, mtime, f.size)
      reindexed++
    } catch (err) {
      console.error('lore index failed for', f.rel, err)
    }
  }
  // drop files that disappeared from disk
  for (const rel of known.keys()) {
    if (!seen.has(rel)) {
      db.prepare('DELETE FROM lore_fts WHERE campaign = ? AND file = ?').run(campaign, rel)
      db.prepare('DELETE FROM lore_doc WHERE campaign = ? AND rel = ?').run(campaign, rel)
    }
  }
  return reindexed
}

/** build a safe FTS5 MATCH expression: whitespace tokens → `tok* AND tok*` */
export function buildFtsQuery(query: string): string | null {
  const tokens = query
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 2)
    .slice(0, 8)
  if (!tokens.length) return null
  // tokens are pure alphanumeric (split above) → safe as bare FTS prefix terms
  return tokens.map((t) => `${t}*`).join(' AND ')
}

/**
 * Full-text search over the persistent index. Refreshes the index first
 * (incremental — no-op when files are unchanged). Returns ranked hits with
 * file:line + heading context, max `limit`.
 */
export function searchLoreFts(campaign: string, query: string, limit = 100, indexedOnly = false): LoreHit[] {
  if (!indexedOnly) refreshLoreIndex(campaign)
  const match = buildFtsQuery(query)
  if (!match) return indexedOnly ? [] : grepLore(campaign, query)
  let rows: FtsRow[]
  try {
    rows = getDb()
      .prepare(
        `SELECT text, file, line_no, heading FROM lore_fts
         WHERE lore_fts MATCH ? AND campaign = ?
         ORDER BY rank LIMIT ?`
      )
      .all(match, campaign, limit) as FtsRow[]
  } catch {
    return indexedOnly ? [] : grepLore(campaign, query)
  }
  const hits = rows.map((r) => ({
    file: r.file,
    line: r.line_no,
    text: r.text.slice(0, 200),
    heading: r.heading || undefined
  }))
  // FTS is token/prefix-based — fall back to substring grep when it finds
  // nothing, so mid-word substrings keep working like the old grep search
  return hits.length > 0 || indexedOnly ? hits : grepLore(campaign, query)
}

/**
 * All mentions of one entity: search for the canonical name plus every alias,
 * merge + dedupe by file:line. This is what makes aliases one entity.
 */
export function entityMentions(campaign: string, names: string[], limit = 100): LoreHit[] {
  const seen = new Set<string>()
  const out: LoreHit[] = []
  for (const name of names) {
    for (const hit of searchLoreFts(campaign, name, limit)) {
      const key = `${hit.file}:${hit.line}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(hit)
      if (out.length >= limit) return out
    }
  }
  // stable-ish order: file then line
  return out.sort((a, b) => a.file.localeCompare(b.file, 'cs') || a.line - b.line)
}
