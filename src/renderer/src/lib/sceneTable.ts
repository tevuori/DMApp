import type { DocMonsterRef } from '../../../shared/types'

export interface SceneReference {
  label: string
  target: string
  kind: 'image' | 'link'
}

export interface SceneTableSummary {
  monsters: string[]
  references: SceneReference[]
  subsections: string[]
  readAloudCount: number
  readAloudPreview: string | null
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/[*_`~]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function basename(target: string): string {
  const clean = target.split(/[?#]/)[0]
  return clean.split('/').filter(Boolean).pop() || clean
}

function looksLikeImage(target: string): boolean {
  return /\.(?:png|jpe?g|webp|gif|avif|svg)(?:[?#].*)?$/i.test(target.trim())
}

/**
 * Monster labels for one h2 scene. Prefer precise encounter-table mentions
 * (`encounters[]`) over the legacy first-section fallback so a monster reused
 * in multiple scenes appears in every relevant scene exactly once.
 */
export function monsterMentionsForScene(monsters: DocMonsterRef[], anchor: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const monster of monsters) {
    let count = 0
    let mentioned = false
    for (const encounter of monster.encounters ?? []) {
      if (encounter.sectionAnchor !== anchor) continue
      count += Math.max(0, encounter.count)
      mentioned = true
    }
    if (!mentioned && monster.sectionAnchor === anchor) {
      count = monster.count ?? 0
      mentioned = true
    }
    if (!mentioned) continue
    const label = count > 0 ? `${monster.name}×${count}` : monster.name
    const key = label.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(label)
    }
  }
  return out
}

/** Extract compact structural information from one markdown section. */
export function summarizeSceneMarkdown(sectionMarkdown: string): Omit<SceneTableSummary, 'monsters'> {
  const references: SceneReference[] = []
  const referenceKeys = new Set<string>()
  const subsections: string[] = []
  let readAloudCount = 0
  let readAloudPreview: string | null = null
  let inFence = false
  let inQuote = false

  for (const line of sectionMarkdown.split('\n')) {
    if (/^```/.test(line.trim())) {
      inFence = !inFence
      inQuote = false
      continue
    }
    if (inFence) continue

    const heading = line.match(/^(#{3,6})\s+(.+?)\s*$/)
    if (heading) {
      const text = stripInlineMarkdown(heading[2])
      if (text && !subsections.includes(text)) subsections.push(text)
    }

    const quote = line.match(/^\s*>\s?(.*)$/)
    if (quote) {
      if (!inQuote) {
        readAloudCount++
        const preview = stripInlineMarkdown(quote[1])
        if (!readAloudPreview && preview) readAloudPreview = preview
      } else if (!readAloudPreview) {
        const preview = stripInlineMarkdown(quote[1])
        if (preview) readAloudPreview = preview
      }
      inQuote = true
    } else if (line.trim()) {
      inQuote = false
    }

    // One regex handles both image embeds and normal markdown links; image-like
    // link targets are surfaced as images because at the table they are usually maps.
    for (const match of line.matchAll(/(!?)\[([^\]]*)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)) {
      const isEmbed = match[1] === '!'
      const label = stripInlineMarkdown(match[2]) || basename(match[3])
      const target = match[3].trim()
      const kind: SceneReference['kind'] = isEmbed || looksLikeImage(target) ? 'image' : 'link'
      const key = `${kind}:${target}`
      if (!target || referenceKeys.has(key)) continue
      referenceKeys.add(key)
      references.push({ label, target, kind })
    }
  }

  return { references, subsections, readAloudCount, readAloudPreview }
}

/** Aggregate everything the compact „Nyní na stole“ card can derive locally. */
export function buildSceneTableSummary(
  sectionMarkdown: string,
  monsters: DocMonsterRef[],
  anchor: string
): SceneTableSummary {
  return {
    monsters: monsterMentionsForScene(monsters, anchor),
    ...summarizeSceneMarkdown(sectionMarkdown)
  }
}
