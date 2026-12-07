import { useEffect, useState } from 'react'
import type { CanonFact, DocMeta } from '../../../shared/types'
import { DicePanel, type RollEntry } from './DicePanel'
import { MonsterPanel } from './MonsterPanel'
import { SessionPanel } from './SessionPanel'
import { ChatPanel } from './ChatPanel'
import { AssetPanel } from './AssetPanel'
import { NpcPanel } from './NpcPanel'
import { EntityPanel } from './EntityPanel'
import { LootPanel } from './LootPanel'
import { CombatPanel } from './CombatPanel'

type Tab =
  | 'session'
  | 'combat'
  | 'dice'
  | 'monster'
  | 'npc'
  | 'entity'
  | 'canon'
  | 'loot'
  | 'assets'
  | 'chat'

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
  /** entity to focus in the entity tab (klik na highlight), s timestamp pro re-focus */
  focusEntity?: { id: number; ts: number } | null
  /** entities changed in the panel → App reloads highlight data */
  onEntitiesChanged?: () => void
}

export function RightPanel(props: Props): React.JSX.Element {
  const [tab, setTab] = useState<Tab>('session')

  // klik na zvýrazněnou entitu v dokumentu → přepni na entity tab
  useEffect(() => {
    if (props.focusEntity) setTab('entity')
  }, [props.focusEntity])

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
            ['entity', '🏷'],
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
        {tab === 'entity' && (
          <EntityPanel
            campaignId={props.campaignId}
            onOpenFile={props.onOpenFile}
            focusEntityId={props.focusEntity?.id ?? null}
            onChanged={props.onEntitiesChanged}
          />
        )}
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

  const reload = (): void => {
    if (campaignId) window.api.listCanon(campaignId).then(setFacts)
  }
  useEffect(reload, [campaignId])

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
              source: 'manual'
            })
            setDraft('')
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
              {f.session} {f.source && `· ${f.source}`}
            </div>
          </div>
        </div>
      ))}
      {facts.length === 0 && <p className="muted">Zatím žádné fakty.</p>}
    </div>
  )
}

