// Pure prompt-assembly logic for the AI assistant brain — no IO, no electron,
// so it is unit-testable in isolation. The brain (brain.ts) wires these to the DB.

import { parsePcConditions } from '../../shared/partyMath'
import {
  sanitizeAssistantActionSuggestions,
  type AssistantActionSuggestion
} from '../../shared/assistantActions'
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
  },
  custom: {
    label: 'Vlastní hint',
    icon: '💬',
    instruction:
      'Odpověz přímo na upřesnění/otázku DM níže. Drž se aktuální situace z transcriptu, otevřeného dokumentu a ground-truth stavu; výstup má být okamžitě použitelný u stolu. Česky, stručně, markdown. Pokud upřesnění vyžaduje nejistý pravidlový výklad, označ ho jako interpretaci a nabídni praktický postup.'
  },
  // never manually requested — defensive fallback in case an autonomous hint is
  // re-generated through the manual path; autonomous hints use tick prompts instead
  auto: {
    label: 'Auto pozorování',
    icon: '🤖',
    instruction:
      'Stručné autonomní pozorování k aktuální situaci: jedna věc, kterou by DM neměl přehlédnout. Česky, max ~80 slov.'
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
    'Máš k dispozici nástroje aplikace: search_rules (chunkované pravidlové/reference pasáže z markdownu a PDF s citacemi soubor:řádky/sekce/strana), search_lore (hledání světského lore v kampani), search_monster_database / add_monster (AIDEDD bestiář), roll_dice a další. Používej je tam, kde zlepší kvalitu odpovědi — zejména search_rules pro mechaniky a homebrew a search_lore pro konzistenci s kampaní. Nezapisuj nic do dokumentů ani kanonu, pokud to není výslovně žádané — tvůj výstup je hint pro DMe, který sám rozhodne, co s ním.',
    'KOTVENÍ PRAVIDEL: u každé pravidlové/reference odpovědi nejdřív použij search_rules. Zakotvi odpověď v nalezených pasážích a uveď jejich citace; jasně rozliš nalezený text od vlastního odhadu. Pokud pasáže neodpovídají nebo jsou nejednoznačné, řekni výslovně nejistotu místo halucinace pravidla či citace.'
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


// ---- continuous loop (phase 3): strict-JSON tick scan + rolling memory ----

export interface TickHint {
  kind: AssistantHintKind
  content: string
  suggestions: AssistantActionSuggestion[]
}

export interface TickParseResult {
  hints: TickHint[]
  canonFacts: string[]
  npcs: { name: string; role: string }[]
}

const VALID_KINDS: AssistantHintKind[] = ['readaloud', 'enemies', 'npc', 'recap', 'advice', 'auto']

/** leniently extract and validate the strict-JSON tick response. Pure.
 * The model is instructed to answer with a bare JSON object; we still tolerate
 * surrounding prose/markdown fences because small models sometimes add them. */
export function parseTickResponse(text: string): TickParseResult | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const obj = parsed as Record<string, unknown>
  // caps apply to VALID items — invalid entries must not consume slots
  const hints: TickHint[] = []
  if (Array.isArray(obj.hints)) {
    for (const h of obj.hints) {
      if (hints.length >= 2) break
      if (!h || typeof h !== 'object') continue
      const rec = h as Record<string, unknown>
      const content = typeof rec.content === 'string' ? rec.content.trim() : ''
      if (!content) continue
      const kind = VALID_KINDS.includes(rec.kind as AssistantHintKind)
        ? (rec.kind as AssistantHintKind)
        : 'auto'
      hints.push({
        kind,
        content: content.slice(0, 1200),
        suggestions: sanitizeAssistantActionSuggestions(rec.suggestions, 2)
      })
    }
  }
  // At most two executable suggestions per scan, even when both hint slots are used.
  // This keeps the opt-in experiment sparse instead of turning the panel into a queue
  // of dangerous-looking buttons.
  let suggestionBudget = 2
  for (const hint of hints) {
    if (suggestionBudget <= 0) {
      hint.suggestions = []
    } else {
      hint.suggestions = hint.suggestions.slice(0, suggestionBudget)
      suggestionBudget -= hint.suggestions.length
    }
  }

  const canonFacts: string[] = []
  if (Array.isArray(obj.canonFacts)) {
    for (const f of obj.canonFacts) {
      if (canonFacts.length >= 2) break
      if (typeof f === 'string' && f.trim().length > 8) canonFacts.push(f.trim().slice(0, 300))
    }
  }
  const npcs: { name: string; role: string }[] = []
  if (Array.isArray(obj.npcs)) {
    for (const n of obj.npcs) {
      if (npcs.length >= 2) break
      if (!n || typeof n !== 'object') continue
      const rec = n as Record<string, unknown>
      const name = typeof rec.name === 'string' ? rec.name.trim() : ''
      // real proper nouns are capitalized multi-letter words — a cheap guard against
      // the model echoing generic nouns or ASR garbage
      if (!/^\p{Lu}\p{Ll}{2,}(\s\p{Lu}\p{Ll}+)?$/u.test(name)) continue
      npcs.push({ name, role: typeof rec.role === 'string' ? rec.role.slice(0, 120) : '' })
    }
  }
  return { hints, canonFacts, npcs }
}

