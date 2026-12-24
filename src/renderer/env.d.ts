/// <reference types="vite/client" />
import type { CopilotApi } from '../shared/copilot'

import type {
  AppSettings,
  AssetScan,
  AudioFile,
  Campaign,
  GalleryScan,
  CanonEvent,
  CanonFact,
  ContradictionResult,
  ChatMessage,
  CombatCommit,
  CombatEvent,
  CombatState,
  DbEntity,
  DbNpc,
  EntityAlias,
  EntityWithAliases,
  DiceMacro,
  EncounterPreset,
  EncounterPresetEntry,
  Hook,
  LootItem,
  LoreHit,
  MonsterStatblock,
  NpcRelation,
  PartyMember,
  PartySnapshot,
  SessionEvent,
  ManualSessionEventKind,
  SessionRun,
  SessionUiState,
  PcItem,
  PlayerCharacter,
  SettingsSavePayload,
  AiApprovalRequest,
  AiWriteOperation,
  AiWritePreview,
  AssistantStatus,
  TranscriptSegment,
  AssistantHint,
  AssistantHintKind,
  AssistantHintStatus,
  AssistantHintCreatedEvent,
  ContinuousState,
  TranscriptCorrection,
  AssistantHealthItem,
  RulesIndexStatus,
  RulesSearchResult,
  CampaignClock,
  PlayerViewState,
  StickyNote
} from '../shared/types'
import type {
  DrConnectionStatus,
  DrFogMode,
  DrFogOperationResult,
  DrFogRectInput,
  DrIpcResult,
  DrMapDetail,
  DrMapSummary,
  DrMoveUnits,
  DrShareImageRequest,
  DrShareImageResult,
  DrTokenPatch
} from '../shared/dr'
import type { DiscordWebhookResult } from '../shared/discordWebhook'

type FileResult = { ok: true; content: string } | { ok: false; error: string }

interface LlmResult {
  ok: boolean
  content: string
  model: string
  error?: string
  actions?: string[]
  previews?: AiWritePreview[]
}

type RendererSettings = AppSettings & {
  llm: AppSettings['llm'] & { apiKeySet?: boolean }
  discord: AppSettings['discord'] & { webhookConfigured?: boolean }
}

