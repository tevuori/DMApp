// Shared types between main, preload and renderer

export interface CampaignFile {
  /** path relative to workspace root */
  rel: string
  name: string
  /** absolute path */
  abs: string
  kind: 'markdown' | 'image' | 'pdf' | 'other'
  size: number
}

export interface Campaign {
  /** directory name, e.g. "c1" or "." for workspace root */
  id: string
  name: string
  files: CampaignFile[]
}

export interface NpcStub {
  name: string
  role: string
  /** heading anchor in source doc */
  anchor: string
}

export interface DocMonsterRef {
  /** display name as written in the doc */
  name: string
  /** AIDEDD slug hint (English name / "reskin X"), undefined if not resolvable */
  slug?: string
  /** legacy aggregate count from encounter tables like "4× Skeleton" */
  count?: number
  /** legacy first h2 anchor of the section the monster was detected in */
  sectionAnchor?: string
  /** precise encounter table mentions, kept separate from statblock headings */
  encounters?: { count: number; sectionAnchor: string }[]
  /** anchor of the monster's own statblock heading (`## X — AideDD 2014`), if present */
  anchor?: string
  /** anchor of an explicit generated AideDD statblock section, if present */
  statblockAnchor?: string
}

export interface DocScene {
  /** scene number from `## N. Title` */
  num: number
  title: string
  anchor: string
  /** target minutes from `(cíl ~N min)` / `(~N min)` in the heading */
  budgetMin?: number
  /** marked volitelný/optional/odbočka/škrtni */
  optional: boolean
}

export interface DocMeta {
  npcs: NpcStub[]
  headings: { depth: number; text: string; anchor: string }[]
  monsters: DocMonsterRef[]
  /** numbered `## N.` scenes with optional time budget */
  scenes: DocScene[]
}

export interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  tool_calls?: ToolCall[]
  tool_call_id?: string
}

export interface LlmSettings {
  baseUrl: string
  apiKey: string
  model: string
}

export interface AiSafetySettings {
  /** true = apply document writes without a confirmation dialog */
  autoApprove: boolean
  /** true = document-writing tools only report what they would change */
  dryRun: boolean
  /** number of compact snapshots retained per file */
  snapshotKeep: number
}

export interface GenerationSettings {
  /** executable of the configured Gemini browser bridge */
  geminiBridgePath: string
  timeoutSec: number
}

export interface DungeonRevealerSettings {
  baseUrl: string
  /** local file containing the DM password; never copied into settings.json */
  passwordFile: string
}

export interface DiscordSettings {
  /** full webhook URL lives only in the main-process settings file; renderer gets a masked/empty copy */
  webhookUrl: string
}

export interface AppSettings {
  workspaceRoot: string
  llm: LlmSettings
  aiSafety: AiSafetySettings
  generation: GenerationSettings
  dungeonRevealer: DungeonRevealerSettings
  discord: DiscordSettings
  assistant: AssistantSettings
}

/** IPC payload for settings:save. Empty secrets mean "keep the stored value";
 * explicit clear flags are needed for destructive removal. */
export type SettingsSavePayload = AppSettings & {
  apiKey?: string
  clearDiscordWebhook?: boolean
}

export type AiWriteOpStatus = 'applied' | 'dry-run' | 'rejected' | 'rolled-back'

/** metadata of one AI document write operation; snapshots stay in the main process DB */
export interface AiWriteOperation {
  id: number
  tool: string
  fileRel: string
  argsJson: string
  summary: string
  diff: string
  dryRun: boolean
  status: AiWriteOpStatus
  rollbackOf: number | null
  /** metadata remains in history, but rotated snapshot payloads are no longer restorable */
  snapshotsExpired: boolean
  ts: string
}

export interface AiApprovalRequest {
  id: string
  tool: string
  fileRel: string
  summary: string
  diff: string
  argsJson: string
}

/** dry-run preview surfaced directly in chat, not only inside the hidden tool protocol */
export interface AiWritePreview {
  tool: string
  fileRel: string
  summary: string
  diff: string
}