export interface TickContextInput {
  memory: string
  newTranscript: TranscriptSegment[]
  trigger: string
  canonFacts: string[]
  pcs: PlayerCharacter[]
  combat: CombatState | null
  hooks: Hook[]
  /** opt-in experiment: detect declared game actions and annotate with rules */
  experimentActions?: boolean
}

/** assemble the continuous-scan tick messages. Pure. */
export function buildTickMessages(input: TickContextInput): { system: string; user: string } {
  const sysParts: string[] = [
    'Jsi tichý pozorovatel české D&D 5e session — kontinuální asistent DM-e. Analyzuješ průběžný transcript hry a pomáháš JEN když je to opravdu užitečné.',
    `VÝSTUP: striktně JSON objekt, žádný markdown ani text kolem:
{"hints": [{"kind": "...", "content": "...", "suggestions": []}], "canonFacts": ["..."], "npcs": [{"name": "...", "role": "..."}]}

PRAVIDLA:
- "hints": max 2, VĚTŠINOU PRÁZDNÉ. Vypiš jen když DM zjevně potřebuje pomoc: nejasná pravidlová situace, hráči čekají na reakci něčeho, co DM nemá připravené, zapomenutý detail z PAMĚTI, otevřené vlákno hrozí zapadnout. V běžné hře vrať "hints": []. kind ∈ readaloud|enemies|npc|recap|advice|auto. content česky, stručně, max ~80 slov, použitelné u stolu. "suggestions" nech prázdné, pokud není výslovně povolené níže.
- "canonFacts": max 2, jen trvalé světové fakty nově zjevené u stolu (ne HP, ne dočasné stavy, ne počty). Atomické věty „podmět — vztah — doplněk". Obvykle prázdné.
- "npcs": max 2, jen skutečná vlastní jména postav poprvé zjevená ve hře (ne rasy, ne typy monster). Pozor na chyby přepisu — zapiš jméno v nejpravděpodobnější podobě. Obvykle prázdné.
- Nevymýšlej si nic mimo transcript, paměť a uvedený kontext.
- Autonomní scan nemá k dispozici nástrojové citace. Pokud pravidlovou poznámkou nejsi jistý, netvrď ji jako fakt — napiš ji jako doporučení k ověření přes search_rules.`
  ]
  if (input.experimentActions) {
    sysParts.push(
      `EXPERIMENT — detekce herních akcí: když hráč v transcriptu deklaruje mechanicky relevantní akci (útok, pohyb v boji, kouzlo, speciální manévr), přidej hint kind "auto" s pravidlovou poznámkou — např. opportunity attack u odchodu z dosahu, advantage/disadvantage podmínky, koncentrace u kouzla. Stále max 2 hinty celkem a jen u skutečně deklarovaných akcí — nikdy si akce nedomýšlej.`,
      `EXPERIMENT — strukturované návrhy akcí: k hintu můžeš výjimečně připojit pole "suggestions" (max 2 celkem za scan, obvykle žádné). Jde jen o NÁVRHY tlačítek; DM je vždy musí ručně potvrdit. Používej pouze schema:
{"type":"damage_pc","pc":"přesné jméno PC z kontextu","amount":5,"label":"...","reason":"..."}
{"type":"heal_pc","pc":"přesné jméno PC z kontextu","amount":5,"label":"..."}
{"type":"add_hook","pc":"volitelné PC","hookText":"trvalý hook","label":"..."}
{"type":"dr_reveal_token","token":"label tokenu na aktivní DR mapě","label":"..."}
{"type":"dr_hide_token","token":"label tokenu na aktivní DR mapě","label":"..."}
{"type":"dr_activate_map","map":"název nebo klíč DR mapy, např. C4-02","label":"..."}
{"type":"send_discord","content":"hráčsky bezpečný text","label":"..."}
Pravidla návrhů: damage/heal jen když transcript jednoznačně říká počet HP a cíl je PC; hook jen pro trvalé herní vlákno, ne dočasný stav; DR token/mapu jen když je z kontextu zjevné, že se má odkrýt/skryt/aktivovat; Discord jen pro read-aloud/hráčsky bezpečný text. Nikdy nezmiňuj webhook URL, tajné DM informace ani @everyone.`
    )
  }
  if (input.canonFacts.length) {
    sysParts.push(`KANON — potvrzené fakty (nerozporovat, nehlásit znovu jako nové):\n${input.canonFacts.join('\n')}`)
  }
  const party = formatParty(input.pcs)
  if (party) sysParts.push(`DRUŽINA (ground truth):\n${party}`)
  const combat = formatCombat(input.combat)
  if (combat) sysParts.push(`AKTIVNÍ SOUBOJ (ground truth):\n${combat}`)
  const hooks = formatHooks(input.hooks)
  if (hooks) sysParts.push(`OTEVŘENÉ HOOKY:\n${hooks}`)
  if (input.memory) {
    sysParts.push(`PAMĚŤ SESSION — shrnutí dřívější hry:\n${input.memory}`)
  }

  const transcriptText = formatTranscript(input.newTranscript)
  const userParts: string[] = []
  if (transcriptText) {
    userParts.push(
      `TRANSKRIPT — nový úsek od posledního scanu (mic/DM = dungeon master, sys/hráči = hráči; automatický přepis s občasnými chybami):\n${transcriptText}`
    )
  } else {
    userParts.push('TRANSKRIPT: žádný nový úsek — scan běží kvůli herní události, ne kvůli řeči.')
  }
  userParts.push(`TRIGGER scanu: ${input.trigger}`)
  return { system: sysParts.join('\n\n'), user: userParts.join('\n') }
}

/** assemble the rolling-memory condensation messages. Pure. */
export function buildMemoryMessages(input: {
  previousSummary: string
  newTranscript: TranscriptSegment[]
}): { system: string; user: string } {
  return {
    system:
      'Kondenzuješ průběh české D&D session do rolling summary pro asistenta DM-e. ' +
      'Piš česky, věcně, max ~250 slov, odrážky. Zachyť: kde družina je a co dělá, ' +
      'co se stalo, otevřené vlákna/sliby/otázky, důležitá jména NPC a fakta. ' +
      'Zachovej vše podstatné z dosavadního shrnutí — staré detaily slučuj a zhušťuj. ' +
      'Výstup je jen samotné shrnutí, žádná omáčka.',
    user:
      `DOSAVADNÍ SHRNUTÍ:\n${input.previousSummary || '(zatím žádné — session začíná)'}\n\n` +
      `NOVÝ TRANSKRIPT od poslední aktualizace (mic/DM = dungeon master, sys/hráči = hráči; automatický přepis s chybami):\n${formatTranscript(input.newTranscript)}`
  }
}

