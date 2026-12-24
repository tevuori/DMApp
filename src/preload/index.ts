import { contextBridge, ipcRenderer } from 'electron'
import type { CopilotApi, CopilotSnapshot } from '../shared/copilot'

const openFileListeners = new Set<(rel: string) => void>()
let pendingOpenFile: string | null = null
ipcRenderer.on('app:open-file', (_event, rel: string) => {
  if (openFileListeners.size) for (const listener of openFileListeners) listener(rel)
  else pendingOpenFile = rel
})

const copilotApi: CopilotApi = {
  copilotOpen: (campaign, fileRel) => ipcRenderer.invoke('copilot:open', campaign, fileRel),
  copilotSnapshot: () => ipcRenderer.invoke('copilot:snapshot'),
  onCopilotState: callback => {
    const listener = (_event: unknown, state: CopilotSnapshot): void => callback(state)
    ipcRenderer.on('copilot:state', listener)
    return () => ipcRenderer.removeListener('copilot:state', listener)
  },
  copilotPause: paused => ipcRenderer.invoke('copilot:pause', paused),
  copilotCancel: () => ipcRenderer.invoke('copilot:cancel'),
  copilotContext: (file, anchor) => ipcRenderer.invoke('copilot:context', file, anchor),
  copilotRequest: (question, category) => ipcRenderer.invoke('copilot:request', question, category),
  copilotCard: (id, action) => ipcRenderer.invoke('copilot:card', id, action),
  copilotSource: file => ipcRenderer.invoke('copilot:source', file),
  copilotFullscreen: enabled => ipcRenderer.invoke('copilot:fullscreen', enabled),
  copilotRefreshIndex: () => ipcRenderer.invoke('copilot:refreshIndex'),
  copilotRuntimeStatus: () => ipcRenderer.invoke('copilot:runtimeStatus'),
  copilotRuntimeStart: () => ipcRenderer.invoke('copilot:runtimeStart'),
  copilotRuntimeStop: () => ipcRenderer.invoke('copilot:runtimeStop'),
  copilotTest: () => ipcRenderer.invoke('copilot:test')
}
import type {
  CanonEvent,
  CanonFact,
  ContradictionResult,
  ChatMessage,
  CombatCommit,
  CombatEvent,
  CombatState,
  DbEntity,
  DbNpc,
  DiceMacro,
  EncounterPreset,
  EncounterPresetEntry,
  Hook,
  LootItem,
  MonsterStatblock,
  ManualSessionEventKind,
  PartySnapshot,
  PcItem,
  PlayerCharacter,
  SettingsSavePayload,
  AiApprovalRequest,
  AiWriteOperation,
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

const api = {
  ...copilotApi,
  listCampaigns: () => ipcRenderer.invoke('campaigns:list'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s: SettingsSavePayload) =>
    ipcRenderer.invoke('settings:save', s),
  discordTest: (webhookUrl?: string) => ipcRenderer.invoke('discord:test', webhookUrl),
  discordSend: (content: string) => ipcRenderer.invoke('discord:send', content),
  readFile: (rel: string) => ipcRenderer.invoke('fs:read', rel),
  writeFile: (rel: string, content: string) => ipcRenderer.invoke('fs:write', rel, content),
  appendFile: (rel: string, content: string) =>
    ipcRenderer.invoke('fs:append', rel, content),
  removeSection: (rel: string, heading: string) =>
    ipcRenderer.invoke('fs:removeSection', rel, heading),
  watchFile: (rel: string) => ipcRenderer.invoke('fs:watch', rel),
  unwatchFile: (rel: string) => ipcRenderer.invoke('fs:unwatch', rel),
  fileExists: (rel: string) => ipcRenderer.invoke('fs:exists', rel),
  openPath: (rel: string) => ipcRenderer.invoke('shell:openPath', rel),
  onFileChanged: (cb: (rel: string) => void) => {
    const handler = (_e: unknown, rel: string): void => cb(rel)
    ipcRenderer.on('file:changed', handler)
    return () => ipcRenderer.removeListener('file:changed', handler)
  },
  onOpenFile: (cb: (rel: string) => void) => {
    openFileListeners.add(cb)
    if (pendingOpenFile) { const rel = pendingOpenFile; pendingOpenFile = null; cb(rel) }
    return () => { openFileListeners.delete(cb) }
  },
  llmChat: (
    messages: ChatMessage[],
    ctx?: { campaignId?: string | null; fileRel?: string | null },
    model?: string,
    requestId?: string
  ) => ipcRenderer.invoke('llm:chat', messages, ctx, model, requestId),
  onLlmToken: (cb: (requestId: string, token: string) => void) => {
    const handler = (_e: unknown, requestId: string, token: string): void => cb(requestId, token)
    ipcRenderer.on('llm:token', handler)
    return () => ipcRenderer.removeListener('llm:token', handler)
  },
  onAiApprovalRequest: (cb: (request: AiApprovalRequest) => void) => {
    const handler = (_e: unknown, request: AiApprovalRequest): void => cb(request)
    ipcRenderer.on('ai:approval-request', handler)
    return () => ipcRenderer.removeListener('ai:approval-request', handler)
  },
  respondAiApproval: (id: string, approved: boolean) =>
    ipcRenderer.invoke('ai:respondApproval', id, approved),
  listAiWriteHistory: (limit?: number): Promise<AiWriteOperation[]> =>
    ipcRenderer.invoke('ai:history', limit),
  rollbackAiWrite: (opId?: number): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke('ai:rollback', opId),
  listNpcs: (campaign: string): Promise<DbNpc[]> =>
    ipcRenderer.invoke('npc:list', campaign),
  upsertNpc: (n: Omit<DbNpc, 'id'>) => ipcRenderer.invoke('npc:upsert', n),
  deleteNpc: (id: number) => ipcRenderer.invoke('npc:delete', id),
  updateNpc: (id: number, fields: { status?: string; notes?: string; role?: string }) =>
    ipcRenderer.invoke('npc:update', id, fields),
  listRelations: (campaign: string) => ipcRenderer.invoke('npc:relations', campaign),
  addRelation: (npcA: number, npcB: number, relation: string, note: string) =>
    ipcRenderer.invoke('npc:addRelation', npcA, npcB, relation, note),
  deleteRelation: (id: number) => ipcRenderer.invoke('npc:deleteRelation', id),
  searchLore: (campaign: string, query: string) =>
    ipcRenderer.invoke('lore:search', campaign, query),
  refreshLoreIndex: (campaign: string) => ipcRenderer.invoke('lore:refresh', campaign),
  searchRules: (campaign: string, query: string, limit?: number): Promise<RulesSearchResult> =>
    ipcRenderer.invoke('rules:search', campaign, query, limit),
  rulesIndexStatus: (campaign: string): Promise<RulesIndexStatus> =>
    ipcRenderer.invoke('rules:status', campaign),
  listEntities: (campaign: string) => ipcRenderer.invoke('entity:list', campaign),
  upsertEntity: (e: Omit<DbEntity, 'id'>) => ipcRenderer.invoke('entity:upsert', e),
  updateEntity: (
    id: number,
    fields: { name?: string; role?: string; status?: string; notes?: string }
  ) => ipcRenderer.invoke('entity:update', id, fields),
  deleteEntity: (id: number) => ipcRenderer.invoke('entity:delete', id),
  listAliases: (entityId: number) => ipcRenderer.invoke('entity:aliases', entityId),
  addAlias: (entityId: number, alias: string) =>
    ipcRenderer.invoke('entity:addAlias', entityId, alias),
  removeAlias: (id: number) => ipcRenderer.invoke('entity:removeAlias', id),
  entityMentions: (campaign: string, entityId: number) =>
    ipcRenderer.invoke('entity:mentions', campaign, entityId),
  npcMentions: (campaign: string, name: string) =>
    ipcRenderer.invoke('npc:mentions', campaign, name),
  npcEntityId: (campaign: string, name: string) =>
    ipcRenderer.invoke('npc:entityId', campaign, name),
  listCanon: (campaign: string): Promise<CanonFact[]> =>
    ipcRenderer.invoke('canon:list', campaign),
  addCanon: (f: Omit<CanonFact, 'id' | 'created_at'>) => ipcRenderer.invoke('canon:add', f),
  setCanonStatus: (id: number, status: 'confirmed' | 'proposed') =>
    ipcRenderer.invoke('canon:setStatus', id, status),
  updateCanonText: (id: number, text: string) => ipcRenderer.invoke('canon:updateText', id, text),
  deleteCanon: (id: number) => ipcRenderer.invoke('canon:delete', id),
  mergeCanon: (keepId: number, dropId: number, mergedText: string) =>
    ipcRenderer.invoke('canon:merge', keepId, dropId, mergedText),
  listCanonEvents: (factId: number): Promise<CanonEvent[]> =>
    ipcRenderer.invoke('canon:events', factId),
  checkCanonContradiction: (campaign: string, factText: string): Promise<ContradictionResult> =>
    ipcRenderer.invoke('canon:checkContradiction', campaign, factText),
  listHooks: (campaign: string): Promise<Hook[]> =>
    ipcRenderer.invoke('hooks:list', campaign),
  addHook: (campaign: string, pc: string, text: string) =>
    ipcRenderer.invoke('hooks:add', campaign, pc, text),
  setHookStatus: (id: number, status: 'open' | 'done') =>
    ipcRenderer.invoke('hooks:setStatus', id, status),
  listLoot: (campaign: string) => ipcRenderer.invoke('loot:list', campaign),
  addLoot: (l: Omit<LootItem, 'id' | 'created_at'>) => ipcRenderer.invoke('loot:add', l),
  setLootStatus: (id: number, status: LootItem['status']) =>
    ipcRenderer.invoke('loot:setStatus', id, status),
  deleteLoot: (id: number) => ipcRenderer.invoke('loot:delete', id),
  fetchMonster: (input: string) => ipcRenderer.invoke('monster:fetch', input),
  refreshMonster: (slug: string) => ipcRenderer.invoke('monster:refresh', slug),
  listMonsters: () => ipcRenderer.invoke('monster:list'),
  listAssets: (campaign: string) => ipcRenderer.invoke('assets:list', campaign),
  listGallery: (campaign: string) => ipcRenderer.invoke('gallery:list', campaign),
  monsterToMarkdown: (m: MonsterStatblock) => ipcRenderer.invoke('monster:toMarkdown', m),
  listParty: async (campaign: string): Promise<{ id: number; name: string; level: number }[]> =>
    ((await ipcRenderer.invoke('party:list', campaign)) as PlayerCharacter[]).map((p) => ({
      id: p.id,
      name: p.name,
      level: p.level
    })),
  saveParty: (campaign: string, members: { name: string; level: number }[]) =>
    ipcRenderer.invoke('party:save', campaign, members),
  listEncounterPresets: (
    campaign: string,
    fileRel?: string,
    sectionAnchor?: string
  ): Promise<EncounterPreset[]> =>
    ipcRenderer.invoke('encounter:listPresets', campaign, fileRel, sectionAnchor),
  saveEncounterPreset: (preset: {
    campaign: string
    fileRel: string
    sectionAnchor: string
    name: string
    entries: EncounterPresetEntry[]
  }): Promise<{ ok: true; id: number } | { ok: false; error: string }> =>
    ipcRenderer.invoke('encounter:savePreset', preset),
  deleteEncounterPreset: (id: number): Promise<boolean> =>
    ipcRenderer.invoke('encounter:deletePreset', id),
  loadActiveCombat: (campaign: string, fileRel: string): Promise<CombatState | null> =>
    ipcRenderer.invoke('combat:loadActive', campaign, fileRel),
  getCombatEvents: (combatId: string, limit?: number): Promise<CombatEvent[]> =>
    ipcRenderer.invoke('combat:events', combatId, limit),
  commitCombat: (commit: CombatCommit): Promise<CombatState> =>
    ipcRenderer.invoke('combat:commit', commit),
  deleteCombat: (combatId: string): Promise<boolean> =>
    ipcRenderer.invoke('combat:delete', combatId),
  logRoll: (entry: { expression: string; total: number; detail: string; label: string }) =>
    ipcRenderer.invoke('rolls:log', entry),
  startSession: (campaign: string, fileRel: string, title: string) =>
    ipcRenderer.invoke('session:start', campaign, fileRel, title),
  getActiveSession: () => ipcRenderer.invoke('session:active'),
  endSession: (id: number) => ipcRenderer.invoke('session:end', id),
  listRecentSessions: (campaign: string, fileRel?: string, limit?: number) =>
    ipcRenderer.invoke('session:listRecent', campaign, fileRel, limit),
  listSessionEvents: (sessionId: number) => ipcRenderer.invoke('session:events', sessionId),
  addSessionEvent: (sessionId: number, kind: ManualSessionEventKind, text: string, data?: unknown) =>
    ipcRenderer.invoke('session:addEvent', sessionId, kind, text, data),
  // --- party / PCs ---
  listPcs: (campaign: string): Promise<PlayerCharacter[]> =>
    ipcRenderer.invoke('party:list', campaign),
  addPc: (p: Omit<PlayerCharacter, 'id'>) => ipcRenderer.invoke('party:add', p),
  updatePc: (id: number, fields: Partial<Omit<PlayerCharacter, 'id' | 'campaign'>>) =>
    ipcRenderer.invoke('party:update', id, fields),
  deletePc: (id: number) => ipcRenderer.invoke('party:delete', id),
  damagePc: (id: number, amount: number): Promise<PlayerCharacter | null> =>
    ipcRenderer.invoke('party:damage', id, amount),
  healPc: (id: number, amount: number): Promise<PlayerCharacter | null> =>
    ipcRenderer.invoke('party:heal', id, amount),
  addPcCondition: (id: number, condition: string): Promise<PlayerCharacter | null> =>
    ipcRenderer.invoke('party:addCondition', id, condition),
  removePcCondition: (id: number, condition: string): Promise<PlayerCharacter | null> =>
    ipcRenderer.invoke('party:removeCondition', id, condition),
  listPcItems: (pcId: number): Promise<PcItem[]> =>
    ipcRenderer.invoke('party:listItems', pcId),
  addPcItem: (pcId: number, item: string, note: string, attuned: boolean) =>
    ipcRenderer.invoke('party:addItem', pcId, item, note, attuned),
  deletePcItem: (id: number) => ipcRenderer.invoke('party:deleteItem', id),
  setPcItemAttuned: (id: number, attuned: boolean): Promise<boolean> =>
    ipcRenderer.invoke('party:setAttuned', id, attuned),
  getPartySnapshot: (campaign: string): Promise<PartySnapshot> =>
    ipcRenderer.invoke('party:getSnapshot', campaign),
  getSessionUiState: (campaign: string, fileRel: string) =>
    ipcRenderer.invoke('session:getUiState', campaign, fileRel),
  saveSessionUiState: (state: {
    campaign: string
    fileRel: string
    checklistJson: string
    elapsedMs: number
    runningSinceMs: number | null
    currentSceneAnchor?: string | null
    currentSceneStartedSec?: number | null
    sceneStartsJson?: string
  }) => ipcRenderer.invoke('session:saveUiState', state),
  listDiceMacros: (campaign: string): Promise<DiceMacro[]> =>
    ipcRenderer.invoke('diceMacros:list', campaign),
  addDiceMacro: (macro: {
    campaign: string
    name: string
    expression: string
    targetName?: string
    notes?: string
  }) => ipcRenderer.invoke('diceMacros:add', macro),
  updateDiceMacro: (
    id: number,
    fields: { name?: string; expression?: string; targetName?: string; notes?: string }
  ) => ipcRenderer.invoke('diceMacros:update', id, fields),
  deleteDiceMacro: (id: number) => ipcRenderer.invoke('diceMacros:delete', id),
  listAudio: (campaign: string) => ipcRenderer.invoke('audio:list', campaign),
  // --- player-facing screen ---
  playerOpen: (): Promise<boolean> => ipcRenderer.invoke('player:open'),
  playerClose: () => ipcRenderer.invoke('player:close'),
  playerIsOpen: (): Promise<boolean> => ipcRenderer.invoke('player:isOpen'),
  playerGetState: (): Promise<PlayerViewState> => ipcRenderer.invoke('player:getState'),
  playerShow: (state: PlayerViewState): Promise<boolean> => ipcRenderer.invoke('player:show', state),
  onPlayerState: (cb: (state: PlayerViewState) => void) => {
    const handler = (_e: unknown, state: PlayerViewState): void => cb(state)
    ipcRenderer.on('player:state', handler)
    return () => ipcRenderer.removeListener('player:state', handler)
  },
  onPlayerOpenChanged: (cb: (open: boolean) => void) => {
    const handler = (_e: unknown, open: boolean): void => cb(open)
    ipcRenderer.on('player:open-changed', handler)
    return () => ipcRenderer.removeListener('player:open-changed', handler)
  },
  // --- generic kv store ---
  kvGet: (key: string): Promise<string | null> => ipcRenderer.invoke('kv:get', key),
  kvSet: (key: string, value: string): Promise<boolean> => ipcRenderer.invoke('kv:set', key, value),
  // --- campaign clock ---
  clockGet: (campaign: string): Promise<CampaignClock> => ipcRenderer.invoke('clock:get', campaign),
  clockSet: (campaign: string, minutes: number, epochLabel?: string): Promise<CampaignClock | null> =>
    ipcRenderer.invoke('clock:set', campaign, minutes, epochLabel),
  clockAdvance: (campaign: string, deltaMinutes: number, label?: string): Promise<CampaignClock | null> =>
    ipcRenderer.invoke('clock:advance', campaign, deltaMinutes, label),
  // --- sticky notes ---
  stickyList: (campaign: string, fileRel: string): Promise<StickyNote[]> =>
    ipcRenderer.invoke('sticky:list', campaign, fileRel),
  stickyAdd: (campaign: string, fileRel: string, text: string, color: string): Promise<number | null> =>
    ipcRenderer.invoke('sticky:add', campaign, fileRel, text, color),
  stickyUpdate: (id: number, fields: { text?: string; color?: string }): Promise<boolean> =>
    ipcRenderer.invoke('sticky:update', id, fields),
  stickyDelete: (id: number): Promise<boolean> => ipcRenderer.invoke('sticky:delete', id),
  // --- Dungeon Revealer live cockpit ---
  drStatus: (): Promise<DrIpcResult<DrConnectionStatus>> => ipcRenderer.invoke('dr:status'),
  drListMaps: (): Promise<DrIpcResult<DrMapSummary[]>> => ipcRenderer.invoke('dr:listMaps'),
  drGetMap: (mapId: string): Promise<DrIpcResult<DrMapDetail>> => ipcRenderer.invoke('dr:getMap', mapId),
  drGetActiveMap: (): Promise<DrIpcResult<DrMapDetail | null>> => ipcRenderer.invoke('dr:getActiveMap'),
  drSetActiveMap: (mapId: string | null): Promise<DrIpcResult<{ activeMapId: string | null }>> =>
    ipcRenderer.invoke('dr:setActiveMap', mapId),
  drUpdateToken: (mapId: string, tokenId: string, patch: DrTokenPatch): Promise<DrIpcResult<DrMapDetail>> =>
    ipcRenderer.invoke('dr:updateToken', mapId, tokenId, patch),
  drMoveToken: (
    mapId: string,
    tokenId: string,
    dx: number,
    dy: number,
    units: DrMoveUnits
  ): Promise<DrIpcResult<DrMapDetail>> => ipcRenderer.invoke('dr:moveToken', mapId, tokenId, dx, dy, units),
  drPing: (mapId: string, x: number, y: number): Promise<DrIpcResult<boolean>> =>
    ipcRenderer.invoke('dr:ping', mapId, x, y),
  drPingToken: (mapId: string, tokenId: string): Promise<DrIpcResult<boolean>> =>
    ipcRenderer.invoke('dr:pingToken', mapId, tokenId),
  drFogUniform: (mapId: string, mode: DrFogMode): Promise<DrIpcResult<DrFogOperationResult>> =>
    ipcRenderer.invoke('dr:fogUniform', mapId, mode),
  drFogSend: (mapId: string): Promise<DrIpcResult<DrFogOperationResult>> =>
    ipcRenderer.invoke('dr:fogSend', mapId),
  drFogRect: (mapId: string, rect: DrFogRectInput, mode: DrFogMode): Promise<DrIpcResult<DrFogOperationResult>> =>
    ipcRenderer.invoke('dr:fogRect', mapId, rect, mode),
  drUploadShareImage: (request: DrShareImageRequest): Promise<DrIpcResult<DrShareImageResult>> =>
    ipcRenderer.invoke('dr:uploadShareImage', request),
  // --- AI assistant (continuous STT) ---
  assistantStart: (campaignId: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('assistant:start', campaignId),
  assistantStop: () => ipcRenderer.invoke('assistant:stop'),
  assistantStatus: (): Promise<AssistantStatus> => ipcRenderer.invoke('assistant:status'),
  assistantClearTranscript: (campaignId: string, throughId: number): Promise<boolean> =>
    ipcRenderer.invoke('assistant:clearTranscript', campaignId, throughId),
  assistantSegments: (
    campaignId: string,
    opts?: { sessionId?: number; limit?: number; sinceId?: number }
  ): Promise<TranscriptSegment[]> => ipcRenderer.invoke('assistant:segments', campaignId, opts),
  onAssistantSegment: (
    cb: (seg: { id: number; source: 'mic' | 'sys'; t0: number; t1: number; text: string; wall: string }) => void
  ) => {
    const handler = (
      _e: unknown,
      seg: { id: number; source: 'mic' | 'sys'; t0: number; t1: number; text: string; wall: string }
    ): void => cb(seg)
    ipcRenderer.on('assistant:segment', handler)
    return () => ipcRenderer.removeListener('assistant:segment', handler)
  },
  onAssistantStatus: (cb: (status: AssistantStatus) => void) => {
    const handler = (_e: unknown, status: AssistantStatus): void => cb(status)
    ipcRenderer.on('assistant:status', handler)
    return () => ipcRenderer.removeListener('assistant:status', handler)
  },
  // --- AI assistant hints (phase 2) ---
  assistantHint: (
    campaignId: string,
    fileRel: string | null,
    kind: AssistantHintKind,
    promptHint?: string
  ): Promise<{ ok: boolean; error?: string; busy?: boolean }> =>
    ipcRenderer.invoke('assistant:hint', campaignId, fileRel, kind, promptHint),
  assistantHints: (campaignId: string): Promise<AssistantHint[]> =>
    ipcRenderer.invoke('assistant:hints', campaignId),
  assistantHintStatus: (id: number, status: AssistantHintStatus): Promise<boolean> =>
    ipcRenderer.invoke('assistant:hintStatus', id, status),
  onAssistantHint: (cb: (hint: AssistantHint) => void) => {
    const handler = (_e: unknown, hint: AssistantHint): void => cb(hint)
    ipcRenderer.on('assistant:hintNew', handler)
    return () => ipcRenderer.removeListener('assistant:hintNew', handler)
  },
  onAssistantHintCreated: (cb: (hint: AssistantHintCreatedEvent) => void) => {
    const handler = (_e: unknown, hint: AssistantHintCreatedEvent): void => cb(hint)
    ipcRenderer.on('assistant:hint-created', handler)
    return () => ipcRenderer.removeListener('assistant:hint-created', handler)
  },
  onAssistantHintBusy: (cb: (busy: boolean) => void) => {
    const handler = (_e: unknown, busy: boolean): void => cb(busy)
    ipcRenderer.on('assistant:hintBusy', handler)
    return () => ipcRenderer.removeListener('assistant:hintBusy', handler)
  },
  // --- continuous loop (phase 3) ---
  assistantCorrections: (campaignId: string): Promise<TranscriptCorrection[]> =>
    ipcRenderer.invoke('assistant:corrections', campaignId),
  assistantCorrectionAdd: (campaignId: string, mishearing: string, canonical: string): Promise<boolean> =>
    ipcRenderer.invoke('assistant:correctionAdd', campaignId, mishearing, canonical),
  assistantCorrectionDelete: (id: number): Promise<boolean> =>
    ipcRenderer.invoke('assistant:correctionDelete', id),
  assistantHealth: (): Promise<AssistantHealthItem[]> => ipcRenderer.invoke('assistant:health'),
  llmTestEndpoint: (baseUrl: string, apiKey: string, model: string): Promise<{ ok: boolean; content: string; error?: string }> =>
    ipcRenderer.invoke('llm:testEndpoint', baseUrl, apiKey, model),
  assistantContinuous: (): Promise<ContinuousState> => ipcRenderer.invoke('assistant:continuous'),
  assistantMemory: (sessionId?: number): Promise<string> => ipcRenderer.invoke('assistant:memory', sessionId),
  onAssistantContinuous: (cb: (state: ContinuousState) => void) => {
    const handler = (_e: unknown, state: ContinuousState): void => cb(state)
    ipcRenderer.on('assistant:continuous', handler)
    return () => ipcRenderer.removeListener('assistant:continuous', handler)
  }
}

export type DmApi = typeof api

contextBridge.exposeInMainWorld('api', api)
