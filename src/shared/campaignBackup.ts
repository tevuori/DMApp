export const CAMPAIGN_BACKUP_FORMAT = 'dmapp-campaign'
export const CAMPAIGN_BACKUP_VERSION = 1

export const CAMPAIGN_BACKUP_COLUMNS = {
  npc: ['id', 'campaign', 'name', 'role', 'status', 'canon', 'notes'],
  npc_relation: ['id', 'npc_a', 'npc_b', 'relation', 'note'],
  canon_fact: ['id', 'campaign', 'session', 'fact', 'status', 'source', 'created_at', 'source_ref', 'pc'],
  canon_event: ['id', 'fact_id', 'kind', 'detail', 'session', 'source', 'ts'],
  hook: ['id', 'campaign', 'pc', 'text', 'status'],
  loot_item: ['id', 'campaign', 'item', 'holder', 'session', 'note', 'status', 'created_at'],
  asset: ['id', 'campaign', 'asset_id', 'kind', 'prompt', 'path', 'status'],
  combat: ['id', 'campaign', 'file_rel', 'name', 'status', 'round', 'active_id', 'state_json', 'created_at', 'updated_at'],
  combat_event: ['id', 'client_id', 'combat_id', 'campaign', 'file_rel', 'round', 'kind', 'actor', 'target', 'text', 'data_json', 'ts'],
  encounter_preset: ['id', 'campaign', 'file_rel', 'section_anchor', 'name', 'entries_json', 'created_at', 'updated_at'],
  session_run: ['id', 'campaign', 'file_rel', 'title', 'started_at', 'ended_at'],
  session_event: ['id', 'session_id', 'campaign', 'kind', 'text', 'data', 'ts'],
  transcript_segment: ['id', 'session_id', 'campaign', 'source', 't0', 't1', 'text', 'wall', 'ts'],
  transcript_correction: ['id', 'campaign', 'mishearing_fold', 'canonical', 'count', 'source', 'created_at'],
  assistant_hint: ['id', 'session_id', 'campaign', 'kind', 'prompt_hint', 'content', 'actions', 'suggestions_json', 'status', 'created_at', 'metadata_json', 'pinned'],
  assistant_usage: ['id', 'session_id', 'campaign', 'kind', 'model', 'prompt_tokens', 'completion_tokens', 'created_at'],
  session_memory: ['session_id', 'campaign', 'summary', 'last_segment_id', 'updated_at'],
  assistant_scan_state: ['session_id', 'campaign', 'last_segment_id', 'updated_at'],
  pc: ['id', 'campaign', 'name', 'player', 'class_name', 'level', 'ac', 'max_hp', 'hp', 'dex_mod', 'data_json', 'perc_bonus', 'ins_bonus', 'inv_bonus', 'languages', 'conditions', 'notes'],
  pc_item: ['id', 'pc_id', 'item', 'attuned', 'note'],
  entity: ['id', 'campaign', 'type', 'name', 'role', 'status', 'notes', 'custom_type'],
  entity_alias: ['id', 'entity_id', 'campaign', 'alias', 'alias_fold'],
  session_ui_state: ['campaign', 'file_rel', 'checklist_json', 'elapsed_ms', 'running_since_ms', 'current_scene_anchor', 'current_scene_started_sec', 'scene_starts_json', 'updated_at'],
  dice_macro: ['id', 'campaign', 'name', 'expression', 'target_name', 'notes', 'created_at']
} as const

export type CampaignBackupTable = keyof typeof CAMPAIGN_BACKUP_COLUMNS
export type CampaignBackupValue = string | number | boolean | null
export type CampaignBackupRow = Record<string, CampaignBackupValue>

export interface CampaignBackup {
  format: typeof CAMPAIGN_BACKUP_FORMAT
  version: typeof CAMPAIGN_BACKUP_VERSION
  exportedAt: string
  campaign: { id: string; name: string }
  files: Array<{ path: string; contentBase64: string }>
  data: Record<CampaignBackupTable, CampaignBackupRow[]>
}

