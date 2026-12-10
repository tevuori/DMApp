import type {
  DamagePart,
  MonsterAttack,
  MonsterSection,
  MonsterSectionItem,
  MonsterStatblock
} from '../shared/types'

export type {
  DamagePart,
  MonsterAttack,
  MonsterSection,
  MonsterSectionItem,
  MonsterStatblock
}

// ---- helpers ----

function stripTags(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&[lr]aquo;/g, '"')
    .replace(/&#039;|&rsquo;/g, "'")
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/\s+/g, ' ')
    .trim()
}

function normExpr(expr: string): string {
  return expr.replace(/\s+/g, '')
}

/** "2d6+3" with doubled dice count for crit → "4d6+3"; handles multi-part sums */
export function critExpr(expr: string): string {
  return expr.replace(/(\d+)d(\d+)/g, (_m, n, s) => `${parseInt(n, 10) * 2}d${s}`)
}


export interface MonsterIndexEntry {
  slug: string
  name: string
  cr: string
  crNum: number
  type: string
  size: string
  ac: string
  hp: string
  alignment: string
  source: string
}

let monsterIndexCache: { at: number; rows: MonsterIndexEntry[] } | null = null

function crNumber(cr: string): number {
  if (cr.includes('/')) {
    const [a, b] = cr.split('/').map(Number)
    return b ? a / b : 0
  }
  return Number(cr) || 0
}

