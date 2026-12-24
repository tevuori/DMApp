import { ipcMain, BrowserWindow, shell, dialog } from 'electron'
import { readFileSync, writeFileSync, watch, existsSync, mkdirSync, rmSync, statSync } from 'fs'
import type { FSWatcher } from 'fs'
import { dirname, isAbsolute, relative, resolve } from 'path'
import { randomUUID } from 'crypto'
import { listCampaigns, resolveInWorkspace, scanAudio, scanGallery, scanCampaignArchiveFiles } from './campaigns'
import { createPartyBackup, parsePartyBackup } from '../shared/partyBackup'
import { CAMPAIGN_BACKUP_FORMAT, CAMPAIGN_BACKUP_VERSION, parseCampaignBackup } from '../shared/campaignBackup'
import { parsePlayerDisplayRequest, projectPartyForPlayers } from '../shared/playerDisplay'
import {
  curtainPlayerDisplay,
  getPlayerDisplaySnapshot,
  getPlayerDisplayWindow,
  openPlayerDisplayWindow,
  publishPlayerDisplaySnapshot,
  togglePlayerDisplayFullscreen
} from './playerDisplayWindow'
import { entityMentions, refreshLoreIndex, searchLoreFts } from './loreIndex'
import { refreshRulesIndex, searchRulesReference, resolveBuiltinRulesReference } from './rulesIndex'
import { removeSectionFromText } from './sections'
import { getSettings, maskSettingsForRenderer, saveSettings } from './settings'
import { llmAgentChat, llmChat } from './llm'
import type { AgentCtx } from './llmTools'
import {
  addAlias,
  addCanon,
  addDiceMacro,
  addHook,
  deleteCanon,
  listCanonEvents,
  mergeCanonFacts,
  updateCanonText,
  addLoot,
  addRelation,
  deleteDiceMacro,
  deleteEntity,
  deleteEncounterPreset,
  deleteLoot,
  deleteNpc,
  deleteRelation,
  entityForNpc,
  getEntityById,
  getMonster,
  getSessionUiState,
  listAliases,
  listCanon,
  listDiceMacros,
  listEncounterPresets,
  listEntities,
  listHooks,
  listLoot,
  listMonsters,
  listNpcs,
  listRelations,
  removeAlias,
  updateEntity,
  upsertEntity,
  commitCombat,
  deleteCombat,
  getActiveCombat,
  getCombatEvents,
  listRecentSessions,
  listSessionEvents,
  listTranscriptSegments,
  clearTranscriptSegments,
  recordRoll,
  saveEncounterPreset,
  saveMonster,
  saveSessionUiState,
  setCanonStatus,
  setHookStatus,
  setLootStatus,
  startSession,
  endSession,
  getActiveSession,
  addSessionEvent,
  updateDiceMacro,
  updateNpc,
  upsertNpc,
  addPc,
  addPcCondition,
  addPcItem,
  damagePc,
  deletePc,
  deletePcItem,
  getPartySnapshot,
  healPc,
  listPcItems,
  listPcs,
  importPartyBackup,
  exportCampaignDatabase,
  importCampaignDatabase,
  removePcCondition,
  setPcItemAttuned,
  updatePc,
  saveParty
,
  listAssistantHints
,
  setAssistantHintStatus
,
  getSessionMemory
,
  listTranscriptCorrections,
  upsertTranscriptCorrection,
  deleteTranscriptCorrection,
  foldText} from './db'
import { fetchMonster, monsterToMarkdown, slugFromInput } from './aidedd'
import { assistantRunning, assistantStatus, initAssistantEvents, startAssistant, stopAssistant ,
  assistantHealthCheck
} from './assistant/sidecar'
import { generateHint, continuousState, initContinuousLoop, reconcileContinuousLoop, copilotSnapshot, setCopilotContext, pauseCopilot, requestCopilot, refreshCopilotCards, cancelCopilotRequest, prepareCopilotIndex, copilotEndpoint, clearCopilotTranscript, sceneContextChanged } from './assistant/service'
import { openCopilotWindow } from './assistant/window'
import { isAssistantWindow } from './assistant/events'
import { startLocalRuntime, stopLocalRuntime, runtimeStatus } from './assistant/runtime'
import { getAssistantHint, pinAssistantHint } from './db'
import { CATEGORY_LABELS, type CopilotCategory } from '../shared/copilot'
import { streamCompletion } from './assistant/transport'
import { scanAssets } from './assets'
import { listAiWriteOperations, rollbackAiWriteOperation } from './aiSafety'
import { requestAiApproval, resolveAiApproval } from './aiApproval'
import { sendDiscordTestMessage, sendDiscordWebhookMessage } from './discordWebhook'
import { isDiscordWebhookUrl } from '../shared/discordWebhook'
import type {
  AppSettings,
  ChatMessage,
  CanonFact,
  CombatCommit,
  ContradictionResult,
  DbEntity,
  DbNpc,
  EncounterPresetEntry,
  LootItem,
  ManualSessionEventKind,
  PlayerCharacter,
  SettingsSavePayload,
  AssistantHintKind,
  AssistantHintStatus
} from '../shared/types'
import { buildContradictionUserPrompt, parseContradictionResponse } from '../shared/canonWorkflow'
import {
  drApplyFogRectangle,
  drGetActiveMap,
  drGetMap,
  drGetStatus,
  drListMaps,
  drMoveToken,
  drPing,
  drPingToken,
  drSendLiveFog,
  drSetActiveMap,
  drSetUniformFog,
  drUpdateToken,
  drUploadAndShareImage
} from './drLive'
import type {
  DrFogMode,
  DrFogRectInput,
  DrIpcResult,
  DrMoveUnits,
  DrShareImageRequest,
  DrTokenPatch
} from '../shared/dr'

