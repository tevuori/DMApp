import { useEffect, useRef, useState } from 'react'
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
import { AssistantPanel } from './AssistantPanel'
import { DrPanel } from './DrPanel'

export type RightTab = 'session' | 'combat' | 'encounter' | 'dice' | 'dr' | 'monster' | 'npc' | 'party' | 'entity' | 'canon' | 'loot' | 'assets' | 'audio' | 'chat' | 'assistant'

type TabGroupId = 'table' | 'characters' | 'campaign' | 'media'

interface TabDef {
  label: string
  description: string
}

const TAB_DEFS: Record<RightTab, TabDef> = {
  session: { label: 'Session', description: 'timer, checklist a live log' },
  combat: { label: 'Boj', description: 'iniciativa, HP a akce' },
  encounter: { label: 'Obtížnost', description: 'obtížnost a varianty encounterů' },
  dice: { label: 'Kostky', description: 'hody, makra a historie' },
  dr: { label: 'DR mapy', description: 'Dungeon Revealer mapy, tokeny, fog a handouty' },
  monster: { label: 'Monstra', description: 'statblocky a import monster' },
  npc: { label: 'NPC', description: 'postavy, vztahy a poznámky' },
  party: { label: 'Družina', description: 'hráčské postavy, HP a inventář' },
  entity: { label: 'Entity', description: 'místa, frakce, artefakty a zmínky' },
  canon: { label: 'Kanon', description: 'fakty, návrhy a timeline změn' },
  loot: { label: 'Loot', description: 'předměty, držitelé a stavy' },
  assets: { label: 'Assety', description: 'obrázky, prompty a stav inventáře' },
  audio: { label: 'Audio', description: 'soundtracky a lokální ambient' },
  chat: { label: 'AI chat', description: 'asistent s kontextem dokumentu' },
  assistant: { label: 'AI ucho', description: 'živý transcript hry — jen pro DM' }
}

const TAB_GROUPS: { id: TabGroupId; label: string; tabs: RightTab[] }[] = [
  { id: 'table', label: 'Stůl', tabs: ['session', 'combat', 'encounter', 'dice', 'dr', 'assistant'] },
  { id: 'characters', label: 'Postavy', tabs: ['party', 'npc', 'monster'] },
  { id: 'campaign', label: 'Kampaň', tabs: ['entity', 'canon', 'loot'] },
  { id: 'media', label: 'Média/AI', tabs: ['assets', 'audio', 'chat'] }
]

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
  onShowPlayer: (title: string, showParty: boolean) => void
  onCurtainPlayer: () => void
  /** entity to focus in the entity tab (klik na highlight), s timestamp pro re-focus */
  focusEntity?: { id: number; ts: number } | null
  /** entities changed in the panel → App reloads highlight data */
  onEntitiesChanged?: () => void
  onCampaignImported?: (campaignId: string) => void
}

export function RightPanel(props: Props): React.JSX.Element {
  const tab = props.activeTab
  const [assistantUnread, setAssistantUnread] = useState(0)
  const activeTabRef = useRef(tab)
  const [panelWidth, setPanelWidth] = useState(() => Number(localStorage.getItem('dmapp.rightPanelWidth')) || 348)

  useEffect(() => {
    activeTabRef.current = tab
    if (tab === 'assistant') setAssistantUnread(0)
  }, [tab])

  useEffect(() => {
    setAssistantUnread(0)
  }, [props.campaignId])

  // Hint-created is emitted in main at the insertion point for both manual and
  // autonomous hints. The badge is intentionally lightweight — opening AI ucho
  // is the read acknowledgement, no extra DB schema or modal workflow.
  useEffect(() => {
    return window.api.onAssistantHintCreated((hint) => {
      if (props.campaignId && hint.campaign !== props.campaignId) return
      if (activeTabRef.current !== 'assistant') {
        setAssistantUnread((count) => count + 1)
      }
    })
  }, [props.campaignId])
  const beginResize = (event: React.MouseEvent): void => {
    event.preventDefault()
    const move = (e: MouseEvent): void => {
      const width = Math.max(300, Math.min(720, window.innerWidth - e.clientX))
      setPanelWidth(width)
      localStorage.setItem('dmapp.rightPanelWidth', String(width))
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  // klik na zvýrazněnou entitu v dokumentu → přepni na entity tab
  useEffect(() => {
    if (props.focusEntity) props.onTabChange('entity')
  }, [props.focusEntity, props.onTabChange])
  const activeGroup = TAB_GROUPS.find((group) => group.tabs.includes(tab)) ?? TAB_GROUPS[0]
  const [lastTabs, setLastTabs] = useState<Partial<Record<TabGroupId, RightTab>>>({})

  useEffect(() => {
    setLastTabs((prev) =>
      prev[activeGroup.id] === tab ? prev : { ...prev, [activeGroup.id]: tab }
    )
  }, [activeGroup.id, tab])

  return (
    <aside className="right-panel" style={{ width: panelWidth, minWidth: panelWidth }}>
      <div className="panel-resize-handle" onMouseDown={beginResize} title="Táhni pro změnu šířky panelu" />
      <nav className="panel-nav" aria-label="Herní nástroje">
        <div className="panel-group-row" aria-label="Skupiny nástrojů">
          {TAB_GROUPS.map((group) => (
            <button
              key={group.id}
              type="button"
              className={`panel-group ${group.id === activeGroup.id ? 'active' : ''}`}
              onClick={() => props.onTabChange(lastTabs[group.id] ?? group.tabs[0])}
              title={group.tabs.map((t) => TAB_DEFS[t].label).join(' · ')}
            >
              <span>{group.label}</span>
              {group.id === 'table' && activeGroup.id !== 'table' && assistantUnread > 0 && (
                <span className="tab-unread-badge" aria-label={`${assistantUnread} nových AI hintů`}>
                  {assistantUnread}
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="panel-tab-row" role="tablist" aria-label={`Nástroje: ${activeGroup.label}`}>
          {activeGroup.tabs.map((t) => {
            const def = TAB_DEFS[t]
            return (
              <button
                key={t}
                id={`right-tab-${t}`}
                type="button"
                role="tab"
                aria-selected={tab === t}
                aria-controls="right-tabpanel"
                className={`panel-tab ${tab === t ? 'active' : ''}`}
                onClick={() => props.onTabChange(t)}
                title={def.description}
              >
                <span>{def.label}</span>
                {t === 'assistant' && assistantUnread > 0 && (
                  <span className="tab-unread-badge" aria-label={`${assistantUnread} nových AI hintů`}>
                    {assistantUnread}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </nav>
      <div className="tab-content" id="right-tabpanel" role="tabpanel" aria-labelledby={`right-tab-${tab}`}>
        {tab === 'session' && (
          <SessionPanel
            campaignId={props.campaignId}
            fileRel={props.fileRel}
            docMeta={props.docMeta}
            docContent={props.docContent}
            llmReady={props.llmReady}
            onOpenSettings={props.onOpenSettings}
            onShowPlayer={props.onShowPlayer}
            onCurtainPlayer={props.onCurtainPlayer}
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
        {tab === 'dr' && <DrPanel campaignId={props.campaignId} docContent={props.docContent} />}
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
        {tab === 'party' && (
          <PartyPanel campaignId={props.campaignId} onCampaignImported={props.onCampaignImported} />
        )}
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
        {tab === 'assistant' && <AssistantPanel campaignId={props.campaignId} fileRel={props.fileRel} />}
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