export interface DbNpc {
  id: number
  campaign: string
  name: string
  role: string
  status: string
  canon: number
  notes: string
}

export interface NpcRelation {
  id: number
  npc_a: number
  npc_b: number
  relation: string
  note: string
  /** joined display names */
  a_name?: string
  b_name?: string
}

// ---- lore entities (NPC / místa / frakce / artefakty) ----

export type EntityType = 'npc' | 'place' | 'faction' | 'artifact'

export interface DbEntity {
  id: number
  campaign: string
  type: EntityType
  name: string
  role: string
  status: string
  notes: string
}

export interface EntityAlias {
  id: number
  entity_id: number
  campaign: string
  alias: string
  alias_fold: string
}

export interface EntityWithAliases extends DbEntity {
  aliases: string[]
}

/** one mention of a query inside campaign markdown files */
export interface LoreHit {
  /** file rel path */
  file: string
  line: number
  text: string
  /** enclosing h1–h3 heading for context */
  heading?: string
}

// ---- rules/reference retrieval ----

/** one citable chunk from the rules/reference index */
export interface RulesHit {
  /** file path relative to workspace root */
  file: string
  /** 1-based markdown line; undefined for PDFs */
  line?: number
  /** inclusive end line for markdown chunks */
  endLine?: number
  /** 1-based physical PDF page */
  page?: number
  /** parent heading breadcrumb for markdown chunks */
  heading?: string
  /** chunk body (bounded, with overlap inside long sections) */
  text: string
  kind: 'markdown' | 'pdf'
  /** current-campaign markdown is campaign scope; rule files/PDFs are global */
  scope: 'campaign' | 'global'
  ruleLike: boolean
  /** deterministic source tier used for ranking, lower is better */
  sourcePriority: number
}

export interface RulesIndexStatus {
  /** files seen in the workspace scan (markdown+pdf candidates) */
  scannedFiles: number
  /** files belonging to the deterministic rules corpus for this campaign */
  eligibleFiles: number
  /** files newly reindexed by this refresh */
  reindexedFiles: number
  /** total corpus files already in a healthy index state */
  indexedFiles: number
  /** PDF files in the corpus */
  pdfFiles: number
  indexedPdfFiles: number
  /** PDFs with extraction errors or no usable converter */
  skippedPdfFiles: number
  /** PDFs not converted yet because indexing is deliberately rate-limited */
  pendingPdfFiles: number
  /** null = no PDF in corpus / not checked */
  pdftotextAvailable: boolean | null
  /** short human-readable indexing/conversion errors (bounded) */
  errors: string[]
}

export interface RulesSearchResult {
  hits: RulesHit[]
  status: RulesIndexStatus
}

export interface CanonFact {
  id: number
  campaign: string
  session: string
  fact: string
  status: 'confirmed' | 'proposed'
  source: string
  /** clickable origin reference: "file.md", "file.md#anchor" or "file.md:42" */
  source_ref?: string
  /** PC name the fact is tied to, '' when general */
  pc?: string
  created_at?: string
}

export type CanonEventKind =
  | 'proposed'
  | 'confirmed'
  | 'reopened'
  | 'edited'
  | 'merged-in'
  | 'merged-away'

/** one entry of a fact's audit trail */
export interface CanonEvent {
  id: number
  fact_id: number
  kind: CanonEventKind
  /** detail — old text for edits, merged-away fact text for merges */
  detail: string
  session: string
  source: string
  ts: string
}

/** result of the LLM contradiction check (canon:checkContradiction) */
export interface ContradictionResult {
  ok: boolean
  /** true when the check could not run (no API key / no confirmed facts / LLM error) */
  unavailable?: boolean
  error?: string
  conflicts: { fact: CanonFact; reason: string }[]
}

// ---- party / player characters ----

