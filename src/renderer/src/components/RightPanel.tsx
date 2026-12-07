import { useState } from 'react'
import type { DocMeta } from '../../../shared/types'
import { DicePanel, type RollEntry } from './DicePanel'
import { MonsterPanel } from './MonsterPanel'
import { SessionPanel } from './SessionPanel'
import { ChatPanel } from './ChatPanel'
import { AssetPanel } from './AssetPanel'
import { NpcPanel } from './NpcPanel'
import { LootPanel } from './LootPanel'
import { CombatPanel } from './CombatPanel'
import { CanonPanel } from './CanonPanel'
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
  onOpenFile: (campId: string, rel: string, anchor?: string) => void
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
        {tab === 'canon' && (
            <CanonPanel
              campaignId={props.campaignId}
              fileRel={props.fileRel}
              onOpenFile={props.onOpenFile}
            />
          )}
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