async function drIpc<T>(work: () => Promise<T>): Promise<DrIpcResult<T>> {
  try {
    return { ok: true, data: await work() }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

const watchers = new Map<string, FSWatcher>()

// never persist structural headings as NPCs — same invariant as the renderer
// parser: name = 1–3 words each starting uppercase + keyword blacklist
const NPC_NAME_OK = /^[A-ZÁ-ŽĚŠČŘŽÝÍÓŮÚĎŤŇ][^\s—–()\d]*(\s+[A-ZÁ-ŽĚŠČŘŽÝÍÓŮÚĎŤŇ][^\s—–()\d]*){0,2}$/
const NON_NPC_NAME =
  /read-?aloud|statblock|loot|secret|optional|20\d\d|škrtni|soundtrack|checklist|encounter|homebrew|útok|akce|bonus|map|hook|poznám|boss|fáze|dialog|grapple|shove|dodge|cover|reakce|opportunity|domácí|krysy|bělosedlo/i

function isNpcName(name: string): boolean {
  return NPC_NAME_OK.test(name.trim()) && !NON_NPC_NAME.test(name)
}

export function registerIpc(getWindow: () => BrowserWindow | null, ensureWindow?: () => BrowserWindow): void {
  ipcMain.handle('campaigns:list', () => listCampaigns())

  const requireMainWindow = (senderId: number): void => {
    const mainWindow = getWindow()
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.id !== senderId) {
      throw new Error('Tuto akci může spustit pouze hlavní okno DMApp.')
    }
  }

  ipcMain.handle('player-display:open', (event) => {
    requireMainWindow(event.sender.id)
    openPlayerDisplayWindow()
    return true
  })
  ipcMain.handle('player-display:publish', (event, input: unknown) => {
    requireMainWindow(event.sender.id)
    const parsed = parsePlayerDisplayRequest(input)
    if (!parsed.ok) throw new Error(parsed.error)
    const campaign = listCampaigns().find((candidate) => candidate.id === parsed.request.campaignId)
    if (!campaign) throw new Error('Vybraná kampaň už není dostupná.')

    let imagePath: string | null = null
    if (parsed.request.imageRel) {
      const image = scanGallery(parsed.request.campaignId).images.find(
        (candidate) => candidate.rel === parsed.request.imageRel
      )
      if (!image || !/\.(?:png|jpe?g|gif|webp)$/i.test(image.rel)) {
        throw new Error('Vybraný soubor není podporovaný obrázek kampaně.')
      }
      imagePath = resolveInWorkspace(image.rel)
      if (!imagePath) throw new Error('Obrázek už není dostupný v pracovním prostoru.')
    }

    const characters = parsed.request.showParty
      ? projectPartyForPlayers(listPcs(parsed.request.campaignId))
      : []
    publishPlayerDisplaySnapshot({
      visible: true,
      title: parsed.request.title,
      imagePath,
      characters
    })
    openPlayerDisplayWindow()
    return true
  })

  ipcMain.handle('campaign:exportBundle', async (event, campaignId: string) => {
    requireMainWindow(event.sender.id)
    const campaign = listCampaigns().find((candidate) => candidate.id === campaignId)
    if (!campaign) throw new Error('Vybraná kampaň už není dostupná.')
    const mainWindow = getWindow()
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error('Hlavní okno DMApp není dostupné.')
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Exportovat zálohu kampaně',
      defaultPath: `dmapp-kampan-${campaignId.replace(/[^a-z0-9._-]/gi, '-')}.json`,
      filters: [{ name: 'Záloha DMApp', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePath) return { ok: false, cancelled: true }

    const files = scanCampaignArchiveFiles(campaignId)
    if (files.length > 5000) throw new Error('Záloha kampaně obsahuje více než 5 000 souborů.')
    let totalSize = 0
    const archivedFiles = files.map((file) => {
      totalSize += file.size
      if (totalSize > 100 * 1024 * 1024) {
        throw new Error('Záloha kampaně přesahuje limit 100 MB.')
      }
      const path = campaignId === '.' ? file.rel : file.rel.slice(campaignId.length + 1)
      return { path, contentBase64: readFileSync(file.abs).toString('base64') }
    })
    const backup = {
      format: CAMPAIGN_BACKUP_FORMAT,
      version: CAMPAIGN_BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      campaign: { id: campaign.id, name: campaign.name },
      files: archivedFiles,
      data: exportCampaignDatabase(campaignId)
    }
    const validated = parseCampaignBackup(backup)
    if (!validated.ok) throw new Error(validated.error ?? 'Zálohu kampaně nelze bezpečně vytvořit.')
    const serialized = JSON.stringify(backup)
    if (Buffer.byteLength(serialized, 'utf-8') > 200 * 1024 * 1024) {
      throw new Error('Záloha kampaně přesahuje limit 200 MB.')
    }
    writeFileSync(result.filePath, serialized, { encoding: 'utf-8' })
    return { ok: true, filePath: result.filePath, fileCount: files.length }
  })

  ipcMain.handle('campaign:importBundle', async (event) => {
    requireMainWindow(event.sender.id)
    const mainWindow = getWindow()
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error('Hlavní okno DMApp není dostupné.')
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Importovat zálohu kampaně',
      properties: ['openFile'],
      filters: [{ name: 'Záloha DMApp', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePaths[0]) return { ok: false, cancelled: true }
    const inputPath = result.filePaths[0]
    if (statSync(inputPath).size > 200 * 1024 * 1024) {
      throw new Error('Soubor zálohy přesahuje bezpečný limit 200 MB.')
    }
    const raw: unknown = JSON.parse(readFileSync(inputPath, 'utf-8'))
    const parsed = parseCampaignBackup(raw)
    if (!parsed.ok || !parsed.backup) throw new Error(parsed.error ?? 'Neplatná záloha kampaně.')
    const backup = parsed.backup
    const root = resolve(getSettings().workspaceRoot)
    if (!existsSync(root)) throw new Error('Kořen pracovního prostoru není dostupný.')

    const slug =
      backup.campaign.name
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 32) || 'kampan'
    const campaignId = `import-${slug}-${randomUUID().slice(0, 8)}`
    const campaignDir = resolve(root, campaignId)
    const rootRelative = relative(root, campaignDir)
    if (!rootRelative || rootRelative.startsWith('..') || existsSync(campaignDir)) {
      throw new Error('Nelze bezpečně vytvořit složku importované kampaně.')
    }

    mkdirSync(campaignDir)
    try {
      for (const file of backup.files) {
        const target = resolve(campaignDir, ...file.path.split('/'))
        const fileRelative = relative(campaignDir, target)
        if (!fileRelative || fileRelative.startsWith('..') || isAbsolute(fileRelative)) {
          throw new Error('Záloha obsahuje cestu mimo složku kampaně.')
        }
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, Buffer.from(file.contentBase64, 'base64'), { flag: 'wx' })
      }
      importCampaignDatabase(campaignId, backup.campaign.id, backup.data)
    } catch (error) {
      rmSync(campaignDir, { recursive: true, force: true })
      throw error
    }
    return { ok: true, campaignId, name: backup.campaign.name, fileCount: backup.files.length }
  })
  ipcMain.handle('player-display:curtain', (event) => {
    requireMainWindow(event.sender.id)
    curtainPlayerDisplay()
    return true
  })
  ipcMain.handle('player-display:fullscreen', (event) => {
    requireMainWindow(event.sender.id)
    return togglePlayerDisplayFullscreen()
  })
  ipcMain.handle('player-display:getSnapshot', (event) => {
    const playerWindow = getPlayerDisplayWindow()
    if (!playerWindow || playerWindow.isDestroyed() || playerWindow.webContents.id !== event.sender.id) {
      throw new Error('Snapshot hráčské obrazovky je dostupný pouze v jejím vlastním okně.')
    }
    return getPlayerDisplaySnapshot()
  })

  ipcMain.handle('settings:get', () => maskSettingsForRenderer(getSettings()))

  ipcMain.handle('settings:save', (_e, next: SettingsSavePayload) => {
    const cur = getSettings()
    const incomingWebhook = next.discord?.webhookUrl?.trim() ?? ''
    if (incomingWebhook && !isDiscordWebhookUrl(incomingWebhook)) {
      throw new Error('Discord webhook URL musí začínat https://discord.com/api/webhooks/ nebo https://canary.discord.com/api/webhooks/.')
    }
    const validIncomingWebhook = incomingWebhook
    const merged: AppSettings = {
      workspaceRoot: next.workspaceRoot ?? cur.workspaceRoot,
      llm: {
        baseUrl: next.llm?.baseUrl ?? cur.llm.baseUrl,
        model: next.llm?.model ?? cur.llm.model,
        // empty string in payload = keep existing key
        apiKey: next.apiKey ? next.apiKey : cur.llm.apiKey
      },
      aiSafety: {
        autoApprove: next.aiSafety?.autoApprove ?? cur.aiSafety.autoApprove,
        dryRun: next.aiSafety?.dryRun ?? cur.aiSafety.dryRun,
        snapshotKeep: Math.max(
          1,
          Math.min(Math.floor(next.aiSafety?.snapshotKeep ?? cur.aiSafety.snapshotKeep), 100)
        )
      },
      generation: {
        geminiBridgePath: next.generation?.geminiBridgePath ?? cur.generation.geminiBridgePath,
        timeoutSec: next.generation?.timeoutSec ?? cur.generation.timeoutSec
      },
      dungeonRevealer: {
        baseUrl: next.dungeonRevealer?.baseUrl ?? cur.dungeonRevealer.baseUrl,
        passwordFile: next.dungeonRevealer?.passwordFile ?? cur.dungeonRevealer.passwordFile
      },
      discord: {
        // blank input means "keep stored webhook"; clearing is explicit because
        // the renderer normally receives only the masked/empty copy
        webhookUrl: next.clearDiscordWebhook ? '' : validIncomingWebhook || cur.discord.webhookUrl
      },
      assistant: {
        listeningProfile: next.assistant?.listeningProfile === 'table' ? 'table' : 'online',
        copilotMode: next.assistant?.copilotMode === 'cloud' ? 'cloud' : 'local',
        serverPath: next.assistant?.serverPath ?? cur.assistant.serverPath,
        modelPath: next.assistant?.modelPath ?? cur.assistant.modelPath,
        contextTokens: Math.max(2048, Math.min(8192, Number(next.assistant?.contextTokens) || 4096)),
        cpuMode: next.assistant?.cpuMode === true,
        pythonPath: next.assistant?.pythonPath ?? cur.assistant.pythonPath,
        modelDir: next.assistant?.modelDir ?? cur.assistant.modelDir,
        vadModel: next.assistant?.vadModel ?? cur.assistant.vadModel,
        micDevice: next.assistant?.micDevice ?? cur.assistant.micDevice,
        sysDevice: next.assistant?.sysDevice ?? cur.assistant.sysDevice,
        autoStartWithSession:
          next.assistant?.autoStartWithSession ?? cur.assistant.autoStartWithSession,
        continuousEnabled: next.assistant?.continuousEnabled ?? cur.assistant.continuousEnabled,
        tickIntervalSec: next.assistant?.tickIntervalSec ?? cur.assistant.tickIntervalSec,
        tickBudgetTokens: next.assistant?.tickBudgetTokens ?? cur.assistant.tickBudgetTokens,
        tickModel: next.assistant?.tickModel ?? cur.assistant.tickModel,
        memoryTickInterval: next.assistant?.memoryTickInterval ?? cur.assistant.memoryTickInterval,
        experimentActions: next.assistant?.experimentActions ?? cur.assistant.experimentActions,
        tickBaseUrl: next.assistant?.tickBaseUrl ?? cur.assistant.tickBaseUrl,
        tickApiKey: next.assistant?.tickApiKey || cur.assistant.tickApiKey
      }
    }
    saveSettings(merged)
    reconcileContinuousLoop()
    return true
  })

  // Discord webhook — explicit user-triggered sends only; the URL never leaves main.
  ipcMain.handle('discord:test', (_e, webhookUrl?: string) => sendDiscordTestMessage(webhookUrl))
  ipcMain.handle('discord:send', (_e, content: string) => sendDiscordWebhookMessage(content))

  ipcMain.handle('fs:read', (_e, relPath: string) => {
    const abs = resolveInWorkspace(relPath)
    if (!abs) return { ok: false, error: 'Path outside workspace or missing' }
    try {
      return { ok: true, content: readFileSync(abs, 'utf-8') }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })

  ipcMain.handle('fs:write', (_e, relPath: string, content: string) => {
    const abs = resolveInWorkspace(relPath)
    if (!abs) return { ok: false, error: 'Path outside workspace or missing' }
    try {
      writeFileSync(abs, content, 'utf-8')
      return { ok: true }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })

  ipcMain.handle('fs:watch', (_e, relPath: string) => {
    const abs = resolveInWorkspace(relPath)
    if (!abs) return false
    const prev = watchers.get(relPath)
    if (prev) prev.close()
    let timer: NodeJS.Timeout | null = null
    const w = watch(abs, () => {
      // debounce — editors fire multiple events per save
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        getWindow()?.webContents.send('file:changed', relPath)
      }, 250)
    })
    watchers.set(relPath, w)
    return true
  })

  ipcMain.handle('fs:unwatch', (_e, relPath: string) => {
    watchers.get(relPath)?.close()
    watchers.delete(relPath)
    return true
  })

  ipcMain.handle('fs:append', (_e, relPath: string, content: string) => {
    const abs = resolveInWorkspace(relPath)
    if (!abs) return { ok: false, error: 'Path outside workspace or missing' }
    try {
      writeFileSync(abs, readFileSync(abs, 'utf-8') + content, 'utf-8')
      return { ok: true }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })

  ipcMain.handle('fs:exists', (_e, relPath: string) => {
    const abs = resolveInWorkspace(relPath)
    return abs !== null && existsSync(abs)
  })

  // remove a `## Heading` section incl. the `---` divider we prepend on insert
  ipcMain.handle('fs:removeSection', (_e, relPath: string, heading: string) => {
    const abs = resolveInWorkspace(relPath)
    if (!abs) return { ok: false, error: 'Path outside workspace or missing' }
    try {
      const next = removeSectionFromText(readFileSync(abs, 'utf-8'), heading)
      if (next === null) return { ok: false, error: `Sekce "${heading}" nenalezena` }
      writeFileSync(abs, next, 'utf-8')
      return { ok: true }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })

  ipcMain.handle('shell:openPath', (_e, relPath: string) => {
    const abs = resolveInWorkspace(relPath)
    if (abs) shell.openPath(abs)
    return abs !== null
  })

  ipcMain.handle(
    'llm:chat',
    (e, messages: ChatMessage[], ctx?: AgentCtx, model?: string, requestId?: string) =>
      ctx
        ? llmAgentChat(messages, ctx, model, (request) => requestAiApproval(request, getWindow), requestId ? (token) => e.sender.send('llm:token', requestId, token) : undefined)
        : llmChat(messages, model)
  )

  ipcMain.handle('ai:respondApproval', (_e, id: string, approved: boolean) =>
    resolveAiApproval(id, approved)
  )
  ipcMain.handle('ai:history', (_e, limit?: number) => listAiWriteOperations(limit))
  ipcMain.handle('ai:rollback', (_e, opId?: number) => rollbackAiWriteOperation(opId))

  // --- db ---
  ipcMain.handle('npc:list', (_e, campaign: string) => listNpcs(campaign))
  ipcMain.handle('npc:delete', (_e, id: number) => {
    deleteNpc(id)
    return true
  })
  ipcMain.handle('npc:upsert', (_e, n: Omit<DbNpc, 'id'>) => {
    if (!isNpcName(n.name)) return false
    upsertNpc(n)
    return true
  })
  ipcMain.handle(
    'npc:update',
    (_e, id: number, fields: { status?: string; notes?: string; role?: string }) => {
      updateNpc(id, fields)
      return true
    }
  )
  ipcMain.handle('npc:relations', (_e, campaign: string) => listRelations(campaign))
  ipcMain.handle(
    'npc:addRelation',
    (_e, npcA: number, npcB: number, relation: string, note: string) => {
      if (npcA === npcB || !relation.trim()) return false
      return addRelation(npcA, npcB, relation.trim(), note)
    }
  )
  ipcMain.handle('npc:deleteRelation', (_e, id: number) => {
    deleteRelation(id)
    return true
  })
  ipcMain.handle('lore:search', (_e, campaign: string, query: string) =>
    searchLoreFts(campaign, query)
  )
  ipcMain.handle('lore:refresh', (_e, campaign: string) => refreshLoreIndex(campaign))
  ipcMain.handle('rules:search', (_e, campaign: string, query: string, limit?: number) =>
    searchRulesReference(campaign, query, limit)
  )
  ipcMain.handle('rules:status', (_e, campaign: string) => refreshRulesIndex(campaign))

  // --- entities (npc/place/faction/artifact) + aliasy + backlinky ---
  ipcMain.handle('entity:list', (_e, campaign: string) => listEntities(campaign))
  ipcMain.handle('entity:upsert', (_e, e: Omit<DbEntity, 'id'>) => {
    const customType = typeof e.custom_type === 'string' ? e.custom_type.trim() : ''
    if (!e.name.trim() || (e.type === 'custom' && !customType)) return false
    upsertEntity({
      ...e,
      name: e.name.trim(),
      custom_type: e.type === 'custom' ? customType : ''
    })
    // npc-type entities mirror into the npc table, so NpcPanel/relace je vidí
    if (e.type === 'npc' && isNpcName(e.name.trim())) {
      upsertNpc({
        campaign: e.campaign,
        name: e.name.trim(),
        role: e.role,
        status: e.status || 'alive',
        canon: 0,
        notes: e.notes
      })
    }
    return true
  })
  ipcMain.handle(
    'entity:update',
    (_e, id: number, fields: { name?: string; role?: string; status?: string; notes?: string }) => {
      updateEntity(id, fields)
      return true
    }
  )
  ipcMain.handle('entity:delete', (_e, id: number) => {
    // npc-type mirror: drop the npc row too, or it would re-mirror on next doc parse
    const row = getEntityById(id)
    deleteEntity(id)
    if (row?.type === 'npc') {
      const npc = listNpcs(row.campaign).find((n) => n.name === row.name)
      if (npc) deleteNpc(npc.id)
    }
    return true
  })
  ipcMain.handle('entity:aliases', (_e, entityId: number) => listAliases(entityId))
  ipcMain.handle('entity:addAlias', (_e, entityId: number, alias: string) =>
    addAlias(entityId, alias)
  )
  ipcMain.handle('entity:removeAlias', (_e, id: number) => {
    removeAlias(id)
    return true
  })
  /** all mentions of an entity = canonical name + all aliases, merged */
  ipcMain.handle('entity:mentions', (_e, campaign: string, entityId: number) => {
    const all = listEntities(campaign)
    const entity = all.find((x) => x.id === entityId)
    if (!entity) return []
    return entityMentions(campaign, [entity.name, ...entity.aliases])
  })
  /** mentions of an NPC by name — NPC panel backlinky (name + aliasy z mirror entity) */
  ipcMain.handle('npc:mentions', (_e, campaign: string, name: string) => {
    const mirror = entityForNpc(campaign, name)
    const aliases = mirror ? listAliases(mirror.id).map((a) => a.alias) : []
    return entityMentions(campaign, [name, ...aliases])
  })
  /** entity id of the NPC mirror row — pro editaci aliasů v NPC detailu */
  ipcMain.handle('npc:entityId', (_e, campaign: string, name: string) => {
    const mirror = entityForNpc(campaign, name)
    if (mirror) return mirror.id
    // NPC exists in npc table but mirror missing (edge) — create it
    const npc = listNpcs(campaign).find((n) => n.name === name)
    if (!npc) return null
    upsertEntity({
      campaign,
      type: 'npc',
      name: npc.name,
      role: npc.role,
      status: npc.status,
      notes: npc.notes
    })
    return entityForNpc(campaign, name)?.id ?? null
  })
  ipcMain.handle('canon:list', (_e, campaign: string) => listCanon(campaign))
  ipcMain.handle('canon:add', (_e, f: Omit<CanonFact, 'id' | 'created_at'>) => addCanon(f))
  ipcMain.handle('canon:setStatus', (_e, id: number, status: 'confirmed' | 'proposed') => {
    setCanonStatus(id, status)
    return true
  })
  ipcMain.handle('canon:updateText', (_e, id: number, text: string) => {
    if (!text.trim()) return false
    updateCanonText(id, text.trim())
    return true
  })
  ipcMain.handle('canon:delete', (_e, id: number) => {
    deleteCanon(id)
    return true
  })
  ipcMain.handle('canon:merge', (_e, keepId: number, dropId: number, mergedText: string) => {
    if (!mergedText.trim()) return false
    mergeCanonFacts(keepId, dropId, mergedText.trim())
    return true
  })
  ipcMain.handle('canon:events', (_e, factId: number) => listCanonEvents(factId))
  // LLM contradiction check of a candidate fact against confirmed canon.
  // Degrades gracefully (unavailable) without an API key or confirmed facts.
  ipcMain.handle(
    'canon:checkContradiction',
    async (_e, campaign: string, factText: string): Promise<ContradictionResult> => {
      const confirmed = listCanon(campaign).filter((f) => f.status === 'confirmed')
      if (confirmed.length === 0) return { ok: true, conflicts: [] }
      const res = await llmChat([
        {
          role: 'system',
          content:
            'Jsi přesný český kontrolor konzistence faktů fantasy kampaně. ' +
            'Odpovídáš striktně v požadovaném formátu, bez omáčky.'
        },
        {
          role: 'user',
          content: buildContradictionUserPrompt(
            factText,
            confirmed.map((f) => f.fact)
          )
        }
      ])
      if (!res.ok) return { ok: false, unavailable: true, error: res.error, conflicts: [] }
      const hits = parseContradictionResponse(res.content, confirmed.length)
      return {
        ok: true,
        conflicts: hits.map((h) => ({ fact: confirmed[h.index], reason: h.reason }))
      }
    }
  )
  ipcMain.handle('hooks:list', (_e, campaign: string) => listHooks(campaign))
  ipcMain.handle('hooks:add', (_e, campaign: string, pc: string, text: string) =>
    addHook(campaign, pc, text)
  )
  ipcMain.handle('hooks:setStatus', (_e, id: number, status: 'open' | 'done') => {
    setHookStatus(id, status)
    return true
  })
  ipcMain.handle('loot:list', (_e, campaign: string) => listLoot(campaign))
  ipcMain.handle('loot:add', (_e, l: Omit<LootItem, 'id' | 'created_at'>) => addLoot(l))
  ipcMain.handle('loot:setStatus', (_e, id: number, status: LootItem['status']) => {
    setLootStatus(id, status)
    return true
  })
  ipcMain.handle('loot:delete', (_e, id: number) => {
    deleteLoot(id)
    return true
  })
  ipcMain.handle('monster:fetch', async (_e, input: string) => {
    const slug = slugFromInput(input)
    if (!slug) return { ok: false, error: 'Neznámý slug/URL' }
    const cached = getMonster(slug)
    if (cached) return { ok: true, monster: JSON.parse(cached), cached: true }
    const m = await fetchMonster(slug)
    if ('error' in m) return { ok: false, error: m.error }
    saveMonster(m.slug, m.name, JSON.stringify(m))
    return { ok: true, monster: m, cached: false }
  })
  ipcMain.handle('monster:refresh', async (_e, slug: string) => {
    const m = await fetchMonster(slug)
    if ('error' in m) return { ok: false, error: m.error }
    saveMonster(m.slug, m.name, JSON.stringify(m))
    return { ok: true, monster: m }
  })
  ipcMain.handle('monster:list', () => listMonsters())
  ipcMain.handle('assets:list', (_e, campaign: string) => scanAssets(campaign))
  ipcMain.handle('gallery:list', (_e, campaign: string) => scanGallery(campaign))
  ipcMain.handle('monster:toMarkdown', (_e, m: Parameters<typeof monsterToMarkdown>[0]) =>
    monsterToMarkdown(m)
  )
  ipcMain.handle('party:save', (_e, campaign: string, members: { name: string; level: number }[]) => {
    saveParty(campaign, members)
    return true
  })
  ipcMain.handle('encounter:listPresets', (_e, campaign: string, fileRel?: string, sectionAnchor?: string) =>
    listEncounterPresets(campaign, fileRel, sectionAnchor)
  )
  ipcMain.handle(
    'encounter:savePreset',
    (
      _e,
      preset: {
        campaign: string
        fileRel: string
        sectionAnchor: string
        name: string
        entries: EncounterPresetEntry[]
      }
    ) => {
      try {
        return { ok: true, id: saveEncounterPreset(preset) }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )
  ipcMain.handle('encounter:deletePreset', (_e, id: number) => {
    deleteEncounterPreset(id)
    return true
  })
  ipcMain.handle('combat:loadActive', (_e, campaign: string, fileRel: string) =>
    getActiveCombat(campaign, fileRel)
  )
  ipcMain.handle('combat:events', (_e, combatId: string, limit?: number) => getCombatEvents(combatId, limit))
  ipcMain.handle('combat:commit', (_e, commit: CombatCommit) => commitCombat(commit))
  ipcMain.handle('combat:delete', (_e, combatId: string) => {
    deleteCombat(combatId)
    return true
  })
  ipcMain.handle(
    'rolls:log',
    (_e, entry: { expression: string; total: number; detail: string; label: string }) => {
      recordRoll(entry)
      return true
    }
  )

  // --- party / PCs ---
  ipcMain.handle('party:list', (_e, campaign: string) => listPcs(campaign))
  ipcMain.handle('party:exportBundle', (_e, campaign: string) => {
    if (!listCampaigns().some((candidate) => candidate.id === campaign)) {
      throw new Error('Vybraná kampaň už není dostupná.')
    }
    const characters = listPcs(campaign)
    const itemsByCharacter = new Map(
      characters.map((character) => [character.id, listPcItems(character.id)])
    )
    return createPartyBackup(characters, itemsByCharacter)
  })
  ipcMain.handle('party:importBundle', (_e, campaign: string, input: unknown) => {
    if (!listCampaigns().some((candidate) => candidate.id === campaign)) {
      return { ok: false, error: 'Vybraná kampaň už není dostupná.' }
    }
    const parsed = parsePartyBackup(input)
    if (!parsed.ok || !parsed.backup) return { ok: false, error: parsed.error }
    try {
      return { ok: true, count: importPartyBackup(campaign, parsed.backup) }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error
          ? `Import byl vrácen bez změn: ${err.message}`
          : 'Import byl vrácen bez změn.'
      }
    }
  })
  ipcMain.handle('party:add', (_e, p: Omit<PlayerCharacter, 'id'>) => {
    try {
      return { ok: true, id: addPc(p) }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle(
    'party:update',
    (_e, id: number, fields: Partial<Omit<PlayerCharacter, 'id' | 'campaign'>>) => {
      updatePc(id, fields)
      return true
    }
  )
  ipcMain.handle('party:delete', (_e, id: number) => {
    deletePc(id)
    return true
  })
  ipcMain.handle('party:damage', (_e, id: number, amount: number) => damagePc(id, amount))
  ipcMain.handle('party:heal', (_e, id: number, amount: number) => healPc(id, amount))
  ipcMain.handle('party:addCondition', (_e, id: number, condition: string) =>
    addPcCondition(id, condition)
  )
  ipcMain.handle('party:removeCondition', (_e, id: number, condition: string) =>
    removePcCondition(id, condition)
  )
  ipcMain.handle('party:listItems', (_e, pcId: number) => listPcItems(pcId))
  ipcMain.handle(
    'party:addItem',
    (_e, pcId: number, item: string, note: string, attuned: boolean) => {
      try {
        return { ok: true, id: addPcItem(pcId, item, note, attuned) }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )
  ipcMain.handle('party:deleteItem', (_e, id: number) => {
    deletePcItem(id)
    return true
  })
  ipcMain.handle('party:setAttuned', (_e, id: number, attuned: boolean) =>
    setPcItemAttuned(id, attuned)
  )
  ipcMain.handle('party:getSnapshot', (_e, campaign: string) => getPartySnapshot(campaign))

  // --- live session log ---
  ipcMain.handle(
    'session:start',
    (_e, campaign: string, fileRel: string, title: string) => {
      try {
        const id = startSession(campaign, fileRel, title)
        // autostart AI ucho with the session timer when enabled — best effort,
        // a misconfigured/missing sidecar must never block session start
        if (getSettings().assistant.autoStartWithSession && !assistantRunning()) {
          try {
            startAssistant(campaign)
          } catch {
            /* autostart is best-effort */
          }
        }
        reconcileContinuousLoop()
        return { ok: true, id }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )
  ipcMain.handle('session:active', () => getActiveSession())
  ipcMain.handle('session:end', (_e, id: number) => {
    endSession(id)
    reconcileContinuousLoop()
    return true
  })
  ipcMain.handle('session:listRecent', (_e, campaign: string, fileRel?: string, limit?: number) =>
    listRecentSessions(campaign, fileRel, limit)
  )
  ipcMain.handle('session:events', (_e, sessionId: number) => listSessionEvents(sessionId))
  ipcMain.handle(
    'session:addEvent',
    (_e, sessionId: number, kind: ManualSessionEventKind, text: string, data?: unknown) => {
      if (kind !== 'note' && kind !== 'monster_kill') {
        return { ok: false, error: 'Tento typ události vzniká automaticky v main procesu.' }
      }
      try {
        return { ok: true, id: addSessionEvent(sessionId, kind, text, data) }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  // --- persistent checklist/timer state ---
  ipcMain.handle('session:getUiState', (_e, campaign: string, fileRel: string) =>
    getSessionUiState(campaign, fileRel)
  )
  ipcMain.handle(
    'session:saveUiState',
    (
      _e,
      state: {
        campaign: string
        fileRel: string
        checklistJson: string
        elapsedMs: number
        runningSinceMs: number | null
        currentSceneAnchor?: string | null
        currentSceneStartedSec?: number | null
        sceneStartsJson?: string
      }
    ) => {
      if (!state.campaign || !state.fileRel) return false
      const previous = getSessionUiState(state.campaign, state.fileRel)?.currentSceneAnchor
      saveSessionUiState(state)
      if (previous !== getSessionUiState(state.campaign, state.fileRel)?.currentSceneAnchor) sceneContextChanged(state.campaign, state.fileRel)
      return true
    }
  )

  // --- custom dice macros ---
  ipcMain.handle('diceMacros:list', (_e, campaign: string) => listDiceMacros(campaign))
  ipcMain.handle(
    'diceMacros:add',
    (
      _e,
      macro: { campaign: string; name: string; expression: string; targetName?: string; notes?: string }
    ) => {
      if (!macro.campaign || !macro.name.trim() || !macro.expression.trim()) return false
      try {
        addDiceMacro(macro)
        return true
      } catch {
        return false
      }
    }
  )
  ipcMain.handle(
    'diceMacros:update',
    (
      _e,
      id: number,
      fields: { name?: string; expression?: string; targetName?: string; notes?: string }
    ) => {
      try {
        updateDiceMacro(id, fields)
        return true
      } catch {
        return false
      }
    }
  )
  ipcMain.handle('diceMacros:delete', (_e, id: number) => {
    deleteDiceMacro(id)
    return true
  })

  // --- local audio scan ---
  ipcMain.handle('audio:list', (_e, campaign: string) => scanAudio(campaign))

  // --- Dungeon Revealer live cockpit ---
  // All remote mutations are explicit user actions from DrPanel. This block
  // intentionally exposes no map/token/image deletion endpoint at all.
  ipcMain.handle('dr:status', () => drIpc(() => drGetStatus()))
  ipcMain.handle('dr:listMaps', () => drIpc(() => drListMaps()))
  ipcMain.handle('dr:getMap', (_e, mapId: string) => drIpc(() => drGetMap(mapId)))
  ipcMain.handle('dr:getActiveMap', () => drIpc(() => drGetActiveMap()))
  ipcMain.handle('dr:setActiveMap', (_e, mapId: string | null) => drIpc(() => drSetActiveMap(mapId)))
  ipcMain.handle('dr:updateToken', (_e, mapId: string, tokenId: string, patch: DrTokenPatch) =>
    drIpc(() => drUpdateToken(mapId, tokenId, patch))
  )
  ipcMain.handle('dr:moveToken', (_e, mapId: string, tokenId: string, dx: number, dy: number, units: DrMoveUnits) =>
    drIpc(() => drMoveToken(mapId, tokenId, dx, dy, units))
  )
  ipcMain.handle('dr:ping', (_e, mapId: string, x: number, y: number) => drIpc(() => drPing(mapId, x, y)))
  ipcMain.handle('dr:pingToken', (_e, mapId: string, tokenId: string) => drIpc(() => drPingToken(mapId, tokenId)))
  ipcMain.handle('dr:fogUniform', (_e, mapId: string, mode: DrFogMode) => drIpc(() => drSetUniformFog(mapId, mode)))
  ipcMain.handle('dr:fogSend', (_e, mapId: string) => drIpc(() => drSendLiveFog(mapId)))
  ipcMain.handle('dr:fogRect', (_e, mapId: string, rect: DrFogRectInput, mode: DrFogMode) =>
    drIpc(() => drApplyFogRectangle(mapId, rect, mode))
  )
  ipcMain.handle('dr:uploadShareImage', (_e, request: DrShareImageRequest) =>
    drIpc(() => drUploadAndShareImage(request))
  )

  // --- AI assistant (continuous STT sidecar) ---
  initAssistantEvents(getWindow)
  ipcMain.handle('assistant:start', (_e, campaignId: string) => {
    if (!campaignId) return { ok: false, error: 'chybí kampaň' }
    return startAssistant(campaignId)
  })
  ipcMain.handle('assistant:stop', () => {
    stopAssistant()
    return true
  })
  ipcMain.handle('assistant:status', () => assistantStatus())
  ipcMain.handle('assistant:clearTranscript', (_e, campaignId: string, throughId: number) => {
    clearTranscriptSegments(campaignId, throughId)
    clearCopilotTranscript(campaignId, throughId)
    return true
  })
  ipcMain.handle(
    'assistant:segments',
    (_e, campaignId: string, opts?: { sessionId?: number; limit?: number; sinceId?: number }) =>
      listTranscriptSegments(campaignId, opts)
  )

  // --- AI assistant hints (phase 2: on-demand quick actions) ---
  ipcMain.handle(
    'assistant:hint',
    async (_e, campaignId: string, fileRel: string | null, kind: AssistantHintKind, promptHint?: string) => {
      if (!campaignId) return { ok: false, error: 'chybí kampaň' }
      const res = await generateHint(campaignId, fileRel, kind, promptHint, getWindow)
      // generateHint emits assistant:hintNew + assistant:hint-created at the
      // insertion point; forwarding them here as well would double-count badges.
      return { ok: res.ok, error: res.error, busy: res.busy }
    }
  )
  ipcMain.handle('assistant:hints', (_e, campaignId: string) => listAssistantHints(campaignId))
  ipcMain.handle('assistant:hintStatus', (_e, id: number, status: AssistantHintStatus) => {
    setAssistantHintStatus(id, status)
    refreshCopilotCards()
    return true
  })

  // --- continuous loop (phase 3) ---
  initContinuousLoop(getWindow)
  reconcileContinuousLoop() // a session may already be active when the app starts
  ipcMain.handle('assistant:corrections', (_e, campaignId: string) => listTranscriptCorrections(campaignId))
  ipcMain.handle(
    'assistant:correctionAdd',
    (_e, campaignId: string, mishearing: string, canonical: string) => {
      const mf = foldText(mishearing)
      if (!mf || !canonical.trim()) return false
      upsertTranscriptCorrection(campaignId, mf, canonical.trim(), 'manual')
      return true
    }
  )
  ipcMain.handle('assistant:correctionDelete', (_e, id: number) => {
    deleteTranscriptCorrection(id)
    return true
  })
  ipcMain.handle('assistant:health', () => assistantHealthCheck())
  ipcMain.handle('llm:testEndpoint', async (_e, baseUrl: string, apiKey: string, model: string) => {
    const useModel = model.trim() || getSettings().llm.model
    return llmChat([{ role: 'user', content: 'Odpověz jedním slovem: ok' }], useModel, {
      baseUrl,
      apiKey
    })
  })
  const trusted = (event: Electron.IpcMainInvokeEvent): void => {
    if (!isAssistantWindow(event.sender.id) || event.senderFrame !== event.sender.mainFrame) throw new Error('Neplatný odesílatel kopilota.')
  }
  ipcMain.handle('copilot:open', (event, campaign: string, fileRel: string | null) => {
    trusted(event)
    if (typeof campaign !== 'string' || !listCampaigns().some(c => c.id === campaign)) throw new Error('Neplatná kampaň.')
    const active = getActiveSession()
    if (fileRel && (typeof fileRel !== 'string' || !resolveInWorkspace(fileRel))) throw new Error('Neplatný dokument.')
    if (!copilotSnapshot().campaign || copilotSnapshot().campaign !== campaign) setCopilotContext(campaign, active?.campaign === campaign ? active.file_rel : fileRel)
    openCopilotWindow()
    return true
  })
  ipcMain.handle('copilot:snapshot', event => { trusted(event); return copilotSnapshot() })
  ipcMain.handle('copilot:pause', (event, paused: boolean) => { trusted(event); pauseCopilot(paused === true); return true })
  ipcMain.handle('copilot:cancel', event => { trusted(event); cancelCopilotRequest(); return true })
  ipcMain.handle('copilot:context', (event, fileRel: string | null, anchor: string | null) => {
    trusted(event)
    const campaign = copilotSnapshot().campaign
    if (!campaign || typeof fileRel !== 'string' || !listCampaigns().find(c => c.id === campaign)?.files.some(f => f.rel === fileRel && f.kind === 'markdown')) throw new Error('Vyber dokument aktuální kampaně.')
    if (anchor !== null && (typeof anchor !== 'string' || anchor.length > 120)) throw new Error('Neplatná scéna.')
    setCopilotContext(campaign, fileRel, anchor)
    return true
  })
  ipcMain.handle('copilot:request', (event, question: string, category?: CopilotCategory) => {
    trusted(event)
    const snapshot = copilotSnapshot()
    if (!snapshot.campaign || typeof question !== 'string' || question.length > 3000 || (category && !Object.hasOwn(CATEGORY_LABELS, category))) throw new Error('Neplatný dotaz.')
    return requestCopilot(snapshot.campaign, snapshot.fileRel, question, category)
  })
  ipcMain.handle('copilot:card', (event, id: number, action: string) => {
    trusted(event)
    const hint = Number.isSafeInteger(id) ? getAssistantHint(id) : null
    if (!hint || hint.campaign !== copilotSnapshot().campaign) throw new Error('Neplatná karta.')
    if (action === 'pin' || action === 'unpin') pinAssistantHint(id, action === 'pin')
    else if (action === 'dismiss') setAssistantHintStatus(id, 'dismissed')
    else throw new Error('Neplatná akce.')
    refreshCopilotCards()
    return true
  })
  ipcMain.handle('copilot:source', async (event, file: string) => {
    trusted(event)
    const builtin = typeof file === 'string' ? resolveBuiltinRulesReference(file) : null
    if (builtin) {
      await shell.openPath(builtin)
      return true
    }
    if (typeof file !== 'string' || !resolveInWorkspace(file)) throw new Error('Neplatný zdroj.')
    const main = getWindow() ?? ensureWindow?.()
    if (!main) throw new Error('Hlavní okno není dostupné.')
    if (main.webContents.isLoadingMainFrame()) await new Promise<void>(resolve => main.webContents.once('did-finish-load', () => resolve()))
    main.show(); main.focus(); main.webContents.send('app:open-file', file)
    return true
  })
  ipcMain.handle('copilot:fullscreen', (event, enabled: boolean) => {
    trusted(event)
    const window = BrowserWindow.fromWebContents(event.sender)
    window?.setFullScreen(enabled === true)
    return true
  })
  ipcMain.handle('copilot:refreshIndex', async event => { trusted(event); await prepareCopilotIndex(); return true })
  ipcMain.handle('copilot:runtimeStatus', event => { trusted(event); return runtimeStatus() })
  ipcMain.handle('copilot:runtimeStart', event => { trusted(event); return startLocalRuntime() })
  ipcMain.handle('copilot:runtimeStop', event => { trusted(event); cancelCopilotRequest(); stopLocalRuntime(); return true })
  ipcMain.handle('copilot:test', async event => {
    trusted(event)
    const endpoint = copilotEndpoint()
    const started = performance.now()
    const result = await streamCompletion([{ role: 'user', content: 'Odpověz česky třemi slovy: jsi připraven pomáhat Dungeon Masterovi?' }], { ...endpoint, maxTokens: 40, onToken: () => {} })
    return { ...result, totalMs: performance.now() - started }
  })
  ipcMain.handle('assistant:continuous', () => continuousState())
  ipcMain.handle('assistant:memory', (_e, sessionId?: number) => {
    const id = sessionId ?? getActiveSession()?.id
    return id ? (getSessionMemory(id)?.summary ?? '') : ''
  })
}