export interface PlayerCharacter {
  id: number
  campaign: string
  name: string
  player: string
  className: string
  level: number
  ac: number
  maxHp: number
  hp: number
  /** dexterity modifier used for initiative and tie-breaks */
  dexMod: number
  /** raw JSON character-sheet payload imported from D&D Beyond-like PDFs */
  dataJson: string
  /** skill modifiers — passive score = 10 + bonus */
  percBonus: number
  insBonus: number
  invBonus: number
  languages: string
  /** JSON array of active condition/injury names */
  conditions: string
  notes: string
}

export type PcAbilityKey = 'STR' | 'DEX' | 'CON' | 'INT' | 'WIS' | 'CHA'

/** normalized attack row from the imported character-sheet JSON payload */
export interface PcSheetAttack {
  name: string
  /** numeric hit bonus parsed from values such as '+6' or 6 */
  toHit?: number
  /** original hit text when it was present in the source payload */
  hitText?: string
  /** rollable/flat damage parts; flat values use a numeric expr such as '3' */
  damage: DamagePart[]
  /** original damage text, useful as a compact fallback label */
  damageText: string
  notes: string
}

/** spellcasting summary with common list names lifted out for easy UI access */
export interface PcSheetSpellcasting {
  ability?: string
  saveDC?: number
  attackBonus?: number
  source?: string
  slots: Record<string, number>
  cantrips: string[]
  level1: string[]
  alwaysPrepared: string[]
  listedSpells: string[]
  sources: string[]
  /** additional array-valued spell lists keyed by their original JSON key */
  otherLists: Record<string, string[]>
  spellListNote?: string
}

/**
 * Tolerant normalized view of pc.data_json. Missing or malformed pieces are
 * represented as empty records/arrays instead of throwing; unknown source keys
 * intentionally stay only in the raw pc.data_json payload.
 */
export interface PcSheetData {
  source?: Record<string, unknown>
  species?: string
  lineage?: string
  background?: string
  subclass?: string
  abilities: Partial<Record<PcAbilityKey, number>>
  savingThrows: Partial<Record<PcAbilityKey, number>>
  passive: Record<string, number>
  speed: Record<string, number>
  proficiencyBonus?: number
  initiative?: number
  hitDice?: string
  attacks: PcSheetAttack[]
  features: string[]
  senses: string[]
  defenses: string[]
  spellcasting: PcSheetSpellcasting | null
  currency: Record<string, number>
  inventoryNote?: string
  unarmedStrikeNote?: string
}

export interface PcItem {
  id: number
  pc_id: number
  item: string
  attuned: number
  note: string
}

/** party composition consumed by encounter difficulty estimation */
export interface PartySnapshot {
  count: number
  levels: number[]
  averageLevel: number
  /** sum of XP budget thresholds per difficulty (DMG-style) */
  xpBudget: { easy: number; medium: number; hard: number; deadly: number }
}

export interface Hook {
  id: number
  campaign: string
  pc: string
  text: string
  status: 'open' | 'done'
}

// ---- party profile (encounter difficulty) ----

export interface PartyMember {
  id: number
  campaign: string
  name: string
  level: number
}

/**
 * Flattened party view consumed by the difficulty math. Deliberately minimal
 * so it can later be backed by full PC management without touching callers.
 */
export interface PartySnapshot {
  count: number
  levels: number[]
  averageLevel: number
}

export interface LootItem {
  id: number
  campaign: string
  item: string
  /** who carries it — PC name or 'party' */
  holder: string
  session: string
  note: string
  status: 'held' | 'spent' | 'sold' | 'lost'
  created_at: string
}

// ---- live session log ----

export type SessionEventKind =
  | 'note'
  | 'roll'
  | 'monster_kill'
  | 'loot_add'
  | 'loot_status'
  | 'npc_status'
  | 'pc_damage'
  | 'pc_heal'
  | 'pc_condition'
  | 'combat_start'
  | 'combat_end'
  | 'combat_event'
  | 'time_advance'

export type ManualSessionEventKind = Extract<SessionEventKind, 'note' | 'monster_kill'>

