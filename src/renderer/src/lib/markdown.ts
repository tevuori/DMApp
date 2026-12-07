import type { DocMeta, NpcStub } from '../../../shared/types'

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[*_"']/g, '')
    .replace(/[^a-z0-9á-ž]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
}

/** Plain-text content of a markdown heading line (strip inline md) */
function headingText(raw: string): string {
  return raw
    .replace(/[*_`~]/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .trim()
}

const NON_NPC = /^(kámen|kyj|oštěp|útok|akce|bonus|loot|map|hook|poznám|jak |kdy |po |před |boss|fáze|dialog|soundtrack)/i

/** Headings that look like `Jméno — role` / monster names but are structural */
const STRUCT_HEADING =
  /read-?aloud|statblock|loot|secret|optional|\b20\d\d\b|škrtni|soundtrack|checklist|encounter|homebrew|actions|akce|\bnpc\b|traits|legendary/i

const CAP = 'A-ZÁ-ŽĚŠČŘŽÝÍÓŮÚĎŤŇ'
/** 1–3 words, each starting with an uppercase letter, no digits/dashes inside */
const NAME_RE = new RegExp(`^[${CAP}][^\\s—–()\\d]*(?:\\s+[${CAP}][^\\s—–()\\d]*){0,2}$`)
/** `Jméno — role` where Jméno passes NAME_RE */
const NPC_RE = new RegExp(`^([${CAP}][^\\s—–()]*(?:\\s+[${CAP}][^\\s—–()]*){0,2})\\s+[—–]\\s+(.+)$`)
/** `Jméno (poznámka)` — monster statblock heading convention */
const MON_PAREN_RE = /^([\p{L}][^()\n]{1,49}?)\s*\(([^)]+)\)\s*$/u

/** ASCII-only name → AIDEDD slug; Czech names aren't aidedd slugs → undefined */
function asciiSlug(name: string): string | undefined {
  return /[^\x00-\x7F]/.test(name) ? undefined : slugify(name)
}

/** `(reskin Goblin)` / `(Ogre)` → slug hint; other parens → undefined */
function parenSlugHint(paren: string | undefined): string | undefined {
  if (!paren) return undefined
  const m = paren.match(/reskin\s+(.+)/i)
  const cand = (m ? m[1] : paren).trim()
  return /^[A-Z][A-Za-z' -]{0,30}$/.test(cand) ? asciiSlug(cand) : undefined
}

const COUNT_TAIL = /\s+(voliteln\w*|obejiteln\w*|optional|ne\s+boj\w*|rezervn\w*)\s*$/gi

/** `## Bone Naga — finální boss (AideDD 2014 + homebrew)` / `## Bandit — AideDD 2014` */
const AIDEDD_HEADING = /^(.+?)\s+[—–]\s+(.*\baide ?dd\b.*)$/i

/** slug candidate: first segment before `/` or `(` — "Skeleton / Kostlivý" → skeleton */
function statblockSlug(name: string): string | undefined {
  const first = name.split('/')[0].split('(')[0].trim()
  return asciiSlug(first)
}

/**
 * Extract TOC headings, NPC candidates and monster references.
 * NPC: `### Jméno — role` where Jméno is 1–3 capitalized words (kills
 * "Read-aloud — výstup", "Loot tabulka — …", "Krysy u jezera — RP scéna").
 * Monsters: `### Name (reskin EnglishName)` / `### English Name` headings
 * and `N× Name` mentions in encounter tables.
 */
export function parseDocMeta(md: string): DocMeta {
  const headings: DocMeta['headings'] = []
  const npcs: NpcStub[] = []
  const scenes: DocMeta['scenes'] = []
  const monsters = new Map<string, DocMeta['monsters'][number]>()
  let lastH2Anchor = ''
  const mergeMonster = (
    name: string,
    slug?: string,
    encounter?: { count: number; sectionAnchor: string },
    anchor?: string,
    statblockAnchor?: string
  ): void => {
    const key = name.trim().toLowerCase()
    if (!key || key.length > 45 || STRUCT_HEADING.test(name)) return
    const prev = monsters.get(key)
    const encounters = [...(prev?.encounters ?? [])]
    if (encounter) encounters.push(encounter)
    const count = encounters.reduce((sum, e) => sum + e.count, 0) || undefined
    monsters.set(key, {
      name: name.trim(),
      slug: prev?.slug ?? slug,
      count,
      sectionAnchor: prev?.sectionAnchor ?? encounter?.sectionAnchor ?? lastH2Anchor,
      encounters: encounters.length ? encounters : undefined,
      anchor: prev?.anchor ?? anchor,
      statblockAnchor: prev?.statblockAnchor ?? statblockAnchor
    })
  }

  let inFence = false
  for (const line of md.split('\n')) {
    if (/^```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue

    // `4× Skeleton` mentions — encounter tables only (`|` rows), else prose noise
    if (/^\s*\|/.test(line)) {
      for (const m of line.matchAll(/\b(\d{1,2})\s*×\s*([\p{L}][^\n,;|/()[\]*]{0,44})/gu)) {
        const name = m[2].replace(COUNT_TAIL, '').trim()
        if (name.length >= 2) mergeMonster(name, asciiSlug(name), { count: Number(m[1]), sectionAnchor: lastH2Anchor })
      }
    }

    const h = line.match(/^(#{1,3})\s+(.*)$/)
    if (!h) continue
    const depth = h[1].length
    const text = headingText(h[2])
    const anchor = slugify(text)
    headings.push({ depth, text, anchor })
    if (depth === 2) {
      lastH2Anchor = anchor
      const scene = text.match(/^(\d+)\.\s*(.+)$/)
      if (scene) {
        let budgetMin: number | undefined
        for (const m of text.matchAll(/\(([^)]*)\)/g)) {
          const mm = m[1].match(/(\d+)\s*min/i)
          if (mm) {
            budgetMin = Number(mm[1])
            break
          }
        }
        scenes.push({
          num: Number(scene[1]),
          title: scene[2].trim(),
          anchor,
          budgetMin,
          optional: /voliteln|optional|odbočka|škrtni/i.test(text)
        })
      }
    }

    // statblock heading: `## Bone Naga — finální boss (AideDD 2014 + homebrew úpravy)`
    const sb = text.match(AIDEDD_HEADING)
    if (depth >= 2 && sb) {
      mergeMonster(sb[1].trim(), statblockSlug(sb[1]), undefined, anchor, anchor)
      continue
    }

    const npc = text.match(NPC_RE)
    if (depth === 3 && npc && !NON_NPC.test(npc[1]) && !STRUCT_HEADING.test(text)) {
      const name = npc[1].trim()
      if (!npcs.some((n) => n.name === name)) {
        npcs.push({ name, role: npc[2].trim(), anchor })
      }
      continue
    }

    // monster statblock heading: `### Water Weird`, `### Kamenný skřítek (reskin Goblin)`
    if (depth >= 2 && !/[—–]/.test(text) && !NON_NPC.test(text) && !STRUCT_HEADING.test(text)) {
      const paren = text.match(MON_PAREN_RE)
      if (paren) {
        const hint = parenSlugHint(paren[2])
        if (hint) mergeMonster(paren[1].trim(), hint, undefined, anchor)
      } else if (NAME_RE.test(text)) {
        mergeMonster(text, asciiSlug(text), undefined, anchor)
      }
    }
  }
  return { npcs, headings, monsters: [...monsters.values()], scenes }
}

/**
 * Extract the markdown text of one heading's section — from the heading line
 * until the next heading of the same or higher level. `anchor` is the
 * slugified heading text (same ids as rendered h1–h4).
 */
export function extractSection(md: string, anchor: string): string | null {
  const lines = md.split('\n')
  let inFence = false
  let start = -1
  let depth = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const h = line.match(/^(#{1,6})\s+(.*)$/)
    if (!h) continue
    if (start < 0) {
      if (slugify(headingText(h[2])) === anchor) {
        start = i
        depth = h[1].length
      }
    } else if (h[1].length <= depth) {
      return lines.slice(start, i).join('\n')
    }
  }
  return start < 0 ? null : lines.slice(start).join('\n')
}

/** Serialize React children to plain text (for heading ids) */
export function childrenToText(children: unknown): string {
  if (children == null || typeof children === 'boolean') return ''
  if (typeof children === 'string' || typeof children === 'number') return String(children)
  if (Array.isArray(children)) return children.map(childrenToText).join('')
  if (typeof children === 'object' && 'props' in (children as object)) {
    return childrenToText((children as { props: { children?: unknown } }).props.children)
  }
  return ''
}
