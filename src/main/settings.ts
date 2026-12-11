import { app } from 'electron'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import type { AppSettings } from '../shared/types'

export const DEFAULT_SETTINGS: AppSettings = {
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
  },
  generation: {
    geminiBridgePath: '/home/tevuori/Documents/DnD/gemini-bridge/gemini_bridge.py',
    timeoutSec: 240
  },
  dungeonRevealer: {
    baseUrl: 'https://dnd.tevuori.eu',
    passwordFile: '/home/tevuori/Documents/DnD/dmpass.txt'
  },
  assistant: {
    pythonPath: `${process.env.HOME ?? ''}/.config/dmapp/assistant-venv/bin/python`,
    modelDir: `${process.env.HOME ?? ''}/.config/dmapp/models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`,
    vadModel: `${process.env.HOME ?? ''}/.config/dmapp/models/silero_vad.onnx`,
    micDevice: 'auto',
    sysDevice: 'auto',
    autoStartWithSession: true,
    continuousEnabled: false,
    tickIntervalSec: 75,
    tickBudgetTokens: 500000,
    tickModel: '',
    memoryTickInterval: 10,
    experimentActions: false,
    tickBaseUrl: '',
    tickApiKey: ''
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
      ...DEFAULT_SETTINGS,
      ...parsed,
      llm: { ...DEFAULT_SETTINGS.llm, ...(parsed.llm ?? {}) },
      aiSafety: { ...DEFAULT_SETTINGS.aiSafety, ...(parsed.aiSafety ?? {}) },
      generation: { ...DEFAULT_SETTINGS.generation, ...(parsed.generation ?? {}) },
      dungeonRevealer: { ...DEFAULT_SETTINGS.dungeonRevealer, ...(parsed.dungeonRevealer ?? {}) },
      assistant: { ...DEFAULT_SETTINGS.assistant, ...(parsed.assistant ?? {}) }
    }
  } catch {
    cache = {
      ...DEFAULT_SETTINGS,
      llm: { ...DEFAULT_SETTINGS.llm },
      aiSafety: { ...DEFAULT_SETTINGS.aiSafety },
      generation: { ...DEFAULT_SETTINGS.generation },
      dungeonRevealer: { ...DEFAULT_SETTINGS.dungeonRevealer },
      assistant: { ...DEFAULT_SETTINGS.assistant }
    }
  }
  return cache!
}

export function saveSettings(next: AppSettings): void {
  const dir = app.getPath('userData')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  cache = next
  writeFileSync(settingsPath(), JSON.stringify(next, null, 2), 'utf-8')
}
