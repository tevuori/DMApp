// Deterministic transcript/event trigger heuristics for the continuous assistant.
//
// This module is deliberately pure: no DB, no Electron, no clock access. The
// continuous loop feeds it already-materialized state and unit tests can pin the
// exact behavior. The goal is not to understand the conversation — only to
// decide that a cheap/fast scan is probably worth one LLM call.

import type { TranscriptSegment, TranscriptSource } from '../../shared/types'

export interface EventTrigger {
  fired: boolean
  reasons: string[]
}

/** fold Czech diacritics/case and normalize whitespace while preserving '?' */
export function normalizeTriggerText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[„“”«»]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
}

const FILLER_PREFIX_RE =
  /^(?:(?:tak|no|a|ale|hm|hmm|ehm|mmm|jo|dobre|okay|ok|prosim|ty jo|hele|pockej|wait)\s+)+/u

function stripLeadingFillers(norm: string): string {
  return norm.replace(FILLER_PREFIX_RE, '').trim()
}

function compactLen(text: string): number {
  return text.replace(/[^\p{L}\p{N}]/gu, '').length
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter((w) => /\p{L}|\p{N}/u.test(w)).length
}

// Direct question openings. ASR sometimes drops final punctuation, so a strong
// interrogative opening is enough even without '?'.
const STRONG_QUESTION_START_RE =
  /^(?:co|jak|proc|kde|kam|odkud|kdy|kdo|komu|koho|cim|cem|ci|kolik|jaky|jaka|jake|jaci|ktery|ktera|ktere|znamena)(?:\b|$)/u
const AUX_QUESTION_START_RE =
  /^(?:muzu|muzeme|muzete|muzou|mam|mame|mas|mate|smim|smime|jde|da se|daji se|je|jsou|vidim|vidime|funguje|stoji|slysim)(?:\b|$)/u

function meaningfulQuestion(norm: string): boolean {
  const stripped = stripLeadingFillers(norm)
  if (compactLen(stripped) < 8) return false
  const words = wordCount(stripped)
  if (words < 2) return false
  const hasQuestionMark = stripped.includes('?')
  // Strong interrogatives are enough even when ASR omits final punctuation
  // ("co je za dveřmi"). Auxiliary/modal openings are ambiguous with normal
  // declarations ("mám mapu v ruce"), so those require explicit question markup.
  if (STRONG_QUESTION_START_RE.test(stripped)) return true
  if (!hasQuestionMark) return false
  if (AUX_QUESTION_START_RE.test(stripped)) return true
  // Direct questions without an interrogative ("vidíme něco ve stínu?") still
  // count once they have enough substance not to be a backchannel.
  return words >= 4
}

function dmSelfDirected(norm: string): boolean {
  return /\b(?:nevim|nejsem si jist|zajima me|porad mi|co ted udelat|jak to mam|potrebuju poradit|asistente|copilote)\b/u.test(norm)
}

function explicitDmWaiting(norm: string, source: TranscriptSource): boolean {
  const explicitDm =
    /\bcek(?:am|ame|ate|aji)\b[^?!.]{0,50}\b(?:dm|dm-e|dungeon master|tebe|teba|tebou)\b/u.test(norm) ||
    /\bcek(?:am|ame|ate|aji)\b[^?!.]{0,35}\b(?:reakci|popis|rozhodnuti|vyrok)\b/u.test(norm) ||
    /\b(?:dm|dungeon master)\b[^?!.]{0,30}\b(?:co|jak|popis|reaguj|rikas|odpovida)\b/u.test(norm)
  if (explicitDm) return true
  // Bare "co teď?" is meaningful when it comes from players, but it is also a
  // stock DM question when captured on the mic channel — do not wake the LLM for that.
  return source === 'sys' && /(?:^|\s)(?:co ted|co dal|a ted co|tak co ted)\??(?:\s|$)/u.test(norm)
}

function rulesNeed(norm: string): boolean {
  const patterns = [
    /\bjak funguje\b/u,
    /\bjak je to s\b/u,
    /\bpodle pravidel\b/u,
    /\bpravidl(?:a|ove|ovy|ech)\b[^?!.]{0,55}\?/u,
    /\?[^?!.]{0,55}\bpravidl(?:a|ove|ovy|ech)\b/u,
    /\b(?:muzu|muzeme|muzete|muzou|smim|smime|jde|da se)\b[^?.!]{0,65}\b(?:pouzit|zautocit|seslat|kouzlo|schopnost|bonusov(?:a|ou) akci|reakci|akci|predmet|lektvar)\b/u,
    /\b(?:opportunity attack|attack of opportunity|advantage|disadvantage|saving throw|zdatnost|koncentrac(?:e|i)|spell ?slot(?:y|u)?|bonusova akce|dosah kouzla)\b/u
  ]
  return patterns.some((re) => re.test(norm))
}