export interface SessionRun {
  id: number
  campaign: string
  file_rel: string
  title: string
  started_at: string
  ended_at: string | null
}

/** Persistent UI state of a session document (checklist + timer + current scene anchor). */
export interface SessionUiState {
  campaign: string
  fileRel: string
  /** legacy anchor→seconds object, or v2 envelope with optional exact sceneStarts; older formats stay readable */
  checklistJson: string
  /** accumulated timer milliseconds, excluding an active running segment */
  elapsedMs: number
  /** epoch milliseconds when the running segment started; null when paused */
  runningSinceMs: number | null
  /** h2 anchor of the scene currently on the table; null when no scene is active */
  currentSceneAnchor: string | null
  /** session-timer second when the current scene started; null without an active scene */
  currentSceneStartedSec: number | null
  /** JSON object mapping scene anchor → explicit start second; incomplete half-open starts are cleared when the scene leaves the table */
  sceneStartsJson: string
  updatedAt: string
}

/** User-defined named dice macro, optionally attached to a creature/NPC/PC. */
export interface DiceMacro {
  id: number
  campaign: string
  name: string
  expression: string
  targetName: string
  notes: string
  createdAt: string
}

/** Local audio file found in a campaign subtree. */
export interface AudioFile {
  rel: string
  name: string
  abs: string
  dir: string
  size: number
}

export interface SessionEvent {
  id: number
  session_id: number
  campaign: string
  kind: SessionEventKind
  text: string
  /** JSON object with structured details for recap generation */
  data: string
  /** SQLite UTC timestamp */
  ts: string
}

// ---- AIDEDD monster statblock ----

export interface DamagePart {
  expr: string
  type: string
}

export interface MonsterAttack {
  name: string
  kind: string
  toHit?: number
  target: string
  damage: DamagePart[]
  text: string
}

export interface MonsterSectionItem {
  name: string
  text: string
  attack?: MonsterAttack
}

export interface MonsterSection {
  title: string
  items: MonsterSectionItem[]
}

// ---- encounter planner presets ----

/** one monster row stored in an encounter preset */
export interface EncounterPresetEntry {
  name: string
  count: number
  /** AideDD slug when the document reference had one */
  slug?: string
  /** statblock heading anchor when available */
  statblockAnchor?: string
  /** monster reference heading anchor when available */
  anchor?: string
}

/** saved monster-count composition for one encounter table/scene */
export interface EncounterPreset {
  id: number
  campaign: string
  fileRel: string
  sectionAnchor: string
  name: string
  entries: EncounterPresetEntry[]
  createdAt: string
  updatedAt: string
}

// ---- combat tracker ----

export type CombatStatus = 'setup' | 'active' | 'finished'
export type CombatantKind = 'pc' | 'npc' | 'monster'

export interface Combatant {
  id: string
  kind: CombatantKind
  name: string
  /** link back to the PC row in the Družina table when this combatant came from it */
  pcId?: number
  initiative: number | null
  dexMod: number
  ac?: number
  maxHp: number
  hp: number
  /** internal PC-HP synchronization lineage token written by the main-process DB; clients must preserve it verbatim */
  hpSyncRev?: number
  tempHp: number
  conditions: string[]
  concentration: string | null
  reactionUsed: boolean
  defeated: boolean
  monsterSlug?: string
  sourceAnchor?: string
  /** snapshot used for actions; independent of later cache updates */
  statblock?: MonsterStatblock
  note?: string
  sortOrder: number
}

export interface CombatState {
  id: string
  campaign: string
  fileRel: string
  name: string
  status: CombatStatus
  round: number
  activeId: string | null
  combatants: Combatant[]
  /** PC row ids already imported once; removing their combatants will not make them reappear */
  partyAutoLoadedIds?: number[]
  createdAt: string
  updatedAt: string
}

export type CombatEventKind =
  | 'combat-start'
  | 'combat-end'
  | 'round-start'
  | 'turn-start'
  | 'attack'
  | 'damage'
  | 'heal'
  | 'hp'
  | 'condition'
  | 'concentration'
  | 'reaction'
  | 'system'

