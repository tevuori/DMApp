import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  AppSettings,
  AssistantStatus,
  ContinuousState,
  PlayerCharacter
} from '../../../shared/types'
import {
  formatSessionStartMessage,
  redactDiscordWebhookUrls
} from '../../../shared/discordWebhook'
import type { DrConnectionStatus, DrIpcResult } from '../../../shared/dr'
import {
  buildOnlinePreflightItems,
  summarizePreflight,
  type PreflightItem
} from '../lib/preflight'

interface Props {
  campaignId: string | null
  timerRunning: boolean
  timerHasTime: boolean
  llmReady: boolean
  pcs: PlayerCharacter[]
  sessionTitle: string
  onOpenSettings: () => void
  onStartTimer: () => void
}

type SettingsSnapshot = AppSettings & {
  discord: AppSettings['discord'] & { webhookConfigured?: boolean }
}

interface DrProbe {
  apiAvailable: boolean
  reachable?: boolean
  socketOk?: boolean
  detail?: string
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function normalizeDrProbeResult(raw: unknown): DrProbe {
  if (typeof raw === 'boolean') return { apiAvailable: true, reachable: raw }
  if (raw === null) return { apiAvailable: true, detail: 'DR status vrátil prázdnou odpověď.' }
  if (Array.isArray(raw)) {
    return { apiAvailable: true, reachable: true, detail: `DR API odpovídá (${raw.length} map).` }
  }
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>
    const explicit = ['ok', 'connected', 'reachable', 'ready', 'authenticated']
      .map((key) => rec[key])
      .find((value) => typeof value === 'boolean') as boolean | undefined
    const state = typeof rec.state === 'string' ? rec.state : typeof rec.status === 'string' ? rec.status : ''
    const stateOk = /^(ok|ready|connected|up|authenticated)$/i.test(state)
    const stateBad = /error|fail|down|unauth/i.test(state)
    const detail =
      (typeof rec.detail === 'string' && rec.detail) ||
      (typeof rec.message === 'string' && rec.message) ||
      (typeof rec.error === 'string' && rec.error) ||
      (state ? `DR stav: ${state}` : undefined)
    return {
      apiAvailable: true,
      reachable: explicit ?? (stateOk ? true : stateBad ? false : undefined),
      detail
    }
  }
  // A successful undefined return still proves the exposed status/ping method answered.
  return { apiAvailable: true, reachable: true }
}

function liveDrProbeResult(result: DrIpcResult<DrConnectionStatus>): DrProbe {
  if (!result.ok) {
    return {
      apiAvailable: true,
      reachable: false,
      socketOk: false,
      detail: redactDiscordWebhookUrls(result.error).slice(0, 220)
    }
  }
  const status = result.data
  const parts = [
    `${status.mapCount} map`,
    status.activeMapId ? 'aktivní mapa nastavena' : 'bez aktivní mapy',
    status.socketOk ? 'socket OK' : `socket chybí${status.socketError ? `: ${status.socketError}` : ''}`
  ]
  if (status.usersCount > 0) parts.push(`${status.usersCount} připojených klientů`)
  if (status.error) parts.unshift(status.error)
  return {
    apiAvailable: true,
    reachable: status.ok,
    socketOk: status.socketOk,
    detail: redactDiscordWebhookUrls(parts.join(' · ')).slice(0, 240)
  }
}

function drProbeTimeout(): Promise<DrProbe> {
  return new Promise((resolve) => {
    window.setTimeout(
      () =>
        resolve({
          apiAvailable: true,
          detail: 'DR API neodpovědělo do 2 s — session tím není blokovaná.'
        }),
      1800
    )
  })
}

/**
 * Read-only probe of the integrated live DR cockpit. The primary contract is
 * the flat window.api.drStatus() method; the namespace scan below is only a
 * tolerant fallback for older/dev preload shapes.
 */
async function probeDungeonRevealerApi(): Promise<DrProbe> {
  if (typeof window.api.drStatus === 'function') {
    try {
      return await Promise.race([
        window.api.drStatus().then(liveDrProbeResult),
        drProbeTimeout()
      ])
    } catch (err) {
      return {
        apiAvailable: true,
        reachable: false,
        socketOk: false,
        detail: redactDiscordWebhookUrls(err instanceof Error ? err.message : String(err)).slice(0, 160)
      }
    }
  }

  const ns = (window.api as unknown as { dr?: unknown }).dr
  if (!ns || typeof ns !== 'object') return { apiAvailable: false }
  const rec = ns as Record<string, unknown>
  const statusMethods = ['status', 'getStatus', 'testConnection', 'ping', 'listMaps']
  const methodName = statusMethods.find((name) => typeof rec[name] === 'function')
  if (!methodName) {
    return {
      apiAvailable: true,
      detail: 'DR API je dostupné, ale bez rozpoznané status metody.'
    }
  }
  try {
    const fn = rec[methodName] as (...args: never[]) => Promise<unknown> | unknown
    const probe = Promise.resolve(fn.call(ns)).then(normalizeDrProbeResult)
    return await Promise.race([probe, drProbeTimeout()])
  } catch (err) {
    return {
      apiAvailable: true,
      reachable: false,
      detail: redactDiscordWebhookUrls(err instanceof Error ? err.message : String(err)).slice(0, 160)
    }
  }
}