export interface DmApi extends CopilotApi {
  listCampaigns(): Promise<Campaign[]>
  getSettings(): Promise<RendererSettings>
  saveSettings(s: SettingsSavePayload): Promise<boolean>
  discordTest(webhookUrl?: string): Promise<DiscordWebhookResult>
  discordSend(content: string): Promise<DiscordWebhookResult>
  readFile(rel: string): Promise<FileResult>
  writeFile(rel: string, content: string): Promise<{ ok: boolean; error?: string }>
  appendFile(rel: string, content: string): Promise<{ ok: boolean; error?: string }>
  removeSection(rel: string, heading: string): Promise<{ ok: boolean; error?: string }>
  watchFile(rel: string): Promise<boolean>
  unwatchFile(rel: string): Promise<boolean>
  fileExists(rel: string): Promise<boolean>
  openPath(rel: string): Promise<boolean>
  onFileChanged(cb: (rel: string) => void): () => void
  onOpenFile(cb: (rel: string) => void): () => void
  llmChat(
    messages: ChatMessage[],
    ctx?: { campaignId?: string | null; fileRel?: string | null },
    model?: string,
    requestId?: string
  ): Promise<LlmResult>
  onLlmToken(cb: (requestId: string, token: string) => void): () => void
  onAiApprovalRequest(cb: (request: AiApprovalRequest) => void): () => void
  respondAiApproval(id: string, approved: boolean): Promise<boolean>
  listAiWriteHistory(limit?: number): Promise<AiWriteOperation[]>
  rollbackAiWrite(opId?: number): Promise<{ ok: boolean; message: string }>
  listNpcs(campaign: string): Promise<DbNpc[]>
  upsertNpc(n: Omit<DbNpc, 'id'>): Promise<boolean>
  deleteNpc(id: number): Promise<boolean>
  updateNpc(
    id: number,
    fields: { status?: string; notes?: string; role?: string }
  ): Promise<boolean>
  listRelations(campaign: string): Promise<NpcRelation[]>
  addRelation(npcA: number, npcB: number, relation: string, note: string): Promise<number | false>
  deleteRelation(id: number): Promise<boolean>
  searchLore(campaign: string, query: string): Promise<LoreHit[]>
  refreshLoreIndex(campaign: string): Promise<number>
  searchRules(campaign: string, query: string, limit?: number): Promise<RulesSearchResult>
  rulesIndexStatus(campaign: string): Promise<RulesIndexStatus>
  listEntities(campaign: string): Promise<EntityWithAliases[]>
  upsertEntity(e: Omit<DbEntity, 'id'>): Promise<boolean>
  updateEntity(
    id: number,
    fields: { name?: string; role?: string; status?: string; notes?: string }
  ): Promise<boolean>
  deleteEntity(id: number): Promise<boolean>
  listAliases(entityId: number): Promise<EntityAlias[]>
  addAlias(entityId: number, alias: string): Promise<boolean>
  removeAlias(id: number): Promise<boolean>
  entityMentions(campaign: string, entityId: number): Promise<LoreHit[]>
  npcMentions(campaign: string, name: string): Promise<LoreHit[]>
  npcEntityId(campaign: string, name: string): Promise<number | null>
  listCanon(campaign: string): Promise<CanonFact[]>
  addCanon(f: Omit<CanonFact, 'id' | 'created_at'>): Promise<number>
  setCanonStatus(id: number, status: 'confirmed' | 'proposed'): Promise<boolean>
  updateCanonText(id: number, text: string): Promise<boolean>
  deleteCanon(id: number): Promise<boolean>
  mergeCanon(keepId: number, dropId: number, mergedText: string): Promise<boolean>
  listCanonEvents(factId: number): Promise<CanonEvent[]>
  checkCanonContradiction(campaign: string, factText: string): Promise<ContradictionResult>
  listHooks(campaign: string): Promise<Hook[]>
  addHook(campaign: string, pc: string, text: string): Promise<number>
  setHookStatus(id: number, status: 'open' | 'done'): Promise<boolean>
  listLoot(campaign: string): Promise<LootItem[]>
  addLoot(l: Omit<LootItem, 'id' | 'created_at'>): Promise<number>
  setLootStatus(id: number, status: LootItem['status']): Promise<boolean>
  deleteLoot(id: number): Promise<boolean>
  fetchMonster(
    input: string
  ): Promise<
    | { ok: true; monster: MonsterStatblock; cached: boolean }
    | { ok: false; error: string }
  >
  refreshMonster(
    slug: string
  ): Promise<{ ok: true; monster: MonsterStatblock } | { ok: false; error: string }>
  listMonsters(): Promise<{ slug: string; name: string; fetched_at: string }[]>
  listAssets(campaign: string): Promise<AssetScan>
  listGallery(campaign: string): Promise<GalleryScan>
  monsterToMarkdown(m: MonsterStatblock): Promise<string>
  listParty(campaign: string): Promise<PartyMember[]>
  saveParty(campaign: string, members: { name: string; level: number }[]): Promise<boolean>
  getPartySnapshot(campaign: string): Promise<PartySnapshot>
  listEncounterPresets(
    campaign: string,
    fileRel?: string,
    sectionAnchor?: string
  ): Promise<EncounterPreset[]>
  saveEncounterPreset(preset: {
    campaign: string
    fileRel: string
    sectionAnchor: string
    name: string
    entries: EncounterPresetEntry[]
  }): Promise<{ ok: true; id: number } | { ok: false; error: string }>
  deleteEncounterPreset(id: number): Promise<boolean>
  loadActiveCombat(campaign: string, fileRel: string): Promise<CombatState | null>
  getCombatEvents(combatId: string, limit?: number): Promise<CombatEvent[]>
  commitCombat(commit: CombatCommit): Promise<CombatState>
  deleteCombat(combatId: string): Promise<boolean>
  logRoll(entry: {
    expression: string
    total: number
    detail: string
    label: string
  }): Promise<boolean>
  startSession(
    campaign: string,
    fileRel: string,
    title: string
  ): Promise<{ ok: true; id: number } | { ok: false; error: string }>
  getActiveSession(): Promise<SessionRun | null>
  endSession(id: number): Promise<boolean>
  listRecentSessions(campaign: string, fileRel?: string, limit?: number): Promise<SessionRun[]>
  listSessionEvents(sessionId: number): Promise<SessionEvent[]>
  addSessionEvent(
    sessionId: number,
    kind: ManualSessionEventKind,
    text: string,
    data?: unknown
  ): Promise<{ ok: true; id: number } | { ok: false; error: string }>
  listPcs(campaign: string): Promise<PlayerCharacter[]>
  addPc(p: Omit<PlayerCharacter, 'id'>): Promise<{ ok: true; id: number } | { ok: false; error: string }>
  updatePc(id: number, fields: Partial<Omit<PlayerCharacter, 'id' | 'campaign'>>): Promise<boolean>
  deletePc(id: number): Promise<boolean>
  damagePc(id: number, amount: number): Promise<PlayerCharacter | null>
  healPc(id: number, amount: number): Promise<PlayerCharacter | null>
  addPcCondition(id: number, condition: string): Promise<PlayerCharacter | null>
  removePcCondition(id: number, condition: string): Promise<PlayerCharacter | null>
  listPcItems(pcId: number): Promise<PcItem[]>
  addPcItem(
    pcId: number,
    item: string,
    note: string,
    attuned: boolean
  ): Promise<{ ok: true; id: number } | { ok: false; error: string }>
  deletePcItem(id: number): Promise<boolean>
  setPcItemAttuned(id: number, attuned: boolean): Promise<boolean>
  getSessionUiState(campaign: string, fileRel: string): Promise<SessionUiState | null>
  saveSessionUiState(state: {
    campaign: string
    fileRel: string
    checklistJson: string
    elapsedMs: number
    runningSinceMs: number | null
    currentSceneAnchor?: string | null
    currentSceneStartedSec?: number | null
    sceneStartsJson?: string
  }): Promise<boolean>
  listDiceMacros(campaign: string): Promise<DiceMacro[]>
  addDiceMacro(macro: {
    campaign: string
    name: string
    expression: string
    targetName?: string
    notes?: string
  }): Promise<boolean>
  updateDiceMacro(
    id: number,
    fields: { name?: string; expression?: string; targetName?: string; notes?: string }
  ): Promise<boolean>
  deleteDiceMacro(id: number): Promise<boolean>
  listAudio(campaign: string): Promise<AudioFile[]>
  playerOpen(): Promise<boolean>
  playerClose(): Promise<boolean>
  playerIsOpen(): Promise<boolean>
  playerGetState(): Promise<PlayerViewState>
  playerShow(state: PlayerViewState): Promise<boolean>
  onPlayerState(cb: (state: PlayerViewState) => void): () => void
  onPlayerOpenChanged(cb: (open: boolean) => void): () => void
  kvGet(key: string): Promise<string | null>
  kvSet(key: string, value: string): Promise<boolean>
  clockGet(campaign: string): Promise<CampaignClock>
  clockSet(campaign: string, minutes: number, epochLabel?: string): Promise<CampaignClock | null>
  clockAdvance(campaign: string, deltaMinutes: number, label?: string): Promise<CampaignClock | null>
  stickyList(campaign: string, fileRel: string): Promise<StickyNote[]>
  stickyAdd(campaign: string, fileRel: string, text: string, color: string): Promise<number | null>
  stickyUpdate(id: number, fields: { text?: string; color?: string }): Promise<boolean>
  stickyDelete(id: number): Promise<boolean>
  drStatus(): Promise<DrIpcResult<DrConnectionStatus>>
  drListMaps(): Promise<DrIpcResult<DrMapSummary[]>>
  drGetMap(mapId: string): Promise<DrIpcResult<DrMapDetail>>
  drGetActiveMap(): Promise<DrIpcResult<DrMapDetail | null>>
  drSetActiveMap(mapId: string | null): Promise<DrIpcResult<{ activeMapId: string | null }>>
  drUpdateToken(mapId: string, tokenId: string, patch: DrTokenPatch): Promise<DrIpcResult<DrMapDetail>>
  drMoveToken(
    mapId: string,
    tokenId: string,
    dx: number,
    dy: number,
    units: DrMoveUnits
  ): Promise<DrIpcResult<DrMapDetail>>
  drPing(mapId: string, x: number, y: number): Promise<DrIpcResult<boolean>>
  drPingToken(mapId: string, tokenId: string): Promise<DrIpcResult<boolean>>
  drFogUniform(mapId: string, mode: DrFogMode): Promise<DrIpcResult<DrFogOperationResult>>
  drFogSend(mapId: string): Promise<DrIpcResult<DrFogOperationResult>>
  drFogRect(mapId: string, rect: DrFogRectInput, mode: DrFogMode): Promise<DrIpcResult<DrFogOperationResult>>
  drUploadShareImage(request: DrShareImageRequest): Promise<DrIpcResult<DrShareImageResult>>
  assistantStart(campaignId: string): Promise<{ ok: boolean; error?: string }>
  assistantStop(): Promise<boolean>
  assistantStatus(): Promise<AssistantStatus>
  assistantClearTranscript(campaignId: string, throughId: number): Promise<boolean>
  assistantSegments(
    campaignId: string,
    opts?: { sessionId?: number; limit?: number; sinceId?: number }
  ): Promise<TranscriptSegment[]>
  onAssistantSegment(
    cb: (seg: { id: number; source: 'mic' | 'sys'; t0: number; t1: number; text: string; wall: string }) => void
  ): () => void
  onAssistantStatus(cb: (status: AssistantStatus) => void): () => void
  assistantHint(
    campaignId: string,
    fileRel: string | null,
    kind: AssistantHintKind,
    promptHint?: string
  ): Promise<{ ok: boolean; error?: string; busy?: boolean }>
  assistantHints(campaignId: string): Promise<AssistantHint[]>
  assistantHintStatus(id: number, status: AssistantHintStatus): Promise<boolean>
  onAssistantHint(cb: (hint: AssistantHint) => void): () => void
  onAssistantHintCreated(cb: (hint: AssistantHintCreatedEvent) => void): () => void
  onAssistantHintBusy(cb: (busy: boolean) => void): () => void
    assistantCorrections: (campaignId: string) => Promise<TranscriptCorrection[]>
  assistantCorrectionAdd: (campaignId: string, mishearing: string, canonical: string) => Promise<boolean>
  assistantCorrectionDelete: (id: number) => Promise<boolean>
  assistantHealth: () => Promise<AssistantHealthItem[]>
  llmTestEndpoint: (baseUrl: string, apiKey: string, model: string) => Promise<{ ok: boolean; content: string; error?: string }>
assistantContinuous(): Promise<ContinuousState>
  assistantMemory(sessionId?: number): Promise<string>
  onAssistantContinuous(cb: (state: ContinuousState) => void): () => void
}

declare global {
  interface Window {
    api: DmApi
  }
}
