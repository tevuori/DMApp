import { useEffect, useState } from 'react'
import type { LootItem } from '../../../shared/types'

const STATUS_LABEL: Record<LootItem['status'], string> = {
  held: 'nese se',
  spent: 'utraceno',
  sold: 'prodáno',
  lost: 'ztraceno'
}

export function LootPanel({ campaignId }: { campaignId: string | null }): React.JSX.Element {
  const [items, setItems] = useState<LootItem[]>([])
  const [item, setItem] = useState('')
  const [holder, setHolder] = useState('')
  const [note, setNote] = useState('')
  const [showDone, setShowDone] = useState(false)
  const [pcs, setPcs] = useState<string[]>([])

  const reload = (): void => {
    if (campaignId) window.api.listLoot(campaignId).then(setItems)
  }
  useEffect(reload, [campaignId])
  useEffect(() => {
    if (campaignId) window.api.listPcs(campaignId).then((list) => setPcs(list.map((p) => p.name)))
  }, [campaignId])

  if (!campaignId) return <p className="muted">Vyber kampaň.</p>

  const add = async (): Promise<void> => {
    if (!item.trim()) return
    await window.api.addLoot({
      campaign: campaignId,
      item: item.trim(),
      holder: holder.trim(),
      session: '',
      note: note.trim(),
      status: 'held'
    })
    setItem('')
    setNote('')
    reload()
  }

  const held = items.filter((i) => i.status === 'held')
  const done = items.filter((i) => i.status !== 'held')

  const row = (l: LootItem): React.JSX.Element => (
    <div key={l.id} className={`loot-row s-${l.status}`}>
      <div className="loot-main">
        <strong>{l.item}</strong>
        <span className="loot-meta muted small">
          {l.holder && <em className="loot-holder">{l.holder}</em>}
          {l.session && ` · ${l.session}`}
          {l.note && ` · ${l.note}`}
        </span>
      </div>
      <select
        value={l.status}
        title="Stav"
        onChange={async (e) => {
          await window.api.setLootStatus(l.id, e.target.value as LootItem['status'])
          reload()
        }}
      >
        {(Object.keys(STATUS_LABEL) as LootItem['status'][]).map((s) => (
          <option key={s} value={s}>
            {STATUS_LABEL[s]}
          </option>
        ))}
      </select>
      <button
        className="ghost small-btn npc-del"
        title="Smazat"
        onClick={async () => {
          await window.api.deleteLoot(l.id)
          reload()
        }}
      >
        ✕
      </button>
    </div>
  )

  return (
    <div className="loot-panel">
      <div className="loot-add">
        <input placeholder="Předmět…" value={item} onChange={(e) => setItem(e.target.value)} />
        <input
          placeholder="nese (PC / party)"
          list="loot-holder-pcs"
          value={holder}
          onChange={(e) => setHolder(e.target.value)}
          className="loot-holder-input"
        />
        <datalist id="loot-holder-pcs">
          <option value="party" />
          {pcs.map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>
        <input
          placeholder="pozn. (cena, zdroj…)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()}
        />
        <button onClick={add} disabled={!item.trim()}>
          +
        </button>
      </div>

      {held.map(row)}
      {held.length === 0 && <p className="muted">Žádný loot — přidej první položku.</p>}

      {done.length > 0 && (
        <>
          <h4 className="panel-h">
            <button className="ghost small-btn" onClick={() => setShowDone(!showDone)}>
              {showDone ? '▾' : '▸'} Uzavřené ({done.length})
            </button>
          </h4>
          {showDone && done.map(row)}
        </>
      )}
    </div>
  )
}
