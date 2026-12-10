// Pure prompt-assembly logic for the AI assistant brain — no IO, no electron,
// so it is unit-testable in isolation. The brain (brain.ts) wires these to the DB.

import { parsePcConditions } from '../../shared/partyMath'
import type {
  AssistantHintKind,
  CombatState,
  Hook,
  PlayerCharacter,
  TranscriptSegment
} from '../../shared/types'

/** transcript window size — how far back from the newest segment hints can see */
export const TRANSCRIPT_WINDOW_MIN = 15
/** hard cap on transcript characters fed into the prompt */
const TRANSCRIPT_CHAR_CAP = 7000
/** open-document excerpt cap — smaller than the chat's, transcript eats budget too */
const DOC_CHAR_CAP = 20000

export const HINT_KIND_DEFS: Record<
  AssistantHintKind,
  { label: string; icon: string; instruction: string }
> = {
  readaloud: {
    label: 'Read-aloud návrh',
    icon: '📖',
    instruction:
      'Napiš read-aloud text, který může DM přečíst hráčům PRÁVĚ TEĎ, vycházející z aktuální situace (transcript + otevřená scéna v dokumentu). Česky, markdown blockquote, kurzíva, 100–150 slov, smyslový a čitatelný nahlas. Pokud z kontextu není jasné, co přesně popsat, popisuj aktuální scénu či prostředí z dokumentu.'
  },
  enemies: {
    label: 'Enemáci pro improvizaci',
    icon: '👹',
    instruction:
      'Navrhni 2–3 kompozice nepřátel pro improvizované střetnutí, které sedí k aktuální situaci a úrovni družiny (ground truth výše). Použij nástroj search_monster_database pro konkrétní monstra z AIDEDD databáze. U každé varianty uveď: složení, proč pasuje do situace, odhad obtížnosti pro tuto družinu a jednu taktickou poznámku. Česky, stručně, markdown seznam.'
  },
  npc: {
    label: 'NPC quicksheet',
    icon: '🧑',
    instruction:
      'Vytvoř quicksheet NPC vhodného do aktuální situace: jméno, vzhled (1 věta), osobnost/vystupování, motivace nebo tajemství a 1–2 ukázkové repliky hlasem postavy. Nejprve přes search_lore ověř, jestli se v kampani už nevyskytuje vhodné existující NPC — pokud ano, použij ho a doplň o detaily konzistentní s kanonem. Česky.'
  },
  recap: {
    label: 'Rekapitulace',
    icon: '❓',
    instruction:
      'Rekapitulace pro DMe podle transcriptu: co se v posledních minutách skutečně stalo a řeklo u stolu, jaké otázky a vlákna jsou otevřené (sliby NPC, nezodpovězené otázky hráčů, rozpracované plány), co hráči právě zkouší. Odrážky, česky, max 200 slov. Nepiš nic, co neplyne z transcriptu nebo uvedeného kontextu.'
  },
  advice: {
    label: 'Porad mi teď',
    icon: '💡',
    instruction:
      'Rychlá rada u stolu: 1) jednou větou co se právě děje, 2) 2–3 konkrétní akce, které můžu jako DM udělat hned teď (přečíst popis, nechat reagovat NPC, připomenout pravidlo, zvednout tempo, hodit na něco hráče). Buď velmi stručný, česky, okamžitě použitelné.'
  }
}

function hhmmss(iso: string): string {
  const m = iso.match(/T(\d{2}:\d{2}:\d{2})/)
  return m ? m[1] : iso.slice(11, 19) || iso
}

/** pick the trailing transcript window: everything within TRANSCRIPT_WINDOW_MIN
 * of the newest segment (not of "now" — works even when listening just paused),
 * capped to TRANSCRIPT_CHAR_CAP characters from the end. Pure for testability. */
export function recentTranscriptWindow(
  segments: TranscriptSegment[],
  windowMin = TRANSCRIPT_WINDOW_MIN,
  charCap = TRANSCRIPT_CHAR_CAP
): TranscriptSegment[] {
  if (!segments.length) return []
  const newest = Date.parse(segments[segments.length - 1].wall)
  const cutoff = Number.isFinite(newest) ? newest - windowMin * 60_000 : -Infinity
  let windowed = segments.filter((s) => Date.parse(s.wall) >= cutoff)
  // cap by characters from the end — oldest segments drop first
  let total = 0
  const kept: TranscriptSegment[] = []
  for (let i = windowed.length - 1; i >= 0; i--) {
    total += windowed[i].text.length + 24 // timestamp+label overhead
    if (total > charCap) break
    kept.unshift(windowed[i])
  }
  return kept
}

