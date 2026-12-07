import { useEffect } from 'react'
import type { DocMeta } from '../../../shared/types'
import { DicePanel, type RollEntry } from './DicePanel'
import { MonsterPanel } from './MonsterPanel'
import { SessionPanel } from './SessionPanel'
import { ChatPanel } from './ChatPanel'
import { AssetPanel } from './AssetPanel'
import { NpcPanel } from './NpcPanel'
import { EntityPanel } from './EntityPanel'
import { LootPanel } from './LootPanel'
import { CombatPanel } from './CombatPanel'
import { CanonPanel } from './CanonPanel'
import { PartyPanel } from './PartyPanel'
import { EncounterPanel } from './EncounterPanel'
import { AudioPanel } from './AudioPanel'

export type RightTab = 'session' | 'combat' | 'encounter' | 'dice' | 'monster' | 'npc' | 'party' | 'entity' | 'canon' | 'loot' | 'assets' | 'audio' | 'chat'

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
  activeTab: RightTab
  onTabChange: (tab: RightTab) => void
  /** entity to focus in the entity tab (klik na highlight), s timestamp pro re-focus */
  focusEntity?: { id: number; ts: number } | null
  /** entities changed in the panel → App reloads highlight data */
  onEntitiesChanged?: () => void
}

export function RightPanel(props: Props): React.JSX.Element {
  const tab = props.activeTab

  // klik na zvýrazněnou entitu v dokumentu → přepni na entity tab
  useEffect(() => {
    if (props.focusEntity) props.onTabChange('entity')
  }, [props.focusEntity, props])
  return (
    <aside className="right-panel">
      <div className="tab-bar">
        {(
          [
            ['session', '⏱'],
            ['combat', '⚔'],
            ['encounter', '⚖'],
            ['dice', '🎲'],
            ['monster', '👹'],
            ['npc', '👤'],
            ['party', '🧝'],
            ['entity', '🏷'],
            ['canon', '📜'],
            ['loot', '🎒'],
            ['assets', '🖼'],
            ['audio', '🎵'],
            ['chat', '✨']
          ] as [RightTab, string][]
        ).map(([t, icon]) => (
          <button key={t} className={tab === t ? 'active' : ''} onClick={() => props.onTabChange(t)} title={t}>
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
        {tab === 'encounter' && (
          <EncounterPanel
            campaignId={props.campaignId}
            fileRel={props.fileRel}
            docMeta={props.docMeta}
            docContent={props.docContent}
          />
        )}
        {tab === 'dice' && (
          <DicePanel campaignId={props.campaignId} rolls={props.rolls} onRoll={props.onRoll} onClear={props.onClearRolls} />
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
        {tab === 'entity' && (
          <EntityPanel
            campaignId={props.campaignId}
            onOpenFile={props.onOpenFile}
            focusEntityId={props.focusEntity?.id ?? null}
            onChanged={props.onEntitiesChanged}
          />
        )}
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
        {tab === 'audio' && (
          <AudioPanel campaignId={props.campaignId} docContent={props.docContent} />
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
