import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { AiWriteOperation, AiWritePreview, ChatMessage } from '../../../shared/types'
import { AI_OP_STATUS_CS } from '../../../shared/aiSafety'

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

type AgentMode = 'planner' | 'play'

const MODE_DEFS: Record<AgentMode, { label: string; hint: string; system: string }> = {
  planner: {
    label: 'Plánovač session',
    hint: 'psaní kampaně, mapy, assety, monstra, Dungeon Revealer',
    system:
      'Režim: PLÁNOVAČ SESSION. Pomáhej DMovi připravovat kampaň a session. Piš česky přímo použitelné markdown sekce, navrhuj strukturu scén, read-aloud, encountery, hooky a loot. Aktivně používej nástroje: search_monster_database + add_monster pro AIDEDD monstra, generate_visual_asset pro mapy/scény/portréty/tokeny přes nastavenou Gemini pipeline, export_asset_to_dungeon_revealer a update_dungeon_revealer_tokens pro export a tokeny. Když uživatel žádá vytvoření nebo úpravu přípravy, nepiš jen návrh — proveď ho nástroji, pokud máš dost informací.'
  },
  play: {
    label: 'Pomocník při hraní',
    hint: 'pravidla, lore lookup, improvizace, rychlé změny za běhu',
    system:
      'Režim: POMOCNÍK PŘI HRANÍ. Buď rychlý stolní copilot DMe. Odpovídej krátce a prakticky. Hledej světské lore přes search_lore a pravidla/reference přes search_rules. Pomáhej s pravidly D&D 5e/2024, improvizací mimo mapu, NPC reakcemi a okamžitými dopady. Používej nástroje pro hody kostkami, úpravu HP/statů PC, rychlé lore poznámky, vložení improvizovaného obsahu do dokumentu, přidání monster a případně rychlou battlemapu/asset. U nezvratných změn světa nejdřív zvaž proposed canon místo confirmed.'
  }
}

type UiMsg = ChatMessage & { actions?: string[]; previews?: AiWritePreview[]; streaming?: boolean }

function lastStreamingIndex(messages: UiMsg[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'assistant' && messages[i].streaming) return i
  }
  return -1
}

interface StoredChatSession {
  id: string
  title: string
  ts: number
  campaignId: string | null
  fileRel: string | null
  mode: AgentMode
  messages: UiMsg[]
}

const CHAT_SESSIONS_KEY = 'dmapp.chatSessions.v1'

function loadChatSessions(): StoredChatSession[] {
  try { return JSON.parse(localStorage.getItem(CHAT_SESSIONS_KEY) ?? '[]') } catch { return [] }
}

