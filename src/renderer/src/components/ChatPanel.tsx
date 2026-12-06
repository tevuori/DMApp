import { useState } from 'react'
import type { ChatMessage } from '../../../shared/types'

interface Props {
  campaignId: string | null
  fileRel: string | null
  docContent: string
  docName: string
  llmReady: boolean
  onOpenSettings: () => void
}

const QUICK_ACTIONS: { label: string; template: string }[] = [
  {
    label: '📖 Read-aloud',
    template:
      'Napiš read-aloud text (markdown blockquote, kurzíva, česky, ~100–150 slov, smyslový a čitatelný nahlas) pro scénu: '
  },
  {
    label: '👤 NPC repliky',
    template: 'Navrhni 3 použitelné repliky (česky, hovorově, charakterově) pro NPC: '
  },
  {
    label: '📜 Shrň → fakty',
    template:
      'Z těchto poznámek vytáhni odrážky potvrzených faktů pro "potvrzený stav" (česky, jeden fakt = jedna krátká odrážka, bez omáčky):\n\n'
  },
  {
    label: '👹 Nápověda hry',
    template:
      'Jako DM potřebuju poradit: '
  }
]

type UiMsg = ChatMessage & { actions?: string[] }

export function ChatPanel({
  campaignId,
  fileRel,
  docContent,
  docName,
  llmReady,
  onOpenSettings
}: Props): React.JSX.Element {
  const [messages, setMessages] = useState<UiMsg[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [withDoc, setWithDoc] = useState(true)
  const [withCanon, setWithCanon] = useState(true)
  const [notice, setNotice] = useState('')

  if (!llmReady) {
    return (
      <div className="chat-panel">
        <p className="muted">LLM není nakonfigurované — zadej API klíč v nastavení.</p>
        <button onClick={onOpenSettings}>Otevřít nastavení</button>
      </div>
    )
  }

  const send = async (): Promise<void> => {
    const text = input.trim()
    if (!text || busy) return
    const userMsg: ChatMessage = { role: 'user', content: text }
    const ctx: ChatMessage[] = []
    const sysParts: string[] = [
      'Jsi asistent Dungeon Mastera pro českou D&D 5e 2024 kampaň. Odpovídej česky, stručně, použitelně u stolu, ve stylu dokumentu. Výstup formátuj markdownem vložitelným přímo do session dokumentu.',
      'Máš k dispozici nástroje propojené s aplikací — vkládat text do otevřeného dokumentu (append_to_document / insert_under_heading), přidávat statblocky monster z AIDEDD i s makro tlačítky (add_monster, anglický slug), zapisovat kanon fakty (add_canon_fact) a hooky na "dohrát příště" (add_hook), prohledávat dokumenty kampaně (search_lore) a házet kostkami (roll_dice). Používej je, když to dává smysl — např. když uživatel žádá "napiš to do dokumentu", "přidej ghula", "zapiš do kanonu" apod.'
    ]
    if (withCanon && campaignId) {
      const facts = await window.api.listCanon(campaignId)
      const confirmed = facts.filter((f) => f.status === 'confirmed').map((f) => `- ${f.fact}`)
      if (confirmed.length) {
        sysParts.push(`KANON — potvrzené fakty kampaně (nerozporovat):\n${confirmed.join('\n')}`)
      }
    }
    if (withDoc && docContent) {
      sysParts.push(
        `Aktuálně otevřený dokument "${docName}" (session dokument DM):\n\n${docContent.slice(0, 60000)}`
      )
    }
    ctx.push({ role: 'system', content: sysParts.join('\n\n') })
    setInput('')
    setBusy(true)
    setNotice('')
    setMessages((m) => [...m, userMsg])
    const history: ChatMessage[] = messages.map(({ role, content }) => ({ role, content }))
    const res = await window.api.llmChat([...ctx, ...history, userMsg], {
      campaignId,
      fileRel
    })
    setBusy(false)
    setMessages((m) => [
      ...m,
      {
        role: 'assistant',
        content: res.ok ? (res.content ?? '') : `⚠ ${res.error}`,
        actions: res.actions
      }
    ])
  }

  const insertIntoDoc = async (content: string | null): Promise<void> => {
    if (!fileRel || !content) return
    const res = await window.api.appendFile(fileRel, `\n\n${content}\n`)
    setNotice(res.ok ? 'Vloženo na konec dokumentu.' : `Chyba: ${res.error}`)
  }

  return (
    <div className="chat-panel">
      <div className="chat-ctx-row">
        <label className="chat-ctx">
          <input type="checkbox" checked={withDoc} onChange={(e) => setWithDoc(e.target.checked)} />
          dokument
        </label>
        <label className="chat-ctx">
          <input
            type="checkbox"
            checked={withCanon}
            onChange={(e) => setWithCanon(e.target.checked)}
          />
          kanon
        </label>
      </div>
      <div className="quick-actions">
        {QUICK_ACTIONS.map((q) => (
          <button
            key={q.label}
            className="chip"
            onClick={() => setInput((i) => (i ? `${q.template}\n\n${i}` : q.template))}
          >
            {q.label}
          </button>
        ))}
      </div>
      {notice && <p className="muted small">{notice}</p>}
      <div className="chat-log">
        {messages.map((m, i) => (
          <div key={i} className={`chat-msg ${m.role}`}>
            <div className="chat-msg-text">{m.content}</div>
            {m.actions && m.actions.length > 0 && (
              <div className="chat-actions">
                {m.actions.map((a, j) => (
                  <span key={j} className="action-badge">
                    {a}
                  </span>
                ))}
              </div>
            )}
            {m.role === 'assistant' && (
              <div className="chat-msg-actions">
                <button
                  className="ghost small-btn"
                  onClick={() => navigator.clipboard.writeText(m.content ?? '')}
                >
                  Kopírovat
                </button>
                <button
                  className="ghost small-btn"
                  disabled={!fileRel}
                  onClick={() => insertIntoDoc(m.content)}
                >
                  ⤵ Do dokumentu
                </button>
              </div>
            )}
          </div>
        ))}
        {busy && <div className="chat-msg assistant muted">…přemýšlím</div>}
      </div>
      <div className="chat-input">
        <textarea
          rows={3}
          placeholder="Zeptej se / popros o draft… (Ctrl+Enter odešle)"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send()
          }}
        />
        <button onClick={send} disabled={busy || !input.trim()}>
          ↵
        </button>
      </div>
    </div>
  )
}