export interface CampaignBackupResult {
  ok: boolean
  error?: string
  backup?: CampaignBackup
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const safeArchivePath = (path: unknown): path is string =>
  typeof path === 'string' &&
  path.length > 0 &&
  path.length <= 500 &&
  !path.startsWith('/') &&
  !path.includes('\\') &&
  !/[<>:"|?*\u0000-\u001f]/.test(path) &&
  path.split('/').every(
    (part) =>
      part !== '' &&
      part !== '.' &&
      part !== '..' &&
      !part.startsWith('.') &&
      !/[. ]$/.test(part) &&
      !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part)
  )

function isBackupRow(table: CampaignBackupTable, value: unknown): value is CampaignBackupRow {
  if (!isRecord(value)) return false
  const columns = CAMPAIGN_BACKUP_COLUMNS[table] as readonly string[]
  if (Object.keys(value).length !== columns.length || !columns.every((column) => column in value)) {
    return false
  }
  return columns.every((column) => {
    const field = value[column]
    return (
      field === null ||
      typeof field === 'string' ||
      (typeof field === 'number' && Number.isFinite(field)) ||
      typeof field === 'boolean'
    )
  })
}

export function parseCampaignBackup(value: unknown): CampaignBackupResult {
  if (!isRecord(value) || value.format !== CAMPAIGN_BACKUP_FORMAT || value.version !== CAMPAIGN_BACKUP_VERSION) {
    return { ok: false, error: 'Soubor není podporovaná záloha kampaně DMApp.' }
  }
  if (
    !isRecord(value.campaign) ||
    typeof value.campaign.id !== 'string' ||
    (value.campaign.id !== '.' && !/^[a-zA-Z0-9._-]{1,120}$/.test(value.campaign.id)) ||
    value.campaign.id.length > 120 ||
    typeof value.campaign.name !== 'string' ||
    !value.campaign.name.trim() ||
    value.campaign.name.length > 160
  ) {
    return { ok: false, error: 'Záloha neobsahuje platnou identitu kampaně.' }
  }
  if (!Array.isArray(value.files) || value.files.length > 5000) {
    return { ok: false, error: 'Záloha obsahuje příliš mnoho souborů.' }
  }

  let encodedSize = 0
  const files: CampaignBackup['files'] = []
  const seenPaths = new Set<string>()
  for (const raw of value.files) {
    if (
      !isRecord(raw) ||
      !safeArchivePath(raw.path) ||
      typeof raw.contentBase64 !== 'string' ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(raw.contentBase64)
    ) {
      return { ok: false, error: 'Záloha obsahuje neplatný soubor nebo cestu.' }
    }
    const foldedPath = raw.path.normalize('NFC').toLocaleLowerCase()
    if (seenPaths.has(foldedPath)) return { ok: false, error: 'Záloha obsahuje duplicitní cesty.' }
    seenPaths.add(foldedPath)
    encodedSize += raw.contentBase64.length
    if (encodedSize > 140_000_000) {
      return { ok: false, error: 'Záloha souborů je příliš velká (limit je 100 MB).' }
    }
    files.push({ path: raw.path, contentBase64: raw.contentBase64 })
  }
  if (!files.some((file) => /\.(?:md|markdown)$/i.test(file.path))) {
    return { ok: false, error: 'Záloha neobsahuje žádný markdownový soubor kampaně.' }
  }

  const rawData = value.data
  if (!isRecord(rawData)) return { ok: false, error: 'Záloha neobsahuje databázová data kampaně.' }
  const tableNames = Object.keys(CAMPAIGN_BACKUP_COLUMNS) as CampaignBackupTable[]
  if (
    Object.keys(rawData).length !== tableNames.length ||
    !tableNames.every((table) => Array.isArray(rawData[table]))
  ) {
    return { ok: false, error: 'Databázová struktura zálohy není podporovaná.' }
  }

  const data = {} as CampaignBackup['data']
  let rowCount = 0
  for (const table of tableNames) {
    const rows = rawData[table] as unknown[]
    rowCount += rows.length
    if (rowCount > 100_000 || !rows.every((row) => isBackupRow(table, row))) {
      return { ok: false, error: `Záloha obsahuje neplatná nebo příliš rozsáhlá data (${table}).` }
    }
    data[table] = rows as CampaignBackupRow[]
  }

  return {
    ok: true,
    backup: {
      format: CAMPAIGN_BACKUP_FORMAT,
      version: CAMPAIGN_BACKUP_VERSION,
      exportedAt: typeof value.exportedAt === 'string' ? value.exportedAt.slice(0, 40) : '',
      campaign: { id: value.campaign.id, name: value.campaign.name.trim() },
      files,
      data
    }
  }
}
