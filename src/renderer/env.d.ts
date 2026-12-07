/// <reference types="vite/client" />

import type {
  AppSettings,
  AssetScan,
  Campaign,
  GalleryScan,
  CanonFact,
  ChatMessage,
  CombatCommit,
  CombatEvent,
  CombatState,
  DbEntity,
  DbNpc,
  EntityAlias,
  EntityWithAliases,
  Hook,
  LootItem,
  LoreHit,
  MonsterStatblock,
  NpcRelation,
  SessionEvent,
  ManualSessionEventKind,
  SessionRun
} from '../shared/types'

type FileResult = { ok: true; content: string } | { ok: false; error: string }

interface LlmResult {
  ok: boolean
  content: string
  model: string
  error?: string
  actions?: string[]
}

export interface DmApi {
  listCampaigns(): Promise<Campaign[]>
  getSettings(): Promise<AppSettings & { llm: { apiKeySet?: boolean } }>
  saveSettings(s: AppSettings & { apiKey?: string }): Promise<boolean>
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
    model?: string
  ): Promise<LlmResult>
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
  addCanon(f: Omit<CanonFact, 'id'>): Promise<number>
  setCanonStatus(id: number, status: 'confirmed' | 'proposed'): Promise<boolean>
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
  loadActiveCombat(campaign: string, fileRel: string): Promise<CombatState | null>
  getCombatEvents(combatId: string, limit?: number): Promise<CombatEvent[]>
  commitCombat(commit: CombatCommit): Promise<boolean>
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
}

declare global {
  interface Window {
    api: DmApi
  }
}
