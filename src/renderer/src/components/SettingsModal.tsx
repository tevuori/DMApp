import { useEffect, useState } from 'react'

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
  const [status, setStatus] = useState('')

  useEffect(() => {
    window.api.getSettings().then((s) => {
      setWorkspaceRoot(s.workspaceRoot)
      setBaseUrl(s.llm.baseUrl)
      setModel(s.llm.model)
      setKeySet(!!s.llm.apiKeySet)
    })
  }, [])

  const save = async (): Promise<void> => {
    await window.api.saveSettings({
      workspaceRoot,
      llm: { baseUrl, model, apiKey: '' },
      apiKey: apiKey || undefined
    } as Parameters<typeof window.api.saveSettings>[0])
    setStatus('Uloženo.')
    onSaved()
    setTimeout(onClose, 400)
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
              placeholder="gpt-5-mini"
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