function saveChatSessions(sessions: StoredChatSession[]): void {
  localStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify(sessions.slice(0, 15)))
}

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
  const [dryRun, setDryRun] = useState(false)
  const [agentMode, setAgentMode] = useState<AgentMode>('planner')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [chatHistoryOpen, setChatHistoryOpen] = useState(false)
  const [history, setHistory] = useState<AiWriteOperation[]>([])
  const [chatSessions, setChatSessions] = useState<StoredChatSession[]>(() => loadChatSessions())
  const chatSessionId = useRef<string | null>(null)
  const activeStreamId = useRef<string | null>(null)

  useEffect(() => {
    return window.api.onLlmToken((requestId, token) => {
      if (requestId !== activeStreamId.current) return
      setMessages((current) => {
        const idx = lastStreamingIndex(current)
        if (idx < 0) return current
        const next = [...current]
        next[idx] = { ...next[idx], content: `${next[idx].content ?? ''}${token}` }
        return next
      })
    })
  }, [])

  useEffect(() => {
    if (!messages.length || messages.some((m) => m.streaming)) return
    if (!chatSessionId.current) chatSessionId.current = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const firstUser = messages.find((m) => m.role === 'user')?.content ?? 'Chat'
    const session: StoredChatSession = {
      id: chatSessionId.current,
      title: String(firstUser).replace(/\s+/g, ' ').slice(0, 72),
      ts: Date.now(),
      campaignId,
      fileRel,
      mode: agentMode,
      messages: messages.map(({ role, content, actions, previews }) => ({ role, content, actions, previews }))
    }
    setChatSessions((prev) => {
      const next = [session, ...prev.filter((x) => x.id !== session.id)].slice(0, 15)
      saveChatSessions(next)
      return next
    })
  }, [messages, campaignId, fileRel, agentMode])

  const reloadHistory = (): void => {
    window.api.listAiWriteHistory(30).then(setHistory).catch(() => setHistory([]))
  }

  useEffect(() => {
    window.api.getSettings().then((s) => setDryRun(s.aiSafety.dryRun))
    reloadHistory()
  }, [])

  const undoTarget = history.find((op) => op.status === 'applied' && !op.snapshotsExpired)
  const undoIsRedo = undoTarget?.tool.startsWith('undo:') ?? false

  if (!llmReady) {
    return (
      <div className="chat-panel">
        <p className="muted">LLM není nakonfigurované — zadej API klíč v nastavení.</p>
        <button onClick={onOpenSettings}>Otevřít nastavení</button>
      </div>
    )
  }

  const toggleDryRun = async (checked: boolean): Promise<void> => {
    setDryRun(checked)
    const s = await window.api.getSettings()
    await window.api.saveSettings({
      workspaceRoot: s.workspaceRoot,
      llm: { baseUrl: s.llm.baseUrl, model: s.llm.model, apiKey: '' },
      aiSafety: { ...s.aiSafety, dryRun: checked },
      generation: s.generation,
      dungeonRevealer: s.dungeonRevealer,
      discord: s.discord,
      assistant: s.assistant
    })
    setNotice(checked ? 'Dry-run zapnutý — AI dokumenty nezmění.' : 'Dry-run vypnutý.')
  }

  const rollback = async (opId?: number): Promise<void> => {
    const res = await window.api.rollbackAiWrite(opId)
    setNotice(res.message)
    reloadHistory()
  }

  const clearMemory = (): void => {
    setMessages([])
    setInput('')
    setNotice('Paměť chatu vymazána — nový kontext bez předchozích zpráv.')
    chatSessionId.current = null
  }

  const openChatSession = (session: StoredChatSession): void => {
    chatSessionId.current = session.id
    setMessages(session.messages)
    setAgentMode(session.mode)
    setChatHistoryOpen(false)
    setNotice(`Otevřen chat z historie: ${session.title}`)
  }

  const send = async (): Promise<void> => {
    const text = input.trim()
    if (!text || busy) return
    const userMsg: ChatMessage = { role: 'user', content: text }
    const ctx: ChatMessage[] = []
    const sysParts: string[] = [
      'Jsi asistent Dungeon Mastera pro českou D&D 5e 2024 kampaň. Odpovídej česky, stručně, použitelně u stolu, ve stylu dokumentu. Výstup formátuj markdownem vložitelným přímo do session dokumentu.',
      MODE_DEFS[agentMode].system,
      'Máš k dispozici nástroje propojené s aplikací — vkládat text do dokumentu (append_to_document / insert_under_heading), hledat a přidávat AIDEDD monstra (search_monster_database / add_monster), generovat a kategorizovat obrázky přes Gemini pipeline (generate_visual_asset), exportovat mapy a upravovat tokeny v Dungeon Revealeru (export_asset_to_dungeon_revealer / update_dungeon_revealer_tokens), zapisovat kanon a hooky, prohledávat světskou kampaň (search_lore), vyhledávat pravidlové/reference chunky v markdownu a PDF (search_rules), házet kostkami (roll_dice), měnit HP/stavy/staty PC (damage_pc / heal_pc / pc_condition / update_pc_stats) a rychle upravovat lore poznámky (update_lore_note). Používej je, když má uživatelův požadavek reálný efekt v aplikaci — nepiš jen, že to jde udělat. Když do dokumentu zapisuješ vygenerovanou mapu/asset, vždy použij skutečný markdown image embed vrácený nástrojem (`![název](relativní/cesta.png)`), ne jen textovou cestu.',
      'KOTVENÍ PRAVIDEL: u každé otázky na mechaniku, domácí pravidlo, staty/checky/kouzla nebo obsah character sheetu nejdřív použij search_rules. Odpověď zakotvi v citacích vrácených pasáží (soubor:řádky/sekce nebo strana PDF) a odděl je od vlastního odhadu. Když pasáže nic nenajdou, jsou nejednoznačné nebo si nejsi jistý, výslovně to řekni — nikdy nehalucinuj citaci ani přesné pravidlo. search_lore používej pro lore/NPC/minulost, ne jako náhradu pravidlového indexu.'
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
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    activeStreamId.current = requestId
    setMessages((m) => [...m, userMsg, { role: 'assistant', content: '', streaming: true }])
    const history: ChatMessage[] = messages.map(({ role, content }) => ({ role, content }))
    const res = await window.api.llmChat([...ctx, ...history, userMsg], {
      campaignId,
      fileRel
    }, undefined, requestId)
    setBusy(false)
    activeStreamId.current = null
    setMessages((m) => {
      const idx = lastStreamingIndex(m)
      const finalMsg: UiMsg = {
        role: 'assistant',
        content: res.ok ? (res.content ?? '') : `⚠ ${res.error}`,
        actions: res.actions,
        previews: res.previews
      }
      if (idx < 0) return [...m, finalMsg]
      const next = [...m]
      next[idx] = finalMsg
      return next
    })
    reloadHistory()
  }

  const insertIntoDoc = async (content: string | null): Promise<void> => {
    if (!fileRel || !content) return
    const res = await window.api.appendFile(fileRel, `\n\n${content}\n`)
    setNotice(res.ok ? 'Vloženo na konec dokumentu.' : `Chyba: ${res.error}`)
  }

  return (
    <div className="chat-panel">
      <div className="agent-mode-row" role="tablist" aria-label="Režim AI agenta">
        {(Object.keys(MODE_DEFS) as AgentMode[]).map((mode) => (
          <button
            key={mode}
            type="button"
            role="tab"
            aria-selected={agentMode === mode}
            className={agentMode === mode ? 'active' : ''}
            title={MODE_DEFS[mode].hint}
            onClick={() => setAgentMode(mode)}
          >
            {MODE_DEFS[mode].label}
          </button>
        ))}
      </div>
      <p className="muted small agent-mode-hint">{MODE_DEFS[agentMode].hint}</p>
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
        <label className={`chat-ctx dry-run-toggle ${dryRun ? 'active' : ''}`} title="AI nástroje pro dokumenty jen ukážou diff a nic nezapíší">
          <input type="checkbox" checked={dryRun} onChange={(e) => void toggleDryRun(e.target.checked)} />
          dry-run
        </label>
      </div>
      <div className="ai-safety-bar">
        <button className="ghost small-btn" onClick={clearMemory} title="Vyčistit kontext konverzace pro další prompt">
          Nová paměť
        </button>
        <button
          className={`ghost small-btn ${chatHistoryOpen ? 'active' : ''}`}
          onClick={() => setChatHistoryOpen((open) => !open)}
          title="Otevřít dřívější chatovou session"
        >
          Chaty ({chatSessions.length})
        </button>
        <button
          className="ghost small-btn"
          onClick={() => void rollback()}
          title={undoIsRedo ? 'Vrátí poslední rollback, tedy znovu použije původní AI změnu' : 'Vrátí poslední provedenou AI změnu dokumentu'}
        >
          {undoIsRedo ? '↪ Znovu použít AI změnu' : '↩ Vrátit AI změnu'}
        </button>
        <button
          className={`ghost small-btn ${historyOpen ? 'active' : ''}`}
          onClick={() => {
            setHistoryOpen((open) => !open)
            reloadHistory()
          }}
        >
          Historie AI ({history.length})
        </button>
      </div>
      {chatHistoryOpen && (
        <div className="ai-history chat-session-history">
          {chatSessions.length === 0 && <p className="muted small">Zatím žádné uložené chaty.</p>}
          {chatSessions.map((session) => (
            <button key={session.id} type="button" className="chat-session-item" onClick={() => openChatSession(session)}>
              <strong>{session.title}</strong>
              <span className="muted small">
                {new Date(session.ts).toLocaleString('cs-CZ')} · {MODE_DEFS[session.mode].label}
                {session.fileRel ? ` · ${session.fileRel}` : ''}
              </span>
            </button>
          ))}
        </div>
      )}
      {historyOpen && (
        <div className="ai-history">
          {history.length === 0 && <p className="muted small">Zatím žádné AI operace.</p>}
          {history.map((op) => (
            <details key={op.id} className={`ai-op status-${op.status}`}>
              <summary>
                <span className="ai-op-title">
                  #{op.id} {op.tool} — {op.summary}
                </span>
                <span className="ai-op-meta">
                  {op.ts} · {AI_OP_STATUS_CS[op.status]}
                </span>
              </summary>
              <div className="ai-op-body">
                <p className="muted small">{op.fileRel}</p>
                {op.diff ? <pre className="diff-preview compact">{op.diff}</pre> : <p className="muted small">Beze změny obsahu.</p>}
                {op.snapshotsExpired && <p className="muted small">Snapshot už byl rotován — operace je jen v historii.</p>}
                <button
                  className="ghost small-btn"
                  disabled={op.status !== 'applied' || op.snapshotsExpired}
                  onClick={() => void rollback(op.id)}
                >
                  Rollback na stav před touto operací
                </button>
              </div>
            </details>
          ))}
        </div>
      )}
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
            <div className="chat-msg-text markdown-body">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content ?? ''}</ReactMarkdown>
            </div>
            {m.actions && m.actions.length > 0 && (
              <div className="chat-actions">
                {m.actions.map((a, j) => (
                  <span key={j} className={`action-badge ${a.includes('dry-run') ? 'dry-run' : ''}`}>
                    {a}
                  </span>
                ))}
              </div>
            )}
            {m.previews && m.previews.length > 0 && (
              <div className="dry-run-previews">
                {m.previews.map((preview, j) => (
                  <details key={j} className="dry-run-preview" open={m.previews?.length === 1}>
                    <summary>🧪 Náhled dry-run: {preview.summary}</summary>
                    <pre className="diff-preview compact">{preview.diff}</pre>
                  </details>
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
        {busy && !messages.some((m) => m.streaming && m.content) && <div className="chat-msg assistant muted">…přemýšlím</div>}
      </div>
      <div className="chat-input">
        <textarea
          rows={3}
          placeholder="Zeptej se / popros o draft… (Enter odešle, Shift+Enter nový řádek)"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() }
          }}
        />
        <button onClick={send} disabled={busy || !input.trim()}>
          ↵
        </button>
      </div>
    </div>
  )
}
