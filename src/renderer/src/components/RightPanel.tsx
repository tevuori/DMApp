import { useEffect, useState } from 'react'
import type { CanonFact, DocMeta } from '../../../shared/types'
import { DicePanel, type RollEntry } from './DicePanel'
import { MonsterPanel } from './MonsterPanel'
import { SessionPanel } from './SessionPanel'
import { ChatPanel } from './ChatPanel'
import { AssetPanel } from './AssetPanel'
import { NpcPanel } from './NpcPanel'
import { LootPanel } from './LootPanel'
import { CombatPanel } from './CombatPanel'
import { PartyPanel } from './PartyPanel'

type Tab = 'session' | 'combat' | 'dice' | 'monster' | 'npc' | 'party' | 'canon' | 'loot' | 'assets' | 'chat'

interface Props {
  campaignId: string | null
  fileRel: string | null
  docMeta: DocMeta | null
  docContent: string
  docName: string
  rolls: RollEntry[]
  onRoll: (expression: string, total: number, detail: string, label: string) => void
  onClearRolls: () => void
  llmReady: boolean
  onOpenSettings: () => void
  onOpenFile: (campId: string, rel: string) => void
}

export function RightPanel(props: Props): React.JSX.Element {
  const [tab, setTab] = useState<Tab>('session')
  return (
    <aside className="right-panel">
      <div className="tab-bar">
        {(
          [
            ['session', '⏱'],
            ['combat', '⚔'],
            ['dice', '🎲'],
            ['monster', '👹'],
            ['npc', '👤'],
            ['party', '🧝'],
            ['canon', '📜'],
            ['loot', '🎒'],
            ['assets', '🖼'],
            ['chat', '✨']
          ] as [Tab, string][]
        ).map(([t, icon]) => (
          <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)} title={t}>
            {icon}
          </button>
        ))}
      </div>
      <div className="tab-content">
        {tab === 'session' && (
          <SessionPanel
            campaignId={props.campaignId}
            fileRel={props.fileRel}
            docMeta={props.docMeta}
            docContent={props.docContent}
            llmReady={props.llmReady}
            onOpenSettings={props.onOpenSettings}
          />
        )}
        {tab === 'combat' && (
          <CombatPanel
            campaignId={props.campaignId}
            fileRel={props.fileRel}
            docMeta={props.docMeta}
            docContent={props.docContent}
            onRoll={props.onRoll}
          />
        )}
        {tab === 'dice' && (
          <DicePanel rolls={props.rolls} onRoll={props.onRoll} onClear={props.onClearRolls} />
        )}
        {tab === 'monster' && (
          <MonsterPanel
            currentFileRel={props.fileRel}
            docMeta={props.docMeta}
            docContent={props.docContent}
            onRoll={props.onRoll}
          />
        )}
        {tab === 'npc' && (
          <NpcPanel
            campaignId={props.campaignId}
            docMeta={props.docMeta}
            onOpenFile={props.onOpenFile}
          />
        )}
        {tab === 'party' && <PartyPanel campaignId={props.campaignId} />}
        {tab === 'canon' && <CanonPanel campaignId={props.campaignId} />}
        {tab === 'loot' && <LootPanel campaignId={props.campaignId} />}
        {tab === 'assets' && (
          <AssetPanel
            campaignId={props.campaignId}
            llmReady={props.llmReady}
            onOpenFile={props.onOpenFile}
            onOpenSettings={props.onOpenSettings}
          />
        )}
        {tab === 'chat' && (
          <ChatPanel
            campaignId={props.campaignId}
            fileRel={props.fileRel}
            docContent={props.docContent}
            docName={props.docName}
            llmReady={props.llmReady}
            onOpenSettings={props.onOpenSettings}
          />
        )}
      </div>
    </aside>
  )
}

function CanonPanel({ campaignId }: { campaignId: string | null }): React.JSX.Element {
  const [facts, setFacts] = useState<CanonFact[]>([])
  const [draft, setDraft] = useState('')
  const [session, setSession] = useState('')
  const [pc, setPc] = useState('')
  const [pcs, setPcs] = useState<{ name: string }[]>([])

  const reload = (): void => {
    if (campaignId) window.api.listCanon(campaignId).then(setFacts)
  }
  useEffect(reload, [campaignId])
  useEffect(() => {
    if (campaignId) window.api.listPcs(campaignId).then(setPcs)
  }, [campaignId])

  if (!campaignId) return <p className="muted">Vyber kampaň.</p>
  return (
    <div className="canon-panel">
      <div className="canon-add">
        <input
          placeholder="session (např. c3)"
          value={session}
          onChange={(e) => setSession(e.target.value)}
          className="session-input"
        />
        <input
          placeholder="postava (nepovinné)"
          list="canon-pc-list"
          value={pc}
          onChange={(e) => setPc(e.target.value)}
          className="session-input"
        />
        <datalist id="canon-pc-list">
          {pcs.map((p) => (
            <option key={p.name} value={p.name} />
          ))}
        </datalist>
        <textarea
          placeholder="Nový fakt / potvrzený stav…"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={2}
        />
        <button
          disabled={!draft.trim()}
          onClick={async () => {
            await window.api.addCanon({
              campaign: campaignId,
              session,
              fact: draft.trim(),
              status: 'confirmed',
              source: 'manual',
              pc: pc.trim()
            })
            setDraft('')
            setPc('')
            reload()
          }}
        >
          Přidat do kanonu
        </button>
      </div>
      {facts.map((f) => (
        <div key={f.id} className={`canon-row ${f.status}`}>
          <span
            className="canon-status"
            title="Klik = přepnout confirmed/proposed"
            onClick={async () => {
              await window.api.setCanonStatus(
                f.id,
                f.status === 'confirmed' ? 'proposed' : 'confirmed'
              )
              reload()
            }}
          >
            {f.status === 'confirmed' ? '✓' : '?'}
          </span>
          <div>
            <div>{f.fact}</div>
            <div className="muted small">
              {f.session} {f.pc && `· 🧝 ${f.pc}`} {f.source && `· ${f.source}`}
            </div>
          </div>
        </div>
      ))}
      {facts.length === 0 && <p className="muted">Zatím žádné fakty.</p>}
    </div>
  )
}

