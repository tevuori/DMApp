import { contextBridge, ipcRenderer } from 'electron'
import type {
  AppSettings,
  CanonFact,
  ChatMessage,
  CombatCommit,
  CombatEvent,
  CombatState,
  DbNpc,
  DiceMacro,
  Hook,
  LootItem,
  MonsterStatblock,
  ManualSessionEventKind
} from '../shared/types'

const api = {
  listCampaigns: () => ipcRenderer.invoke('campaigns:list'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s: AppSettings & { apiKey?: string }) =>
    ipcRenderer.invoke('settings:save', s),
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
    const handler = (_e: unknown, rel: string): void => cb(rel)
    ipcRenderer.on('app:open-file', handler)
    return () => ipcRenderer.removeListener('app:open-file', handler)
  },
  llmChat: (
    messages: ChatMessage[],
    ctx?: { campaignId?: string | null; fileRel?: string | null },
    model?: string
  ) => ipcRenderer.invoke('llm:chat', messages, ctx, model),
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
  listCanon: (campaign: string): Promise<CanonFact[]> =>
    ipcRenderer.invoke('canon:list', campaign),
  addCanon: (f: Omit<CanonFact, 'id'>) => ipcRenderer.invoke('canon:add', f),
  setCanonStatus: (id: number, status: 'confirmed' | 'proposed') =>
    ipcRenderer.invoke('canon:setStatus', id, status),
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
  loadActiveCombat: (campaign: string, fileRel: string): Promise<CombatState | null> =>
    ipcRenderer.invoke('combat:loadActive', campaign, fileRel),
  getCombatEvents: (combatId: string, limit?: number): Promise<CombatEvent[]> =>
    ipcRenderer.invoke('combat:events', combatId, limit),
  commitCombat: (commit: CombatCommit): Promise<boolean> =>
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
  getSessionUiState: (campaign: string, fileRel: string) =>
    ipcRenderer.invoke('session:getUiState', campaign, fileRel),
  saveSessionUiState: (state: {
    campaign: string
    fileRel: string
    checklistJson: string
    elapsedMs: number
    runningSinceMs: number | null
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
  listAudio: (campaign: string) => ipcRenderer.invoke('audio:list', campaign)
}

export type DmApi = typeof api

contextBridge.exposeInMainWorld('api', api)