/** Parse and cache the public AideDD monster index for fuzzy tool-driven lookup. */
export async function searchMonsterIndex(query: string, limit = 10): Promise<MonsterIndexEntry[]> {
  if (!monsterIndexCache || Date.now() - monsterIndexCache.at > 24 * 3600 * 1000) {
    const res = await fetch('https://www.aidedd.org/monster-dnd5/', { headers: { 'User-Agent': 'Mozilla/5.0 DMApp' } })
    if (!res.ok) throw new Error(`AideDD index HTTP ${res.status}`)
    const html = await res.text()
    const rows: MonsterIndexEntry[] = []
    const rowRe = /<tr><td class='nocel'.*?<a href='\.\.\/dnd\/monstres\.php\?vo=([a-z0-9-]+)'[^>]*>(.*?)<\/a><\/td>.*?<\/tr>/gs
    let m
    while ((m = rowRe.exec(html))) {
      const cells = [...m[0].matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((x) => stripTags(x[1]))
      rows.push({
        slug: m[1], name: stripTags(m[2]), cr: cells[4] ?? '', crNum: crNumber(cells[4] ?? ''),
        type: cells[5] ?? '', size: cells[6] ?? '', ac: cells[7] ?? '', hp: cells[8] ?? '',
        alignment: cells[10] ?? '', source: cells[12] ?? ''
      })
    }
    monsterIndexCache = { at: Date.now(), rows }
  }
  const q = query.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  const terms = q.split(/\s+/).filter(Boolean)
  return monsterIndexCache.rows
    .map((row) => {
      const hay = `${row.name} ${row.slug} ${row.type} ${row.size} ${row.alignment} ${row.source}`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      let score = terms.every((t) => hay.includes(t)) ? 10 : 0
      if (row.name.toLowerCase() === query.toLowerCase()) score += 30
      if (row.slug === q.replace(/\s+/g, '-')) score += 25
      for (const t of terms) if (row.name.toLowerCase().includes(t) || row.slug.includes(t)) score += 3
      const crMatch = q.match(/cr\s*(\d+(?:[./]\d+)?)/)
      if (crMatch && Math.abs(row.crNum - crNumber(crMatch[1].replace('.', '/'))) < 0.01) score += 8
      return { row, score }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.row.crNum - b.row.crNum)
    .slice(0, limit)
    .map((x) => x.row)
}

// ---- fetch ----

export function slugFromInput(input: string): string | null {
  const t = input.trim()
  const m = t.match(/vo=([a-z0-9-]+)/i)
  if (m) return m[1].toLowerCase()
  if (/^[a-z0-9][a-z0-9 -]*$/i.test(t)) return t.toLowerCase().replace(/\s+/g, '-')
  return null
}

export async function fetchMonster(slug: string): Promise<MonsterStatblock | { error: string }> {
  const url = `https://www.aidedd.org/dnd/monstres.php?vo=${encodeURIComponent(slug)}`
  let html: string
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 DMApp' } })
    if (!res.ok) return { error: `HTTP ${res.status}` }
    html = await res.text()
  } catch (err) {
    return { error: String(err) }
  }
  if (!html.includes('<h1>')) return { error: `Stránka pro "${slug}" nenalezena` }
  return parseStatblock(html, slug, url)
}

// ---- parse ----

function parseStatblock(html: string, slug: string, url: string): MonsterStatblock | { error: string } {
  const name = stripTags(html.match(/<h1>(.*?)<\/h1>/)?.[1] ?? slug)
  const typeLine = stripTags(html.match(/<div class='type'>(.*?)<\/div>/)?.[1] ?? '')

  const ac = stripTags(html.match(/Armor Class<\/strong>\s*([^<]+)/)?.[1] ?? '')
  const hpM = html.match(/Hit Points<\/strong>\s*(\d+)\s*\(([^)]*)\)/)
  const speed = stripTags(html.match(/Speed<\/strong>\s*([^<]+)/)?.[1] ?? '')

  const abilities: MonsterStatblock['abilities'] = {}
  const abRe = /<div class='carac'><strong>(\w+)<\/strong><br>(\d+)\s*\(([+-]?\d+)\)<\/div>/g
  let ab
  while ((ab = abRe.exec(html))) {
    abilities[ab[1].toLowerCase()] = { score: +ab[2], mod: +ab[3] }
  }

  // labeled extras (Saving Throws, Skills, Senses, Challenge, …)
  const extras: MonsterStatblock['extras'] = []
  const SKIP = new Set(['Armor Class', 'Hit Points', 'Speed'])
  const exRe = /<strong>([A-Z][A-Za-z ]+)<\/strong>\s*([^<]+?)(?=<br>|<\/|$)/g
  let ex
  while ((ex = exRe.exec(html))) {
    const label = ex[1].trim()
    if (!SKIP.has(label) && label.length < 30) {
      extras.push({ label, value: stripTags(ex[2]) })
    }
  }


  // sections: <div class='rub'>Title</div> … <p>…</p> …
  const sections: MonsterSection[] = []
  const rubRe = /<div class='rub'>(.*?)<\/div>/g
  const rubs: { title: string; idx: number }[] = []
  let r
  while ((r = rubRe.exec(html))) rubs.push({ title: stripTags(r[1]), idx: r.index })

  const parseItems = (chunk: string): MonsterSectionItem[] => {
    const items: MonsterSectionItem[] = []
    const pRe = /<p>(.*?)<\/p>/gs
    let p
    while ((p = pRe.exec(chunk))) {
      const raw = p[1]
      const itemName =
        raw.match(/<strong><em>([^<]+)<\/em><\/strong>\.?/)?.[1] ??
        raw.match(/<em><strong>([^<]+)<\/strong><\/em>\.?/)?.[1] ??
        ''
      const text = stripTags(raw)
      const attack = parseAttack(itemName, text)
      items.push({ name: itemName || text.slice(0, 40), text, attack })
    }
    return items
  }

  // AideDD puts passive traits before the first rubric heading (Actions,
  // Reactions, …). Keep them as a synthetic Traits section instead of dropping
  // them — they are part of the complete statblock.
  const firstContentEnd = rubs.length ? rubs[0].idx : html.indexOf("class='description'")
  const traits = parseItems(html.slice(0, firstContentEnd > 0 ? firstContentEnd : html.length))
  if (traits.length) sections.push({ title: 'Traits', items: traits })

  for (let i = 0; i < rubs.length; i++) {
    const start = rubs[i].idx
    const end = i + 1 < rubs.length ? rubs[i + 1].idx : html.indexOf("class='description'")
    const chunk = html.slice(start, end > start ? end : html.length)
    const items = parseItems(chunk)
    if (items.length) sections.push({ title: rubs[i].title, items })
  }

  const description = stripTags(html.match(/<div class='description'>(.*?)<\/div>/s)?.[1] ?? '')
  const imageUrl = html.match(/<img src='(https:\/\/www\.aidedd\.org\/dnd\/images\/[^']+)'/)?.[1]

  return {
    slug,
    name,
    typeLine,
    ac,
    hp: hpM ? +hpM[1] : 0,
    hpFormula: hpM ? normExpr(hpM[2]) : '',
    speed,
    abilities,
    extras,
    sections,
    description,
    sourceUrl: url,
    ...(imageUrl ? { imageUrl } : {})
  }
}

