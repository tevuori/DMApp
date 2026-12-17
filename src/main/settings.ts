import { app } from 'electron'
import { chmodSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import type { AppSettings } from '../shared/types'

const windowsPortable = process.platform === 'win32' && app.isPackaged
const portableRoot = windowsPortable ? join(app.getPath('exe'), '..') : ''
const assistantRoot = windowsPortable ? join(process.resourcesPath, 'assistant') : ''

export const DEFAULT_SETTINGS: AppSettings = {
  workspaceRoot: windowsPortable ? join(portableRoot, 'workspace') : '/home/tevuori/Documents/DnD',
  llm: {
    // OpenAI-compatible endpoint; swap for opencode/OpenRouter/local anytime
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-6-luna'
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
  discord: {
    webhookUrl: ''
  },
  assistant: {
    listeningProfile: 'online',
    copilotMode: 'local',
    serverPath: `${process.env.HOME ?? ''}/.local/share/dmapp/llama/llama-server`,
    modelPath: `${process.env.HOME ?? ''}/.local/share/dmapp/models/Qwen3-4B-Instruct-2507-Q4_K_M.gguf`,
    contextTokens: 4096,
    cpuMode: false,
    pythonPath: windowsPortable ? join(assistantRoot, 'python', 'python.exe') : `${process.env.HOME ?? ''}/.config/dmapp/assistant-venv/bin/python`,
    modelDir: windowsPortable ? join(assistantRoot, 'models', 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8') : `${process.env.HOME ?? ''}/.config/dmapp/models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`,
    vadModel: windowsPortable ? join(assistantRoot, 'models', 'silero_vad.onnx') : `${process.env.HOME ?? ''}/.config/dmapp/models/silero_vad.onnx`,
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

export type MaskedSettingsSnapshot = Omit<AppSettings, 'llm' | 'discord'> & {
  llm: AppSettings['llm'] & { apiKeySet: boolean }
  discord: AppSettings['discord'] & { webhookConfigured: boolean }
}

/**
 * Settings copy safe to cross into the renderer. Secrets stay in main; only
 * presence booleans are exposed so generic UI saves cannot accidentally echo
 * them into renderer logs or LLM prompts.
 */
export function maskSettingsForRenderer(settings: AppSettings): MaskedSettingsSnapshot {
  return {
    ...settings,
    assistant: { ...settings.assistant, tickApiKey: '' },
    llm: { ...settings.llm, apiKey: '', apiKeySet: settings.llm.apiKey.length > 0 },
    discord: {
      ...settings.discord,
      webhookUrl: '',
      webhookConfigured: settings.discord.webhookUrl.trim().length > 0
    }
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
      discord: { ...DEFAULT_SETTINGS.discord, ...(parsed.discord ?? {}) },
      assistant: { ...DEFAULT_SETTINGS.assistant, ...(parsed.assistant ?? {}) }
    }
  } catch {
    cache = {
      ...DEFAULT_SETTINGS,
      llm: { ...DEFAULT_SETTINGS.llm },
      aiSafety: { ...DEFAULT_SETTINGS.aiSafety },
      generation: { ...DEFAULT_SETTINGS.generation },
      dungeonRevealer: { ...DEFAULT_SETTINGS.dungeonRevealer },
      discord: { ...DEFAULT_SETTINGS.discord },
      assistant: { ...DEFAULT_SETTINGS.assistant }
    }
  }
  if (windowsPortable) {
    if (!existsSync(cache!.workspaceRoot)) cache!.workspaceRoot = DEFAULT_SETTINGS.workspaceRoot
    cache!.assistant.pythonPath = DEFAULT_SETTINGS.assistant.pythonPath
    cache!.assistant.modelDir = DEFAULT_SETTINGS.assistant.modelDir
    cache!.assistant.vadModel = DEFAULT_SETTINGS.assistant.vadModel
  }
  return cache!
}

export function saveSettings(next: AppSettings): void {
  const dir = app.getPath('userData')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  cache = next
  const path = settingsPath()
  writeFileSync(path, JSON.stringify(next, null, 2), 'utf-8')
  try {
    // settings.json contains the LLM key and Discord webhook token
    chmodSync(path, 0o600)
  } catch {
    /* filesystems without POSIX modes still get the same functional settings file */
  }
}
