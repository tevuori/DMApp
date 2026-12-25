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
import type { DiceAnimation } from './DiceRollOverlay'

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
  onDiceRoll: (animation: Omit<DiceAnimation, 'id'>) => void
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
  const [assistantUnread, setAssistantUnread] = useState(0)
  const activeTabRef = useRef(tab)
  const [panelWidth, setPanelWidth] = useState(() => Number(localStorage.getItem('dmapp.rightPanelWidth')) || 348)
  const [tabOrders, setTabOrders] = useState<Partial<Record<TabGroupId, RightTab[]>>>({})
  const [layoutNames, setLayoutNames] = useState<string[]>([])
  const dragTab = useRef<RightTab | null>(null)

  // tab order + layouts persist per campaign in the app_kv table (SQLite) —
  // the panel is central enough that losing the arrangement on restart annoyed
  const kvPrefix = props.campaignId ?? '_'

  useEffect(() => {
    let cancelled = false
    void window.api.kvGet(`rp:order:${kvPrefix}`).then((raw) => {
      if (cancelled || !raw) return
      try {
        const parsed = JSON.parse(raw) as Partial<Record<TabGroupId, RightTab[]>>
        // drop unknown/removed tabs and re-append ones missing from the stored order
        const fixed: Partial<Record<TabGroupId, RightTab[]>> = {}
        for (const group of TAB_GROUPS) {
          const storedOrder = (parsed[group.id] ?? []).filter((t) => group.tabs.includes(t))
          const missing = group.tabs.filter((t) => !storedOrder.includes(t))
          fixed[group.id] = [...storedOrder, ...missing]
        }
        setTabOrders(fixed)
      } catch {
        /* corrupted value — default order */
      }
    })
    void window.api.kvGet(`rp:layouts:${kvPrefix}`).then((raw) => {
      if (cancelled || !raw) return
      try {
        const names = JSON.parse(raw) as string[]
        if (Array.isArray(names)) setLayoutNames(names.filter((n) => typeof n === 'string'))
      } catch {
        /* ignore */
      }
    })
    return () => {
      cancelled = true
    }
  }, [kvPrefix])

  const persistOrder = (orders: Partial<Record<TabGroupId, RightTab[]>>): void => {
    setTabOrders(orders)
    void window.api.kvSet(`rp:order:${kvPrefix}`, JSON.stringify(orders))
  }

  const groups = TAB_GROUPS.map((group) => ({ ...group, tabs: tabOrders[group.id] ?? group.tabs }))

  const onTabDrop = (target: RightTab): void => {
    const dragged = dragTab.current
    dragTab.current = null
    if (!dragged || dragged === target) return
    const group = TAB_GROUPS.find((g) => g.tabs.includes(target))
    if (!group || !group.tabs.includes(dragged)) return
    const current = tabOrders[group.id] ?? group.tabs
    const next = current.filter((t) => t !== dragged)
    next.splice(next.indexOf(target) + 1, 0, dragged)
    persistOrder({ ...tabOrders, [group.id]: next })
  }

  const saveLayout = (): void => {
    const name = prompt('Název layoutu (např. Prep, Session):')?.trim()
    if (!name) return
    void window.api.kvSet(
      `rp:layout:${kvPrefix}:${name}`,
      JSON.stringify({ width: panelWidth, tab, orders: tabOrders })
    )
    const next = [...new Set([...layoutNames, name])]
    setLayoutNames(next)
    void window.api.kvSet(`rp:layouts:${kvPrefix}`, JSON.stringify(next))
  }

  const applyLayout = (name: string): void => {
    void window.api.kvGet(`rp:layout:${kvPrefix}:${name}`).then((raw) => {
      if (!raw) return
      try {
        const layout = JSON.parse(raw) as {
          width?: number
          tab?: RightTab
          orders?: Partial<Record<TabGroupId, RightTab[]>>
        }
        if (layout.width) {
          setPanelWidth(layout.width)
          localStorage.setItem('dmapp.rightPanelWidth', String(layout.width))
        }
        if (layout.orders) persistOrder(layout.orders)
        if (layout.tab) props.onTabChange(layout.tab)
      } catch {
        /* ignore */
      }
    })
  }

  const deleteLayout = (name: string): void => {
    void window.api.kvSet(`rp:layout:${kvPrefix}:${name}`, '')
    const next = layoutNames.filter((n) => n !== name)
    setLayoutNames(next)
    void window.api.kvSet(`rp:layouts:${kvPrefix}`, JSON.stringify(next))
  }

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
  const activeGroup = groups.find((group) => group.tabs.includes(tab)) ?? groups[0]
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
          {groups.map((group) => (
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
                title={`${def.description} — táhni pro změnu pořadí`}
                draggable
                onDragStart={() => (dragTab.current = t)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => onTabDrop(t)}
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
        <div className="panel-layout-row" aria-label="Layouty panelu">
          {layoutNames.map((name) => (
            <span key={name} className="layout-chip">
              <button type="button" className="ghost small-btn" title="Aplikovat layout" onClick={() => applyLayout(name)}>
                {name}
              </button>
              <button
                type="button"
                className="ghost small-btn layout-del"
                title="Smazat layout"
                onClick={() => deleteLayout(name)}
              >
                ✕
              </button>
            </span>
          ))}
          <button type="button" className="ghost small-btn" title="Uložit aktuální uspořádání jako layout" onClick={saveLayout}>
            💾 layout
          </button>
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
          />
        )}
        {tab === 'combat' && (
          <CombatPanel
            campaignId={props.campaignId}
            fileRel={props.fileRel}
            docMeta={props.docMeta}
            docContent={props.docContent}
            onRoll={props.onRoll}
            onDiceRoll={props.onDiceRoll}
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