/** format transcript segments into the prompt representation. Pure. */
export function formatTranscript(segments: TranscriptSegment[]): string {
  return segments
    .map((s) => `[${hhmmss(s.wall)}] ${s.source === 'mic' ? 'DM' : 'hráči'}: ${s.text}`)
    .join('\n')
}

function formatParty(pcs: PlayerCharacter[]): string {
  if (!pcs.length) return ''
  const rows = pcs.map((pc) => {
    const conds = parsePcConditions(pc.conditions)
    const parts = [`${pc.name} (${pc.className} ${pc.level})`, `HP ${pc.hp}/${pc.maxHp}`, `AC ${pc.ac}`]
    if (conds.length) parts.push(`stavy: ${conds.join(', ')}`)
    return `- ${parts.join(', ')}`
  })
  return rows.join('\n')
}

function formatCombat(combat: CombatState | null): string {
  if (!combat || combat.status !== 'active') return ''
  const rows = combat.combatants
    .filter((c) => !c.defeated)
    .map((c) => {
      const active = c.id === combat.activeId ? ' ← NA TAHU' : ''
      const conds = c.conditions.length ? `, stavy: ${c.conditions.join(', ')}` : ''
      return `- ${c.name} HP ${c.hp}/${c.maxHp}${c.ac ? ` AC ${c.ac}` : ''}${conds}${active}`
    })
  return `kolo ${combat.round}${combat.name ? `, "${combat.name}"` : ''}\n${rows.join('\n')}`
}

function formatHooks(hooks: Hook[]): string {
  const open = hooks.filter((h) => h.status === 'open')
  if (!open.length) return ''
  return open.map((h) => `- ${h.pc ? `${h.pc}: ` : ''}${h.text}`).join('\n')
}

export interface HintContextInput {
  kind: AssistantHintKind
  promptHint?: string
  docName: string
  docContent: string
  canonFacts: string[]
  pcs: PlayerCharacter[]
  combat: CombatState | null
  hooks: Hook[]
  transcript: TranscriptSegment[]
}

/** assemble the system+user prompt pair for a hint request. Pure for testability. */
export function buildHintMessages(input: HintContextInput): { system: string; user: string } {
  const def = HINT_KIND_DEFS[input.kind]
  const sysParts: string[] = [
    'Jsi kontinuální asistent Dungeon Mastera při české D&D 5e 2024 hře. Právě běží session — DM potřebuje rychlou, prakticky použitelnou odpověď u stolu. Piš česky, stručně, v markdownu.',
    'Máš k dispozici nástroje aplikace: search_lore (hledání v kampani), search_monster_database / add_monster (AIDEDD bestiář), roll_dice a další. Používej je tam, kde zlepší kvalitu odpovědi — zejména search_lore pro konzistenci s kampaní. Nezapisuj nic do dokumentů ani kanonu, pokud to není výslovně žádané — tvůj výstup je hint pro DMe, který sám rozhodne, co s ním.'
  ]
  if (input.canonFacts.length) {
    sysParts.push(`KANON — potvrzené fakty kampaně (nerozporovat):\n${input.canonFacts.join('\n')}`)
  }
  const party = formatParty(input.pcs)
  if (party) sysParts.push(`DRUŽINA (ground truth z databáze):\n${party}`)
  const combat = formatCombat(input.combat)
  if (combat) sysParts.push(`AKTIVNÍ SOUBOJ (ground truth z combat trackeru):\n${combat}`)
  const hooks = formatHooks(input.hooks)
  if (hooks) sysParts.push(`OTEVŘENÉ HOOKY:\n${hooks}`)
  if (input.docContent) {
    sysParts.push(
      `Otevřený dokument "${input.docName}" (session příprava DM):\n\n${input.docContent.slice(0, DOC_CHAR_CAP)}`
    )
  }

  const transcriptText = formatTranscript(input.transcript)
  const userParts: string[] = []
  if (transcriptText) {
    userParts.push(
      `TRANSKRIPT HRY — poslední minuty (mic/DM = dungeon master, sys/hráči = hráči nebo Discord; automatický přepis češtiny s občasnými chybami, hlavně vlastní jména a anglické D&D termíny — čti s tolerancí):\n${transcriptText}`
    )
  } else {
    userParts.push(
      'TRANSKRIPT HRY: prázdný — poslech je vypnutý nebo zatím nic nezachytil. Vycházej jen z dokumentu a stavu hry.'
    )
  }
  userParts.push(`\nÚKOL (${def.icon} ${def.label}): ${def.instruction}`)
  if (input.promptHint?.trim()) {
    userParts.push(`Upřesnění od DM: ${input.promptHint.trim()}`)
  }
  return { system: sysParts.join('\n\n'), user: userParts.join('\n') }
}

