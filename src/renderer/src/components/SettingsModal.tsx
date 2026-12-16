import { useEffect, useState } from 'react'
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
      setTickApiKey(s.assistant?.tickApiKey ?? '')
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
      assistant: { ...cur.assistant, micDevice, sysDevice, pythonPath, modelDir, vadModel, autoStartWithSession: autoStart, tickIntervalSec, tickBudgetTokens, tickModel, experimentActions, tickBaseUrl, tickApiKey },
      apiKey: apiKey || undefined
    } as Parameters<typeof window.api.saveSettings>[0])
    window.dispatchEvent(new CustomEvent('dmapp:settings-saved'))
    setStatus('Uloženo.')
    onSaved()
    setTimeout(onClose, 400)
  }

  const testTickEndpoint = async (): Promise<void> => {
    if (!tickBaseUrl.trim()) {
      setStatus('Tick endpoint je prázdný — použije se hlavní LLM profil.')
      return
    }
    setStatus('Testuji tick endpoint…')
    try {
      const res = await window.api.llmTestEndpoint(tickBaseUrl.trim(), tickApiKey, tickModel.trim())
      setStatus(res.ok ? `Tick endpoint OK: ${res.content.slice(0, 50)}` : `Tick endpoint chyba: ${res.error}`)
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
          <legend>AI ucho (transcript)</legend>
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
            <span>Interval scanu kontinuálního režimu (s)</span>
            <input
              type="number"
              min={30}
              max={600}
              value={tickIntervalSec}
              onChange={(e) => setTickIntervalSec(Math.max(30, Number(e.target.value) || 75))}
            />
          </label>
          <label className="field">
            <span>Token budget na session (ticky + paměť)</span>
            <input
              type="number"
              min={10000}
              step={10000}
              value={tickBudgetTokens}
              onChange={(e) => setTickBudgetTokens(Math.max(10000, Number(e.target.value) || 500000))}
            />
          </label>
          <label className="field">
            <span>Model pro kontinuální scany (prázdné = hlavní model; sem patří levný/lokální)</span>
            <input value={tickModel} onChange={(e) => setTickModel(e.target.value)} placeholder="např. gpt-5-nano nebo lokální gemma" />
          </label>
          <label className="field">
            <span>Tick endpoint URL (prázdné = hlavní profil; pro lokální server např. http://127.0.0.1:8080/v1)</span>
            <input value={tickBaseUrl} onChange={(e) => setTickBaseUrl(e.target.value)} placeholder="http://127.0.0.1:8080/v1" />
          </label>
          <label className="field">
            <span>Tick endpoint API klíč (u lokálního serveru nech prázdné)</span>
            <input type="password" value={tickApiKey} onChange={(e) => setTickApiKey(e.target.value)} placeholder="—" />
          </label>
          <button type="button" className="ghost" onClick={testTickEndpoint}>
            Otestovat tick endpoint
          </button>
          <label className="check-field" title="Experiment: scan hlásí deklarované herní akce (útok, pohyb, kouzlo) s pravidlovými poznámkami a výjimečně navrhne potvrditelné tlačítko (HP, hook, DR token, Discord). Nic se neprovede automaticky; může občas šumět.">
            <input type="checkbox" checked={experimentActions} onChange={(e) => setExperimentActions(e.target.checked)} />
            experiment: herní akce + potvrditelné návrhy
          </label>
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
