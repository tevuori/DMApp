import { useState } from 'react'
import '../copilot.css'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { AssistantHint } from '../../../shared/types'
import { cardMeta, CATEGORY_LABELS } from '../../../shared/copilot'

export function CopilotCard({ hint, primary = false, onFollowUp }: { hint: AssistantHint; primary?: boolean; onFollowUp?: (hint: AssistantHint) => void }): React.JSX.Element {
  const meta = cardMeta(hint)
  const [error, setError] = useState('')
  const act = (promise: Promise<unknown>): void => { void promise.catch(e => setError(String(e))) }
  return <article className={`copilot-card assistant-hint ${primary ? 'copilot-primary' : ''}`} data-category={meta?.category ?? 'now'}>
    <header>
      <span className="copilot-category">{CATEGORY_LABELS[meta?.category ?? 'now'] ?? 'Rada'}</span>
      <span className={`copilot-evidence evidence-${meta?.evidence ?? 'uncertain'}`}>
        {meta?.evidence === 'source' ? 'Doložený podklad' : meta?.evidence === 'idea' ? 'Nový nápad' : 'Nejistý výklad'}
      </span>
      {hint.pinned ? <span className="copilot-pinned">Připnuto</span> : null}
    </header>
    <div className="markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm]}>{hint.content}</ReactMarkdown></div>
    {!!meta?.sources?.length && <details className="copilot-sources"><summary>Podklady ({meta.sources.length})</summary>
      {meta.sources.map(source => <div key={source.id}>
        <button type="button" className="ghost" onClick={() => act(window.api.copilotSource(source.file))}>{source.file}{source.page ? ` · str. ${source.page}` : `:${source.line ?? 1}`}</button>
        <blockquote>{source.text}</blockquote>
      </div>)}
    </details>}
    <footer>
      <button type="button" className="ghost" onClick={() => onFollowUp ? onFollowUp(hint) : act(window.api.copilotRequest(`Rozveď tuto radu, zachovej nejistoty a ověř zdroje: ${hint.content}`))}>Rozvést / navázat</button>
      <button type="button" className="ghost" onClick={() => act(window.api.copilotCard(hint.id, hint.pinned ? 'unpin' : 'pin'))}>{hint.pinned ? 'Odepnout' : 'Připnout'}</button>
      <button type="button" className="ghost" onClick={() => act(window.api.copilotCard(hint.id, 'dismiss'))}>Odmítnout</button>
      <button type="button" className="ghost" onClick={() => act(navigator.clipboard.writeText(hint.content))}>Kopírovat</button>
    </footer>
    {error && <p role="alert">{error}</p>}
  </article>
}
