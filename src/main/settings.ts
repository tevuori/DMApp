import { app } from 'electron'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import type { AppSettings } from '../shared/types'

const DEFAULTS: AppSettings = {
  workspaceRoot: '/home/tevuori/Documents/DnD',
  llm: {
    // OpenAI-compatible endpoint; swap for opencode/OpenRouter/local anytime
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-5-mini'
  },
  aiSafety: {
    autoApprove: false,
    dryRun: false,
    snapshotKeep: 20
  }
}

let cache: AppSettings | null = null

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

export function getSettings(): AppSettings {
  if (cache) return cache
  try {
    const raw = readFileSync(settingsPath(), 'utf-8')
    const parsed = JSON.parse(raw)
    cache = {
      ...DEFAULTS,
      ...parsed,
      llm: { ...DEFAULTS.llm, ...(parsed.llm ?? {}) },
      aiSafety: { ...DEFAULTS.aiSafety, ...(parsed.aiSafety ?? {}) }
    }
  } catch {
    cache = { ...DEFAULTS, aiSafety: { ...DEFAULTS.aiSafety } }
  }
  return cache!
}

export function saveSettings(next: AppSettings): void {
  const dir = app.getPath('userData')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  cache = next
  writeFileSync(settingsPath(), JSON.stringify(next, null, 2), 'utf-8')
}