export interface CombatEvent {
  id?: number
  /** client-generated idempotency key; repeated commits of the same mutation must not duplicate it */
  clientId?: string
  combatId: string
  campaign: string
  fileRel: string
  round: number
  kind: CombatEventKind
  actor?: string
  target?: string
  text: string
  dataJson?: string
  ts?: string
}

// ---- player-facing screen (druhé okno pro hráče) ----

/** everything the player window is allowed to see — no HP, AC, notes or DM text */
export type PlayerViewState =
  | { kind: 'idle' }
  | { kind: 'image'; url: string; title?: string }
  | {
      kind: 'initiative'
      title: string
      round: number
      entries: { name: string; active: boolean; defeated: boolean }[]
    }
  | { kind: 'text'; title?: string; text: string }

// ---- campaign clock / timekeeper ----

export interface CampaignClock {
  campaign: string
  /** total in-game minutes elapsed since day 0 of the campaign epoch */
  minutes: number
  /** optional label of the epoch/current era shown next to the date */
  epochLabel: string
}

// ---- sticky notes ----

export interface StickyNote {
  id: number
  campaign: string
  /** '' = poznámka celé kampaně, jinak vázaná na dokument */
  fileRel: string
  text: string
  color: string
  createdAt: string
}

export interface CombatCommit {
  state: CombatState
  events: Omit<CombatEvent, 'id' | 'ts'>[]
}

// ---- Gemini asset inventory ----

export type AssetKind = 'maps' | 'illustrations' | 'portraits' | 'scenes' | 'tokens' | 'other'

export interface AssetPrompt {
  /** number from `XX — Title` heading in gemini-prompty.txt */
  id: number
  title: string
  /** path inside campaign dir, e.g. maps/c2-01-taboriste-prehled.png */
  file: string
  /** raw spec after `|`, e.g. "4:3, cíl 3200 × 2400" */
  spec: string
  kind: AssetKind
  /** full English prompt text for Gemini */
  prompt: string
  /** shared brief from the `===` section block — prepended when copying */
  brief?: string
  /** file exists on disk */
  exists: boolean
  /** file size in bytes when it exists */
  size?: number
}

export interface AssetScan {
  campaign: string
  /** whether gemini-prompty.txt was found */
  hasPromptFile: boolean
  prompts: AssetPrompt[]
  /** files in asset dirs not covered by any prompt */
  extraFiles: string[]
  /** from inventar-obrazku.json when present */
  uploadedToVps: boolean | null
  omittedPromptIds: number[]
}

// ---- Map/image gallery ----

export interface GalleryImage {
  /** path relative to workspace root */
  rel: string
  name: string
  abs: string
  /** directory relative to the campaign root, '' for campaign root */
  dir: string
  size: number
  /** markdown files that link to this image */
  refs: { file: string; heading?: string }[]
}

export interface GalleryScan {
  campaign: string
  images: GalleryImage[]
}

export interface MonsterStatblock {
  slug: string
  name: string
  typeLine: string
  ac: string
  hp: number
  hpFormula: string
  speed: string
  abilities: Record<string, { score: number; mod: number }>
  extras: { label: string; value: string }[]
  sections: MonsterSection[]
  description: string
  sourceUrl: string
  /** public AideDD illustration URL when the monster has one */
  imageUrl?: string
}

// ---- AI assistant (continuous STT + hints) ----

export type TranscriptSource = 'mic' | 'sys'

/** one decoded speech segment from the STT sidecar */
/** quick-action kinds the AI assistant can generate on demand (phase 2);
 * 'auto' marks hints produced autonomously by the continuous loop (phase 3) */
export type AssistantHintKind = 'readaloud' | 'enemies' | 'npc' | 'recap' | 'advice' | 'custom' | 'auto'

export type AssistantHintStatus = 'new' | 'accepted' | 'dismissed'

