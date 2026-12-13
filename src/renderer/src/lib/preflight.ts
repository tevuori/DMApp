import type { AssistantStatus, ContinuousState } from '../../../shared/types'

export type PreflightLevel = 'ok' | 'warn' | 'bad' | 'info'
export type PreflightAction = 'settings' | 'timer' | 'assistant-start' | 'preset' | null

export interface PreflightItem {
  id: string
  label: string
  level: PreflightLevel
  /** short Czech state shown in the same row as label */
  status: string
  /** concrete explanation / remediation hint */
  detail?: string
  action?: PreflightAction
  actionLabel?: string
}

export interface DrPreflightInfo {
  configured: boolean
  apiAvailable: boolean
  reachable?: boolean
  /** false means REST/auth works but the socket.io channel used by ping/share does not */
  socketOk?: boolean
  detail?: string
}

export interface OnlinePreflightInput {
  timerRunning: boolean
  /** true once the timer has accumulated time, so paused ≠ never started */
  timerHasTime: boolean
  llmReady: boolean
  micDevice: string
  sysDevice: string
  autoStartWithSession: boolean
  continuousEnabled: boolean
  assistantStatus: AssistantStatus | null
  continuous: ContinuousState | null
  pcCount: number
  pcDownCount: number
  dr: DrPreflightInfo
}

function item(
  id: string,
  label: string,
  level: PreflightLevel,
  status: string,
  detail?: string,
  action: PreflightAction = null,
  actionLabel?: string
): PreflightItem {
  return { id, label, level, status, detail, action, actionLabel }
}

function configuredDevice(value: string): boolean {
  const clean = value.trim().toLowerCase()
  return clean !== '' && clean !== 'off'
}

function sourceState(status: AssistantStatus | null, source: 'mic' | 'sys'): 'up' | 'down' | 'off' | null {
  return status?.sources?.[source] ?? null
}

/**
 * Pure online-session readiness checklist. Levels are deliberately conservative:
 * a missing player-voice channel is bad, while echo/headphones can only ever be
 * a manual warning because the app cannot electrically prove what the DM wears.
 */