function levelIcon(level: PreflightItem['level']): string {
  switch (level) {
    case 'ok': return '✓'
    case 'bad': return '✗'
    case 'warn': return '⚠'
    default: return '○'
  }
}

/** Compact online-session preflight shown directly in the Session tab — no modal. */
export function SessionPreflight({
  campaignId,
  timerRunning,
  timerHasTime,
  llmReady,
  pcs,
  sessionTitle,
  onOpenSettings,
  onStartTimer
}: Props): React.JSX.Element {
  const [settings, setSettings] = useState<SettingsSnapshot | null>(null)
  const [assistantStatus, setAssistantStatus] = useState<AssistantStatus | null>(null)
  const [continuous, setContinuous] = useState<ContinuousState | null>(null)
  const [drProbe, setDrProbe] = useState<DrProbe>({ apiAvailable: false })
  const [loading, setLoading] = useState(false)
  const [presetBusy, setPresetBusy] = useState(false)
  const [discordBusy, setDiscordBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [open, setOpen] = useState(true)

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true)
    const [settingsResult, statusResult, continuousResult, drResult] = await Promise.all([
      window.api.getSettings().catch(() => null),
      window.api.assistantStatus().catch(() => null),
      window.api.assistantContinuous().catch(() => null),
      probeDungeonRevealerApi().catch(() => ({ apiAvailable: false }) as DrProbe)
    ])
    setSettings(settingsResult as SettingsSnapshot | null)
    setAssistantStatus(statusResult)
    setContinuous(continuousResult)
    setDrProbe(drResult)
    setLoading(false)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh, campaignId])

  useEffect(() => {
    const offStatus = window.api.onAssistantStatus(setAssistantStatus)
    const offContinuous = window.api.onAssistantContinuous(setContinuous)
    const onSettingsSaved = (): void => {
      void refresh()
    }
    window.addEventListener('dmapp:settings-saved', onSettingsSaved)
    return () => {
      offStatus()
      offContinuous()
      window.removeEventListener('dmapp:settings-saved', onSettingsSaved)
    }
  }, [refresh])

  const items = useMemo<PreflightItem[]>(() => {
    if (!settings) {
      return [
        {
          id: 'settings',
          label: 'Nastavení',
          level: 'warn',
          status: loading ? 'načítám…' : 'nedostupné',
          detail: 'Preflight nemohl načíst uložené nastavení. Zkus obnovit status.',
          action: null
        }
      ]
    }
    return buildOnlinePreflightItems({
      timerRunning,
      timerHasTime,
      llmReady,
      micDevice: settings.assistant.micDevice,
      sysDevice: settings.assistant.sysDevice,
      autoStartWithSession: settings.assistant.autoStartWithSession,
      continuousEnabled: settings.assistant.continuousEnabled,
      assistantStatus,
      continuous,
      pcCount: pcs.length,
      pcDownCount: pcs.filter((pc) => pc.hp <= 0).length,
      dr: {
        configured: !!settings.dungeonRevealer.baseUrl.trim() && !!settings.dungeonRevealer.passwordFile.trim(),
        ...drProbe
      }
    })
  }, [settings, loading, timerRunning, timerHasTime, llmReady, assistantStatus, continuous, pcs, drProbe])

  const summary = useMemo(() => summarizePreflight(items), [items])
  const webhookConfigured = !!settings?.discord.webhookConfigured

  const applyDiscordPreset = async (): Promise<void> => {
    if (presetBusy) return
    setPresetBusy(true)
    setNotice('')
    try {
      const current = (await window.api.getSettings()) as SettingsSnapshot
      await window.api.saveSettings({
        workspaceRoot: current.workspaceRoot,
        llm: { ...current.llm, apiKey: '' },
        aiSafety: current.aiSafety,
        generation: current.generation,
        dungeonRevealer: current.dungeonRevealer,
        // masked/empty webhook means the main process preserves the stored secret
        discord: { webhookUrl: '' },
        assistant: {
          ...current.assistant,
          micDevice: 'auto',
          sysDevice: 'auto',
          autoStartWithSession: true,
          continuousEnabled: true
        }
      })

      // When the session/listener is already live, make the preset effective immediately.
      // This is explicit user action, not an automatic background flip.
      const listening = assistantStatus?.state === 'ready' || assistantStatus?.state === 'starting'
      const applyNow = !!campaignId && (timerRunning || listening)
      let startError = ''
      if (applyNow && campaignId) {
        if (listening) {
          await window.api.assistantStop()
          await sleep(600)
        }
        const started = await window.api.assistantStart(campaignId)
        if (!started.ok) startError = started.error ?? 'neznámá chyba sidecaru'
      }
      setNotice(
        applyNow
          ? startError
            ? `Discord preset byl uložen, ale poslouchání nenaběhlo: ${redactDiscordWebhookUrls(startError)}`
            : 'Discord preset použit: mic/sys auto, auto-start i kontinuální režim zapnuté; poslouchání běží s novou konfigurací.'
          : 'Discord preset uložen: mic/sys auto, auto-start i kontinuální režim zapnuté. Modely a API klíče zůstaly beze změny.'
      )
      await refresh()
    } catch (err) {
      setNotice(`⚠ Preset se nepodařilo uložit: ${redactDiscordWebhookUrls(err instanceof Error ? err.message : String(err))}`)
    } finally {
      setPresetBusy(false)
    }
  }

  const sendSessionStart = async (): Promise<void> => {
    if (discordBusy || !webhookConfigured) return
    setDiscordBusy(true)
    setNotice('')
    try {
      const res = await window.api.discordSend(formatSessionStartMessage(sessionTitle))
      setNotice(res.ok ? 'Krátká zpráva o startu session byla poslána na Discord.' : `⚠ Discord: ${res.error}`)
    } catch (err) {
      setNotice(`⚠ Discord zprávu se nepodařilo odeslat: ${redactDiscordWebhookUrls(err instanceof Error ? err.message : String(err))}`)
    } finally {
      setDiscordBusy(false)
    }
  }

  const runAction = (item: PreflightItem): void => {
    if (item.action === 'settings') onOpenSettings()
    else if (item.action === 'timer') {
      onStartTimer()
      window.setTimeout(() => void refresh(), 900)
    } else if (item.action === 'preset') void applyDiscordPreset()
  }

  return (
    <section className="preflight" aria-label="Online session preflight">
      <div className="preflight-head">
        <button
          type="button"
          className="ghost preflight-toggle"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          {open ? '▾' : '▸'} Online preflight
        </button>
        <span className={`preflight-summary ${summary.bad ? 'bad' : summary.warn ? 'warn' : 'ok'}`}>
          {loading ? 'kontroluji…' : summary.label}
        </span>
        <span className="preflight-head-actions">
          <button
            type="button"
            className="small-btn"
            disabled={presetBusy}
            title="Nastaví micDevice=sysDevice=auto, auto-start session a kontinuálního asistenta. Modely ani API klíče nemění."
            onClick={() => void applyDiscordPreset()}
          >
            {presetBusy ? '…' : 'Discord online preset'}
          </button>
          <button
            type="button"
            className="ghost small-btn"
            disabled={loading}
            title="Znovu načíst stav zařízení, AI ucha a integrací"
            onClick={() => void refresh()}
          >
            ↻ Retest
          </button>
          <button
            type="button"
            className="ghost small-btn"
            disabled={!webhookConfigured || discordBusy}
            title={webhookConfigured ? 'Pošle krátkou ručně spuštěnou zprávu o startu session na uložený webhook' : 'Nejdřív nastav Discord webhook v Nastavení'}
            onClick={() => void sendSessionStart()}
          >
            {discordBusy ? '…' : '📣 Start na Discord'}
          </button>
        </span>
      </div>
      {notice && <p className="preflight-notice small">{notice}</p>}
      {open && (
        <div className="preflight-items">
          {items.map((item) => (
            <div key={item.id} className={`preflight-item ${item.level}`}>
              <span className="preflight-icon">{levelIcon(item.level)}</span>
              <div className="preflight-copy">
                <div className="preflight-line">
                  <strong>{item.label}</strong>
                  <span>{item.status}</span>
                </div>
                {item.detail && <div className="preflight-detail">{item.detail}</div>}
              </div>
              {item.action && item.actionLabel && (
                <button type="button" className="ghost small-btn preflight-action" onClick={() => runAction(item)}>
                  {item.actionLabel}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