function monsterNeed(norm: string): boolean {
  const patterns = [
    /\b(?:statblock|statistiky monster|bestiar|bestiari|monster manual)\b/u,
    /\b(?:najdi|najdete|potrebuju|potrebujeme|potreba|hod|dej|ukaz|otevri|vytvor|improvizuj)\b[^?.!]{0,60}\b(?:monstrum|monstra|monster|enemaka|enemaky|nepratele|nepratel|statblock)\b/u,
    /\b(?:jake|jaky|jaka|kolik|co)\b[^?.!]{0,45}\b(?:hp|ac|staty|statistiky|resistenc(?:e|i)|imunit(?:y|a))\b[^?.!]{0,35}\?/u,
    /\b(?:enemaci|nepratele|monstra)\b[^?.!]{0,45}\b(?:pro encounter|do souboje|na party|pro party)\b/u
  ]
  return patterns.some((re) => re.test(norm))
}

function lootNeed(norm: string): boolean {
  const patterns = [
    /\b(?:co|jaky|jaka|jake)\b[^?.!]{0,45}\b(?:loot|korist|poklad)\b/u,
    /\b(?:loot|korist|poklad)\b[^?.!]{0,40}\?/u,
    /\bprohled(?:am|ame|avam|avame|ujeme|nout)\b[^?.!]{0,50}\b(?:tel|tela|mrtvol|mrtvoly|truhl|pokladnic|mistnost)\b/u,
    /\bco maji u sebe\b/u,
    /\bco ma u sebe\b/u
  ]
  return patterns.some((re) => re.test(norm))
}

function mapNeed(norm: string): boolean {
  const patterns = [
    /\b(?:ukaz|ukazete|otevri|otevrete|potrebuju|potrebujeme|dej|hod|muzes|muzeme videt)\b[^?.!]{0,40}\b(?:mapu|mapa|battle ?map)\b/u,
    /\b(?:battle ?map|fog of war|dungeon revealer)\b/u,
    /\bkde (?:presne )?jsme\b/u,
    /\bkde jsme na mape\b/u
  ]
  return patterns.some((re) => re.test(norm))
}

function initiativeNeed(norm: string): boolean {
  const patterns = [
    /\biniciativ/u,
    /\b(?:zacina|zacni|spust|startuj|jedeme)\b[^?.!]{0,30}\b(?:souboj|combat|boj)\b/u,
    /\b(?:souboj|combat|boj)\b[^?.!]{0,30}\b(?:zacina|zacne|startuje)\b/u,
    /\bkdo je na tahu\b/u
  ]
  return patterns.some((re) => re.test(norm))
}

/**
 * Classify one completed transcript segment. Returns stable Czech reason labels
 * in priority order. Strong lookup/rule/combat triggers are source-independent;
 * bare questions are accepted from the player/system channel and from the DM mic
 * only when they are explicitly self-directed. That prevents ordinary DM questions
 * to players ("co děláte?") from becoming expensive LLM scans.
 */
export function classifyTranscriptTrigger(
  text: string,
  source: TranscriptSource = 'sys'
): string[] {
  const norm = normalizeTriggerText(text)
  if (!norm) return []
  // Very short utterances are normally backchannel noise. The one exception is
  // an explicit "co teď/co dál?" hand-off to the DM — short, but operationally
  // meaningful at a live table.
  if (compactLen(norm) < 8) {
    return explicitDmWaiting(norm, source) ? ['explicitní čekání na DM'] : []
  }
  const reasons: string[] = []
  const question = meaningfulQuestion(norm)
  if (question && (source === 'sys' || dmSelfDirected(norm))) reasons.push('otázka v transcriptu')
  if (explicitDmWaiting(norm, source)) reasons.push('explicitní čekání na DM')
  if (rulesNeed(norm)) reasons.push('pravidlová nejasnost')
  if (monsterNeed(norm)) reasons.push('monstrum/statblock')
  if (lootNeed(norm)) reasons.push('loot/poklad')
  if (mapNeed(norm)) reasons.push('mapa/prostor')
  if (initiativeNeed(norm)) reasons.push('iniciativa/souboj')
  return reasons
}

/** ordered unique trigger reasons across a batch of transcript segments */
export function transcriptTriggerReasons(segments: TranscriptSegment[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const seg of segments) {
    for (const reason of classifyTranscriptTrigger(seg.text, seg.source)) {
      if (seen.has(reason)) continue
      seen.add(reason)
      out.push(reason)
    }
  }
  return out
}

/** detect event triggers by diffing cheap state since the last tick. Pure:
 * all inputs passed in, no IO — unit-testable. */
export function detectEventTriggers(input: {
  newSegments: TranscriptSegment[]
  combatActive: boolean
  lastCombatActive: boolean
  checklistJson: string
  lastChecklistJson: string
}): EventTrigger {
  const reasons = transcriptTriggerReasons(input.newSegments)
  if (input.combatActive && !input.lastCombatActive) reasons.push('combat začal')
  if (!input.combatActive && input.lastCombatActive) reasons.push('combat skončil')
  if (input.checklistJson !== input.lastChecklistJson) reasons.push('změna checklistu scén')
  return { fired: reasons.length > 0, reasons }
}
