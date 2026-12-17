import { useEffect, useState } from 'react'
import type { CopilotRuntimeStatus } from '../../../shared/copilot'

export function CopilotRuntime(): React.JSX.Element {
  const [runtime, setRuntime] = useState<CopilotRuntimeStatus | null>(null)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let alive = true
    const refresh = (): void => { void window.api.copilotRuntimeStatus().then(s => { if (alive) setRuntime(s) }).catch(() => {}) }
    refresh()
    const timer = setInterval(refresh, 5000)
    return () => { alive = false; clearInterval(timer) }
  }, [])
  const action = async (work: () => Promise<unknown>): Promise<void> => {
    setBusy(true); setNotice('')
    try { await work(); setRuntime(await window.api.copilotRuntimeStatus()) } catch (e) { setNotice(String(e)) }
    finally { setBusy(false) }
  }
  return <div className="copilot-runtime">
    <div className="copilot-runtime-status"><strong>{runtime?.running ? 'Model připraven' : 'Lokální model neběží'}</strong>
      <span>{runtime?.gpuOffload ? 'GPU offload potvrzen' : runtime?.cpuMode ? 'Pomalý CPU režim' : 'GPU offload zatím neověřen'}</span>
    </div>
    <p className="muted small">{runtime?.gpu ?? 'Kontroluji GPU…'}</p>
    {runtime && <p className="muted small">Volná RAM {Math.round(runtime.freeRamMiB / 1024 * 10) / 10} / {Math.round(runtime.totalRamMiB / 1024)} GiB{runtime.freeRamMiB < 2048 ? ' — pozor na paměťový tlak a swap' : ''}</p>}
    <div className="copilot-runtime-actions">
      <button type="button" disabled={busy || runtime?.running} onClick={() => void action(() => window.api.copilotRuntimeStart())}>Spustit lokální model</button>
      <button type="button" disabled={busy || !runtime?.owned} onClick={() => void action(() => window.api.copilotRuntimeStop())}>Zastavit model</button>
      <button type="button" disabled={busy || !runtime?.running} onClick={() => void action(async () => {
        const result = await window.api.copilotTest()
        setNotice(`${result.content} · první text ${Math.round(result.firstTokenMs ?? 0)} ms · celkem ${Math.round(result.totalMs)} ms`)
      })}>Ověřit odpověď</button>
    </div>
    {(notice || runtime?.error) && <p role="status">{notice || runtime?.error}</p>}
    {!!runtime?.log && <details><summary>Diagnostika runtime</summary><pre>{runtime.log}</pre></details>}
  </div>
}
