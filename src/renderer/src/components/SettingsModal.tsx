import { useEffect, useState } from 'react'
import { CopilotRuntime } from './CopilotRuntime'
import { isDiscordWebhookUrl, redactDiscordWebhookUrls } from '../../../shared/discordWebhook'

interface Props {
  onClose: () => void
  onSaved: () => void
}

export function SettingsModal({ onClose, onSaved }: Props): React.JSX.Element {
  const [workspaceRoot, setWorkspaceRoot] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [keySet, setKeySet] = useState(false)
  const [autoApprove, setAutoApprove] = useState(false)
  const [dryRun, setDryRun] = useState(false)
  const [snapshotKeep, setSnapshotKeep] = useState(20)
  const [micDevice, setMicDevice] = useState('auto')
  const [sysDevice, setSysDevice] = useState('auto')
  const [pythonPath, setPythonPath] = useState('')
  const [modelDir, setModelDir] = useState('')
  const [vadModel, setVadModel] = useState('')
  const [autoStart, setAutoStart] = useState(true)
  const [tickIntervalSec, setTickIntervalSec] = useState(75)
  const [tickBudgetTokens, setTickBudgetTokens] = useState(500000)
  const [tickModel, setTickModel] = useState('')
  const [experimentActions, setExperimentActions] = useState(false)
  const [tickBaseUrl, setTickBaseUrl] = useState('')
  const [tickApiKey, setTickApiKey] = useState('')
  const [listeningProfile, setListeningProfile] = useState<'online' | 'table'>('online')
  const [copilotMode, setCopilotMode] = useState<'local' | 'cloud'>('local')
  const [serverPath, setServerPath] = useState('')
  const [modelPath, setModelPath] = useState('')
  const [contextTokens, setContextTokens] = useState(4096)
  const [cpuMode, setCpuMode] = useState(false)
  const [continuousEnabled, setContinuousEnabled] = useState(false)
  const [discordWebhook, setDiscordWebhook] = useState('')
  const [discordWebhookSet, setDiscordWebhookSet] = useState(false)
  const [health, setHealth] = useState<{ label: string; ok: boolean; detail: string }[] | null>(null)
  const [status, setStatus] = useState('')

  useEffect(() => {
    window.api.getSettings().then((s) => {
      setWorkspaceRoot(s.workspaceRoot)
      setBaseUrl(s.llm.baseUrl)
      setModel(s.llm.model)
      setKeySet(!!s.llm.apiKeySet)
      setAutoApprove(s.aiSafety.autoApprove)
      setDryRun(s.aiSafety.dryRun)
      setSnapshotKeep(s.aiSafety.snapshotKeep)
      setMicDevice(s.assistant?.micDevice ?? 'auto')
      setSysDevice(s.assistant?.sysDevice ?? 'auto')
      setPythonPath(s.assistant?.pythonPath ?? '')
      setModelDir(s.assistant?.modelDir ?? '')
      setVadModel(s.assistant?.vadModel ?? '')
      setAutoStart(s.assistant?.autoStartWithSession ?? true)
      setTickIntervalSec(s.assistant?.tickIntervalSec ?? 75)
      setTickBudgetTokens(s.assistant?.tickBudgetTokens ?? 500000)
      setTickModel(s.assistant?.tickModel ?? '')
      setExperimentActions(s.assistant?.experimentActions ?? false)
      setTickBaseUrl(s.assistant?.tickBaseUrl ?? '')
      setTickApiKey('')
      setListeningProfile(s.assistant?.listeningProfile ?? 'online')
      setCopilotMode(s.assistant?.copilotMode ?? 'local')
      setServerPath(s.assistant?.serverPath ?? '')
      setModelPath(s.assistant?.modelPath ?? '')
      setContextTokens(s.assistant?.contextTokens ?? 4096)
      setCpuMode(s.assistant?.cpuMode ?? false)
      setContinuousEnabled(s.assistant?.continuousEnabled ?? false)
      // settings:get deliberately returns an empty webhookUrl; only presence metadata crosses IPC
      setDiscordWebhook('')
      setDiscordWebhookSet(!!s.discord?.webhookConfigured)
    })
  }, [])

  const save = async (): Promise<void> => {
    const webhookInput = discordWebhook.trim()
    if (webhookInput && !isDiscordWebhookUrl(webhookInput)) {
      setStatus('Webhook URL nemá tvar https://discord.com/api/webhooks/… — nastavení nebylo uloženo.')
      return
    }
    const cur = await window.api.getSettings()
    await window.api.saveSettings({
      workspaceRoot,
      llm: { baseUrl, model, apiKey: '' },
      aiSafety: { autoApprove, dryRun, snapshotKeep },
      generation: cur.generation,
      dungeonRevealer: cur.dungeonRevealer,
      discord: { webhookUrl: webhookInput },
      assistant: { ...cur.assistant, listeningProfile, copilotMode, serverPath, modelPath, contextTokens, cpuMode, continuousEnabled, micDevice, sysDevice, pythonPath, modelDir, vadModel, autoStartWithSession: autoStart, tickIntervalSec, tickBudgetTokens, tickModel, experimentActions, tickBaseUrl, tickApiKey },
      apiKey: apiKey || undefined
    } as Parameters<typeof window.api.saveSettings>[0])
    window.dispatchEvent(new CustomEvent('dmapp:settings-saved'))
    setStatus('Uloženo.')
    onSaved()
    setTimeout(onClose, 400)
  }

  const testTickEndpoint = async (): Promise<void> => {
    setStatus('Testuji uložený profil kopilota (změny nejprve ulož)…')
    try {
      const res = await window.api.copilotTest()
      setStatus(`Kopilot OK: ${res.content.slice(0, 80)} · první text ${Math.round(res.firstTokenMs ?? 0)} ms`)
    } catch (err) {
      setStatus(`Test selhal: ${err}`)
    }
  }

  const testDiscordWebhook = async (): Promise<void> => {
    const explicit = discordWebhook.trim()
    if (!explicit && !discordWebhookSet) {
      setStatus('Discord webhook zatím není nastavený — vlož URL, nebo nic netestuj.')
      return
    }
    if (explicit && !isDiscordWebhookUrl(explicit)) {
      setStatus('Webhook URL nemá tvar https://discord.com/api/webhooks/… — test se neposlal.')
      return
    }
    setStatus('Testuji Discord webhook…')
    try {
      const res = await window.api.discordTest(explicit || undefined)
      setStatus(res.ok ? 'Testovací Discord zpráva byla odeslána.' : `Discord webhook chyba: ${res.error}`)
    } catch (err) {
      setStatus(`Test Discord webhooku selhal: ${redactDiscordWebhookUrls(err instanceof Error ? err.message : String(err))}`)
    }
  }

  const clearDiscordWebhookNow = async (): Promise<void> => {
    if (!confirm('Opravdu vymazat uložený Discord webhook?')) return
    const cur = await window.api.getSettings()
    await window.api.saveSettings({
      ...cur,
      discord: { webhookUrl: '' },
      clearDiscordWebhook: true
    })
    window.dispatchEvent(new CustomEvent('dmapp:settings-saved'))
    setDiscordWebhook('')
    setDiscordWebhookSet(false)
    setStatus('Discord webhook byl vymazán.')
    onSaved()
  }

  const runHealth = async (): Promise<void> => {
    setHealth(null)
    setStatus('Kontroluji instalaci…')
    try {
      const items = await window.api.assistantHealth()
      setHealth(items)
      setStatus(items.every((i) => i.ok) ? 'Instalace v pořádku.' : 'Některé komponenty chybí — viz níže.')
    } catch {
      setStatus('Kontrola selhala.')
    }
  }

  const testKey = async (): Promise<void> => {
    setStatus('Testuji…')
    await save()
    const res = await window.api.llmChat([{ role: 'user', content: 'Odpověz jedním slovem: ok' }])
    setStatus(res.ok ? `OK (${res.model}): ${res.content.slice(0, 40)}` : `Chyba: ${res.error}`)
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Nastavení</h2>
        <label className="field">
          <span>Kořen workspace (složka s c1/c2/c3)</span>
          <input value={workspaceRoot} onChange={(e) => setWorkspaceRoot(e.target.value)} />
        </label>
        <fieldset>
          <legend>LLM (OpenAI-compatible API)</legend>
          <label className="field">
            <span>Base URL</span>
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.openai.com/v1"
            />
          </label>
          <label className="field">
            <span>Model</span>
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="gpt-6-luna"
            />
          </label>
          <label className="field">
            <span>API klíč {keySet && '(uložen — nech prázdné pro zachování)'}</span>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="sk-…"
            />
          </label>
        </fieldset>
        <fieldset>
          <legend>Discord webhook</legend>
          <label className="field">
            <span>Webhook URL {discordWebhookSet && '(uložená — nech prázdné pro zachování)'}</span>
            <input
              type="password"
              value={discordWebhook}
              onChange={(e) => setDiscordWebhook(e.target.value)}
              placeholder="https://discord.com/api/webhooks/…"
              autoComplete="off"
            />
          </label>
          <p className="muted small">
            URL obsahuje tajný token. DMApp ji posílá jen na Discord a nepropisuje ji do logů ani LLM promptů.
          </p>
          <div className="settings-row-actions">
            <button type="button" className="ghost" onClick={() => void testDiscordWebhook()}>
              Otestovat webhook
            </button>
            <button
              type="button"
              className="ghost danger-text"
              disabled={!discordWebhookSet && !discordWebhook.trim()}
              onClick={() => void clearDiscordWebhookNow()}
            >
              Vymazat webhook
            </button>
          </div>
        </fieldset>
        <fieldset>
          <legend>AI ucho — lokální kopilot</legend>
          <label className="field"><span>Profil hry</span><select value={listeningProfile} onChange={e => setListeningProfile(e.target.value as 'online' | 'table')}><option value="online">Discord + mikrofon DM</option><option value="table">Živý stůl — společný mikrofon</option></select></label>
          <label className="check-field"><input type="checkbox" checked={continuousEnabled} onChange={e => setContinuousEnabled(e.target.checked)} />Průběžné situační rady při běžící session</label>
          <label className="field"><span>Zpracování nápověd</span><select value={copilotMode} onChange={e => {
            if (e.target.value !== 'cloud' || confirm('Cloud odešle vybraný přepis a podklady kampaně externímu poskytovateli a může být placený. Povolit?')) setCopilotMode(e.target.value as 'local' | 'cloud')
          }}><option value="local">Lokálně — žádný automatický cloud</option><option value="cloud">Cloud — výslovně povolené externí API</option></select></label>
          <label className="field"><span>Cesta k llama-server (CUDA)</span><input value={serverPath} onChange={e => setServerPath(e.target.value)} /></label>
          <label className="field"><span>Cesta k GGUF modelu</span><input value={modelPath} onChange={e => setModelPath(e.target.value)} /></label>
          <label className="field"><span>Kontext včetně odpovědi (doporučeno 4096)</span><input type="number" min={2048} max={8192} step={1024} value={contextTokens} onChange={e => setContextTokens(Number(e.target.value) || 4096)} /></label>
          <label className="check-field"><input type="checkbox" checked={cpuMode} onChange={e => setCpuMode(e.target.checked)} />Výslovně povolit pomalý CPU režim místo GPU</label>
          <p className="muted small">Instalace runtime/modelu: assistant/setup-llm.sh --install. Model zůstává mimo git. Po změně cest nastavení nejprve ulož, potom spusť model. Přepis funguje nezávisle na LLM.</p>
          <CopilotRuntime />
          <label className="field">
            <span>Mikrofon — zařízení</span>
            <input
              value={micDevice}
              onChange={(e) => setMicDevice(e.target.value)}
              placeholder="auto / off / alsa_input…"
            />
          </label>
          <label className="field">
            <span>Systémový zvuk — zařízení</span>
            <input
              value={sysDevice}
              onChange={(e) => setSysDevice(e.target.value)}
              placeholder="auto / off / ….monitor"
            />
          </label>
          <label className="field">
            <span>Python (assistant venv)</span>
            <input value={pythonPath} onChange={(e) => setPythonPath(e.target.value)} />
          </label>
          <label className="field">
            <span>Adresář modelu</span>
            <input value={modelDir} onChange={(e) => setModelDir(e.target.value)} />
          </label>
          <label className="field">
            <span>Silero VAD model</span>
            <input value={vadModel} onChange={(e) => setVadModel(e.target.value)} />
          </label>
          <label className="check-field">
            <input type="checkbox" checked={autoStart} onChange={(e) => setAutoStart(e.target.checked)} />
            spustit poslouchání automaticky při startu session timeru
          </label>
          <label className="field">
            <span>Cloudový token budget na session (ticky + paměť)</span>
            <input
              type="number"
              min={10000}
              step={10000}
              value={tickBudgetTokens}
              onChange={(e) => setTickBudgetTokens(Math.max(10000, Number(e.target.value) || 500000))}
            />
          </label>
          <label className="field">
            <span>Model kopilota (lokálně prázdné = alias local; cloud prázdné = hlavní model)</span>
            <input value={tickModel} onChange={(e) => setTickModel(e.target.value)} placeholder="např. gpt-5-nano nebo lokální gemma" />
          </label>
          <label className="field">
            <span>Endpoint kopilota (lokálně prázdné = http://127.0.0.1:18181/v1; cloud prázdné = hlavní profil)</span>
            <input value={tickBaseUrl} onChange={(e) => setTickBaseUrl(e.target.value)} placeholder="http://127.0.0.1:18181/v1" />
          </label>
          <label className="field">
            <span>Tick endpoint API klíč (u lokálního serveru nech prázdné)</span>
            <input type="password" value={tickApiKey} onChange={(e) => setTickApiKey(e.target.value)} placeholder="—" />
          </label>
          <button type="button" className="ghost" onClick={testTickEndpoint}>
            Otestovat tick endpoint
          </button>
          <p className="muted small">Kopilot nabízí pouze textové rady. Nečte combat tracker a nenavrhuje změny HP ani automatické akce.</p>
          <div className="health-check">
            <button type="button" className="ghost" onClick={runHealth}>
              Ověřit instalaci sidecaru
            </button>
            {health && (
              <ul className="health-list">
                {health.map((h) => (
                  <li key={h.label} className={h.ok ? 'health-ok' : 'health-bad'} title={h.detail}>
                    {h.ok ? '✓' : '✗'} {h.label}
                    {!h.ok && <span className="muted"> — {h.detail}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </fieldset>
        <fieldset>
          <legend>Bezpečnost AI zápisů</legend>
          <label className="check-field">
            <input
              type="checkbox"
              checked={autoApprove}
              onChange={(e) => setAutoApprove(e.target.checked)}
            />
            automaticky schvalovat úpravy dokumentů bez diff potvrzení
          </label>
          <label className="check-field">
            <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
            dry-run režim — AI jen ukáže, co by změnila
          </label>
          <label className="field">
            <span>Počet snapshotů na soubor</span>
            <input
              type="number"
              min={1}
              max={100}
              value={snapshotKeep}
              onChange={(e) => setSnapshotKeep(Number(e.target.value) || 20)}
            />
          </label>
        </fieldset>
        <div className="modal-actions">
          <button onClick={testKey}>Uložit + otestovat</button>
          <button onClick={save}>Uložit</button>
          <button className="ghost" onClick={onClose}>
            Zavřít
          </button>
        </div>
        {status && <p className="muted">{status}</p>}
      </div>
    </div>
  )
}