function parseAttack(name: string, text: string): MonsterAttack | undefined {
  const kind = text.match(/(Melee|Ranged|Melee or Ranged)\s+(Weapon|Spell)\s+Attack/i)?.[0] ?? ''
  const toHit = text.match(/([+-]\d+)\s+to hit/)?.[1]
  const target =
    text.match(/to hit,?\s*([^.;]+?)(?:\.|;|,?\s*Hit:)/i)?.[1]?.trim() ?? ''

  const damage: DamagePart[] = []
  const dRe = /(\d+)\s*\(([^)]*d[^)]*)\)\s*([a-z]+)\s+damage/gi
  let d
  while ((d = dRe.exec(text))) {
    damage.push({ expr: normExpr(d[2]), type: d[3].toLowerCase() })
  }

  if (!kind && !toHit && damage.length === 0) return undefined
  return {
    name,
    kind,
    toHit: toHit ? +toHit : undefined,
    target,
    damage,
    text
  }
}

// ---- markdown generation (matches user's ChatMacro style) ----

function fmtMod(n: number): string {
  return n >= 0 ? `+${n}` : `${n}`
}

export function monsterToMarkdown(m: MonsterStatblock): string {
  const dex = m.abilities['dex']?.mod ?? 0
  const lines: string[] = []
  lines.push(`## ${m.name} — AideDD 2014`)
  lines.push('')
  const ab = (k: string) => (m.abilities[k] ? `${k.toUpperCase()} ${m.abilities[k].score} (${fmtMod(m.abilities[k].mod)})` : '')
  lines.push(
    `AC ${m.ac}, HP ${m.hp}${m.hpFormula ? ` (${m.hpFormula})` : ''}, rychlost ${m.speed.replace(/\.*$/, '')}. ` +
      [ab('str'), ab('dex'), ab('con'), ab('int'), ab('wis'), ab('cha')].filter(Boolean).join(', ') +
      '.'
  )
  for (const e of m.extras) lines.push(`**${e.label}:** ${e.value}`)
  lines.push('')
  lines.push(
    `<ChatMacro message="${m.name} — iniciativa [1d20${fmtMod(dex)}]">Iniciativa ${m.name}</ChatMacro>`
  )
  lines.push('')

  for (const sec of m.sections) {
    lines.push(`### ${sec.title}`)
    lines.push('')
    for (const it of sec.items) {
      if (!it.attack) {
        lines.push(`**${it.name}.** ${it.text.replace(/^[A-Za-z' ]+\.\s*/, '')}`)
        lines.push('')
        continue
      }
      const a = it.attack
      lines.push(`**${a.name}.** ${a.text.replace(/^[A-Za-z' ]+\.\s*/, '')}`)
      lines.push('')
      if (a.toHit !== undefined) {
        lines.push(
          `<ChatMacro message="${m.name} — ${a.name}, hod na zásah [1d20${fmtMod(a.toHit)}]. Porovnej s AC cíle.">${a.name} — zásah ${fmtMod(a.toHit)}</ChatMacro>`
        )
      }
      for (const dmg of a.damage) {
        lines.push(
          `<ChatMacro message="${m.name} — ${a.name}, poškození [${dmg.expr}] ${dmg.type}.">${a.name} — poškození ${dmg.expr}</ChatMacro>`
        )
        lines.push(
          `<ChatMacro message="${m.name} — ${a.name}, KRITICKÉ poškození [${critExpr(dmg.expr)}] ${dmg.type}.">${a.name} — kritické ${critExpr(dmg.expr)}</ChatMacro>`
        )
      }
      lines.push('')
    }
  }
  lines.push(`Zdroj: ${m.sourceUrl}`)
  return lines.join('\n')
}