export function buildOnlinePreflightItems(input: OnlinePreflightInput): PreflightItem[] {
  const items: PreflightItem[] = []
  const micConfigured = configuredDevice(input.micDevice)
  const sysConfigured = configuredDevice(input.sysDevice)
  const assistantError = input.assistantStatus?.state === 'error'
  const assistantDetail = input.assistantStatus?.error?.trim()

  items.push(
    input.timerRunning
      ? item('timer', 'Session timer', 'ok', 'běží', 'Pacing i live log se ukládají.')
      : input.timerHasTime
        ? item(
            'timer',
            'Session timer',
            'warn',
            'pozastavený',
            'Čas session je nahraný, ale aktuálně neběží — pacing scén stojí.',
            'timer',
            'Pokračovat'
          )
        : item(
            'timer',
            'Session timer',
            'warn',
            'nebeží',
            'Bez timeru nefunguje spolehlivě pacing scén ani časová osa live logu.',
            'timer',
            'Spustit'
          )
  )

  if (!input.continuousEnabled) {
    items.push(
      item(
        'continuous',
        'Kontinuální asistent',
        'warn',
        'vypnutý',
        'Pro online session se hodí automatické scanování transcriptu a paměť; Discord preset ho zapne bez změny modelů.',
        'preset',
        'Použít preset'
      )
    )
  } else if (input.continuous?.running) {
    items.push(
      item('continuous', 'Kontinuální asistent', 'ok', 'běží', `Scanů: ${input.continuous.ticks}.`)
    )
  } else {
    const reason = input.continuous?.reason?.trim()
    items.push(
      item(
        'continuous',
        'Kontinuální asistent',
        input.timerRunning ? 'warn' : 'info',
        'zapnutý, zatím neběží',
        reason || 'Po startu session se loop sám reconciluje; případně ověř AI ucho.'
      )
    )
  }

  const micSource = sourceState(input.assistantStatus, 'mic')
  if (!micConfigured) {
    items.push(
      item(
        'mic',
        'Mikrofon DM',
        'warn',
        'vypnutý',
        'Tvoje řeč nebude v transcriptu. Pro Discord preset nastav micDevice na auto.',
        'settings',
        'Nastavení'
      )
    )
  } else if (assistantError) {
    items.push(
      item('mic', 'Mikrofon DM', 'bad', 'sidecar v chybě', assistantDetail || 'AI ucho nenaběhlo — ověř instalaci v Nastavení.', 'settings', 'Nastavení')
    )
  } else if (micSource === 'down') {
    items.push(
      item('mic', 'Mikrofon DM', 'bad', 'nedostupný', 'Pulse/PipeWire zdroj mic je down. Vyber správné zařízení nebo auto v Nastavení.', 'settings', 'Nastavení')
    )
  } else {
    const captureMissing = input.timerRunning && micSource !== 'up'
    items.push(
      item(
        'mic',
        'Mikrofon DM',
        micSource === 'up' ? 'ok' : captureMissing ? 'warn' : input.autoStartWithSession ? 'info' : 'warn',
        micSource === 'up' ? 'zachytává' : captureMissing ? 'nezachytává' : 'nastavený',
        micSource === 'up'
          ? `Zařízení: ${input.micDevice}.`
          : captureMissing
            ? 'Session timer běží, ale mic kanál není nahoře — tvoje řeč se do transcriptu neukládá. Preset poslouchání restartuje.'
            : input.autoStartWithSession
              ? 'Poslouchání se spustí se session timerem; před hrou můžeš ověřit v tabu AI ucho.'
              : 'Auto-start poslouchání je vypnutý — spusť AI ucho ručně nebo použij Discord preset.',
        captureMissing || !input.autoStartWithSession ? 'preset' : null,
        captureMissing || !input.autoStartWithSession ? 'Použít preset' : undefined
      )
    )
  }

  const sysSource = sourceState(input.assistantStatus, 'sys')
  if (!sysConfigured) {
    items.push(
      item(
        'sys',
        'Systémový zvuk / Discord',
        'bad',
        'vypnutý',
        'sysDevice je off — hlasy hráčů z Discordu v transcriptu chybí a asistent neuslyší jejich akce.',
        'preset',
        'Opravit presetem'
      )
    )
  } else if (assistantError) {
    items.push(
      item('sys', 'Systémový zvuk / Discord', 'bad', 'sidecar v chybě', assistantDetail || 'AI ucho nenaběhlo — ověř instalaci v Nastavení.', 'settings', 'Nastavení')
    )
  } else if (sysSource === 'down') {
    items.push(
      item('sys', 'Systémový zvuk / Discord', 'bad', 'nedostupný', 'Monitor systémového zvuku je down. Ověř, že Discord hraje do výstupu, jehož monitor posloucháš.', 'settings', 'Nastavení')
    )
  } else {
    const captureMissing = input.timerRunning && sysSource !== 'up'
    items.push(
      item(
        'sys',
        'Systémový zvuk / Discord',
        sysSource === 'up' ? 'ok' : captureMissing ? 'bad' : 'info',
        sysSource === 'up' ? 'zachytává hráče' : captureMissing ? 'hlasy hráčů chybí' : 'nastavený',
        sysSource === 'up'
          ? 'Hlasy hráčů z Discordu jdou do transcriptu.'
          : captureMissing
            ? 'Session timer běží, ale sys kanál není nahoře — hlasy hráčů z Discordu se do transcriptu neukládají.'
            : `sysDevice: ${input.sysDevice}; skutečný kanál se ověří po startu poslouchání.`,
        captureMissing ? 'preset' : null,
        captureMissing ? 'Opravit presetem' : undefined
      )
    )
  }

  if (micConfigured && sysConfigured) {
    items.push(
      item(
        'echo',
        'Sluchátka / echo',
        'warn',
        'ručně ověřit',
        'Používej sluchátka. Hráči z reproduktorů se jinak vrátí do mikrofonu a transcript se zdvojí nebo zanesou halucinace.'
      )
    )
  } else {
    items.push(item('echo', 'Sluchátka / echo', 'info', 'méně kritické', 'Bez aktivního mic nebo sys kanálu je echo méně pravděpodobné, ale online hra pořád doporučuje sluchátka.'))
  }

  items.push(
    input.llmReady
      ? item('llm', 'LLM', 'ok', 'připravené', 'Recap, hinty i kontinuální scan mají nastavený API klíč.')
      : item('llm', 'LLM', 'bad', 'není připravené', 'Chybí API klíč — recap a AI hinty nepůjdou.', 'settings', 'Nastavení')
  )

  if (input.pcCount <= 0) {
    items.push(
      item('party', 'Družina / PC', 'warn', 'prázdná', 'V kampani nejsou žádné PC — pasivní smysly, HP a herní události nebudou kompletní.')
    )
  } else if (input.pcDownCount > 0) {
    items.push(
      item('party', 'Družina / PC', 'warn', `${input.pcCount} PC · ${input.pcDownCount} na 0 HP`, 'Před startem ověř, jestli je 0 HP záměr z minulé session.')
    )
  } else {
    items.push(item('party', 'Družina / PC', 'ok', `${input.pcCount} PC připraveno`, 'Pasivní smysly a HP jsou načtené.'))
  }

  if (!input.dr.configured && !input.dr.apiAvailable) {
    items.push(item('dr', 'Dungeon Revealer', 'info', 'volitelné', 'DR není nakonfigurované; online session tím není blokovaná.'))
  } else if (!input.dr.apiAvailable) {
    items.push(item('dr', 'Dungeon Revealer', 'info', 'konfigurace připravená', 'DR renderer API není dostupné — restartuj aplikaci; session tím není blokovaná.'))
  } else if (input.dr.reachable === true && input.dr.socketOk === false) {
    items.push(item('dr', 'Dungeon Revealer', 'warn', 'REST OK · socket chybí', input.dr.detail || 'Mapy půjde číst, ale ping/share/presence přes socket nemusí fungovat.'))
  } else if (input.dr.reachable === true) {
    items.push(item('dr', 'Dungeon Revealer', 'ok', 'API dostupné', input.dr.detail || 'DR status odpovídá.'))
  } else if (input.dr.reachable === false) {
    items.push(item('dr', 'Dungeon Revealer', 'warn', 'API neodpovídá', input.dr.detail || 'DR renderer API existuje, ale status se nepodařilo načíst.'))
  } else {
    items.push(item('dr', 'Dungeon Revealer', 'info', 'API detekováno', input.dr.detail || 'API zatím neexponuje samostatný status — integrace se doplní.'))
  }

  return items
}

export function summarizePreflight(items: PreflightItem[]): { bad: number; warn: number; label: string } {
  const bad = items.filter((i) => i.level === 'bad').length
  const warn = items.filter((i) => i.level === 'warn').length
  if (bad > 0) return { bad, warn, label: `${bad}× nutné opravit` }
  if (warn > 0) return { bad, warn, label: `${warn}× varování` }
  return { bad, warn, label: 'vše připraveno' }
}
