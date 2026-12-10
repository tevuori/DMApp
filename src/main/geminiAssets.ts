import { execFile } from 'child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join, normalize } from 'path'
import { promisify } from 'util'
import { getSettings } from './settings'
import type { AssetKind } from '../shared/types'

const execFileP = promisify(execFile)

export type GeneratableAssetKind = 'map' | 'scene' | 'illustration' | 'portrait' | 'token'

export interface GeneratedAssetResult {
  ok: boolean
  file?: string
  kind?: AssetKind
  category?: GeneratableAssetKind
  error?: string
  log?: string
}

function slugifyAsset(input: string): string {
  const ascii = input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return ascii || `asset-${Date.now()}`
}

function targetDir(kind: GeneratableAssetKind): string {
  switch (kind) {
    case 'map': return 'maps'
    case 'scene': return 'assets/scenes'
    case 'portrait': return 'portraits'
    case 'token': return 'assets/tokens'
    case 'illustration': return 'illustrations'
  }
}

function scanKind(kind: GeneratableAssetKind): AssetKind {
  switch (kind) {
    case 'map': return 'maps'
    case 'scene': return 'scenes'
    case 'portrait': return 'portraits'
    case 'token': return 'tokens'
    case 'illustration': return 'illustrations'
  }
}

function withKindGuidance(kind: GeneratableAssetKind, prompt: string): string {
  if (kind === 'map') {
    return `${prompt}\n\nStrict top-down orthographic 2D tabletop RPG battle map, flat plan view only, no perspective, no side elevation, gridless, no text, no labels, no characters, no monsters.`
  }
  if (kind === 'token') {
    return `${prompt}\n\nCircular tabletop RPG token portrait source art, centered composition, high detail fantasy illustration, no text, no watermark, no border.`
  }
  return `${prompt}\n\nHigh quality fantasy RPG illustration, no text, no watermark.`
}

function updateInventory(campaignRoot: string, record: Record<string, unknown>): void {
  const invPath = join(campaignRoot, 'inventar-obrazku.json')
  let inv: Record<string, unknown> = {}
  if (existsSync(invPath)) {
    try { inv = JSON.parse(readFileSync(invPath, 'utf-8')) } catch { inv = {} }
  }
  const generated = Array.isArray(inv.generated_assets) ? inv.generated_assets : []
  inv.generated_assets = [record, ...generated].slice(0, 200)
  inv.uploaded_to_vps = inv.uploaded_to_vps ?? false
  writeFileSync(invPath, JSON.stringify(inv, null, 2), 'utf-8')
}

/**
 * Generate an image through the configured Gemini browser bridge and place it
 * directly in the campaign's semantic asset directory. The resulting catalog
 * entry is deliberately ordinary JSON so both scanAssets and Dungeon Revealer
 * export tooling can consume it without knowing about Gemini internals.
 */
export async function generateGeminiAsset(options: {
  campaignId: string
  prompt: string
  title: string
  kind: GeneratableAssetKind
}): Promise<GeneratedAssetResult> {
  const settings = getSettings()
  const bridge = settings.generation.geminiBridgePath
  if (!existsSync(bridge)) return { ok: false, error: `Gemini bridge neexistuje: ${bridge}` }
  const campaignRoot = normalize(join(settings.workspaceRoot, options.campaignId))
  if (!campaignRoot.startsWith(normalize(settings.workspaceRoot))) return { ok: false, error: 'Kampaň mimo workspace.' }
  const dir = join(campaignRoot, targetDir(options.kind))
  mkdirSync(dir, { recursive: true })
  const filename = `${slugifyAsset(options.title)}.png`
  const abs = join(dir, filename)
  const rel = `${options.campaignId}/${targetDir(options.kind)}/${filename}`
  const prompt = withKindGuidance(options.kind, options.prompt)
  const timeoutSec = Math.max(60, settings.generation.timeoutSec || 240)
  try {
    const { stdout, stderr } = await execFileP(
      bridge,
      ['generate', prompt, '-o', abs, '--timeout', String(timeoutSec), '--settle', '8', '--max-images', '1'],
      { timeout: (timeoutSec + 45) * 1000, maxBuffer: 1024 * 1024 }
    )
    if (!existsSync(abs)) {
      return { ok: false, error: `Gemini bridge skončil bez výstupního souboru. ${stderr || stdout}`.slice(0, 1200), log: stdout }
    }
    updateInventory(campaignRoot, {
      file: `${targetDir(options.kind)}/${filename}`,
      title: options.title,
      kind: scanKind(options.kind),
      category: options.kind,
      prompt: options.prompt,
      created_at: new Date().toISOString(),
      source: 'gemini-bridge'
    })
    return { ok: true, file: rel, kind: scanKind(options.kind), category: options.kind, log: stdout.slice(-1000) }
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string }
    return { ok: false, error: (e.stderr || e.stdout || e.message || String(err)).slice(0, 1200) }
  }
}

/** Resolve a campaign-relative asset path, refusing workspace escapes. */
export function resolveCampaignAsset(campaignId: string, relPath: string): string | null {
  const root = normalize(getSettings().workspaceRoot)
  const abs = normalize(join(root, relPath.startsWith(`${campaignId}/`) ? relPath : join(campaignId, relPath)))
  return abs.startsWith(join(root, campaignId)) && existsSync(abs) ? abs : null
}
