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
  const [shopOpen, setShopOpen] = useState(false)
  const [shopKind, setShopKind] = useState('obchod se zbraněmi')
  const [shopBusy, setShopBusy] = useState(false)
  const [shopResult, setShopResult] = useState('')
  const [shopErr, setShopErr] = useState('')

  const generateShop = async (): Promise<void> => {
    if (!campaignId || shopBusy) return
    setShopBusy(true)
    setShopErr('')
    setShopResult('')
    try {
      const res = await window.api.llmChat([
        {
          role: 'system',
          content:
            'Jsi generátor obchodů pro českou D&D kampaň. Odpovídej markdown tabulkou ' +
            '| Předmět | Cena | Poznámka | s 6–10 řádky zboží věcně laděnými podle ' +
            'typu obchodu. Před tabulku dej jednovětný popis krámku (jméno majitele, ' +
            'vibe). Ceny v gp/zl.'
        },
        {
          role: 'user',
          content: `Vytvoř inventář pro: ${shopKind.trim() || 'všeobecný obchod'}. Kampaň: ${campaignId}.`
        }
      ])
      if (!res.ok) {
        setShopErr(res.error ?? 'LLM požadavek selhal.')
        return
      }
      setShopResult(res.content.trim())
    } catch (e) {
      setShopErr(e instanceof Error ? e.message : String(e))
    } finally {
      setShopBusy(false)
    }
  }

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

      <h4 className="panel-h">
        <button className="ghost small-btn" onClick={() => setShopOpen(!shopOpen)}>
          {shopOpen ? '▾' : '▸'} 🏪 Generátor obchodu
        </button>
      </h4>
      {shopOpen && (
        <div className="shop-gen">
          <div className="shop-gen-form">
            <input
              placeholder="typ obchodu (kovář, alchymistka, bazar…)"
              value={shopKind}
              onChange={(e) => setShopKind(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void generateShop()}
            />
            <button className="small-btn" disabled={shopBusy} onClick={() => void generateShop()}>
              {shopBusy ? '…' : 'Generovat'}
            </button>
          </div>
          {shopErr && <p className="error small">⚠ {shopErr}</p>}
          {shopResult && (
            <>
              <pre className="shop-gen-result">{shopResult}</pre>
              <button
                className="ghost small-btn"
                onClick={() => void navigator.clipboard.writeText(shopResult)}
              >
                📋 Kopírovat markdown
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