/** live status of the continuous assistant loop (phase 3) */
export interface TranscriptCorrection {
  id: number
  campaign: string
  mishearing_fold: string
  canonical: string
  count: number
  source: 'auto' | 'manual'
  created_at: string
}

export interface AssistantHealthItem {
  label: string
  ok: boolean
  detail: string
}

export interface ContinuousState {
  running: boolean
  enabled: boolean
  /** human-readable reason when not running */
  reason: string
  ticks: number
  budgetUsed: number
  budgetCap: number
  lastTickAt: string | null
  memoryChars: number
  memorySummary: string
}

export interface AssistantHint {
  metadata_json?: string
  pinned?: number
  id: number
  session_id: number | null
  campaign: string
  kind: AssistantHintKind
  /** optional free-text refinement the DM typed along the quick action */
  prompt_hint: string
  content: string
  /** JSON array of human-readable tool action logs from the generating agent run */
  actions: string
  /** JSON array of validated structured action suggestions; execution always requires DM confirmation */
  suggestions_json: string
  status: AssistantHintStatus
  created_at: string
}

/** minimal push payload emitted whenever a hint is inserted. The full hint still
 * travels in assistant:hintNew for panel state; this compact event powers badges
 * and toasts outside the assistant tab without shipping the whole markdown body. */
export interface AssistantHintCreatedEvent {
  id: number
  session_id: number | null
  campaign: string
  kind: AssistantHintKind
  created_at: string
  preview: string
}

export interface TranscriptSegment {
  id: number
  session_id: number | null
  campaign: string
  source: TranscriptSource
  /** seconds since sidecar start (monotonic clock of the capture run) */
  t0: number
  t1: number
  text: string
  /** wall-clock ISO time when the segment was decoded */
  wall: string
  ts: string
}

export interface AssistantSettings {
  listeningProfile?: 'online' | 'table'
  copilotMode?: 'local' | 'cloud'
  serverPath?: string
  modelPath?: string
  contextTokens?: number
  cpuMode?: boolean
  /** python executable of the assistant venv */
  pythonPath: string
  /** dir with encoder/decoder/joiner int8 onnx + tokens.txt */
  modelDir: string
  /** silero vad onnx file */
  vadModel: string
  /** pulse source for the mic — 'auto', 'off' or explicit device name */
  micDevice: string
  /** pulse monitor source for system audio — 'auto', 'off' or explicit device */
  sysDevice: string
  /** start listening automatically when a session timer starts */
  autoStartWithSession: boolean
  /** continuous loop: autonomous scans of the transcript (phase 3) */
  continuousEnabled: boolean
  /** interval scan cadence in seconds (only fires when new transcript/events exist) */
  tickIntervalSec: number
  /** hard per-session token cap for autonomous activity (ticks + memory) */
  tickBudgetTokens: number
  /** model override for continuous ticks/memory — empty = the main llm.model.
   * A cheap small model (or local LM Studio endpoint) belongs here */
  tickModel: string
  /** rolling memory condensation cadence — every Nth LLM tick. Hidden tuning
   * knob (not in the settings UI); integration tests lower it */
  memoryTickInterval: number
  /** opt-in experiment: scan hlásí deklarované herní akce s pravidlovými poznámkami */
  experimentActions: boolean
  /** samostatný endpoint pro kontinuální ticky — typicky lokální llama-server/LM Studio.
   * Prázdné = použije se hlavní llm profil. */
  tickBaseUrl: string
  /** api klíč pro tick endpoint — u lokálních serverů nech prázdné */
  tickApiKey: string
}

export type AssistantSidecarState = 'off' | 'starting' | 'ready' | 'error'

export interface AssistantStatus {
  state: AssistantSidecarState
  error?: string
  sources: { mic: 'up' | 'down' | 'off'; sys: 'up' | 'down' | 'off' }
  /** monotonic seconds of the current capture run — renderer anchors t0/t1 with it */
  startedAt: string | null
  /** hardware-level input warnings from the sidecar watchdog (per source) */
  sourceWarnings?: Partial<Record<'mic' | 'sys', string>>
}
