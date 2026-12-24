import { useEffect, useRef, useState } from 'react'
import type { PcItem, PlayerCharacter, PartySnapshot } from '../../../shared/types'
import { ATTUNEMENT_LIMIT, canAttune, parsePcConditions, passiveScore } from '../../../shared/partyMath'
import { parsePcSheetData } from '../../../shared/pcSheet'
import { parsePcCustomFields, withPcCustomFields } from '../lib/pcCustomFields'

const CONDITION_SUGGESTIONS = [
  'otupělá',
  'ochrnutá',
  'otrávená',
  'vyčerpání',
  'zaslepená',
  'ohlušená',
  'zkamenělá',
  'bezvědomí',
  'zranění'
]

function blankPc(campaign: string): Omit<PlayerCharacter, 'id'> {
  return {
    campaign,
    name: '',
    player: '',
    className: '',
    level: 1,
    ac: 10,
    maxHp: 10,
    hp: 10,
    dexMod: 0,
    dataJson: '{}',
    percBonus: 0,
    insBonus: 0,
    invBonus: 0,
    languages: '',
    conditions: '[]',
    notes: ''
  }
}

export function PartyPanel({
  campaignId,
  onCampaignImported
}: {
  campaignId: string | null
  onCampaignImported?: (campaignId: string) => void
}): React.JSX.Element {
  const [pcs, setPcs] = useState<PlayerCharacter[]>([])
  const [snapshot, setSnapshot] = useState<PartySnapshot | null>(null)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState<Omit<PlayerCharacter, 'id'> | null>(null)
  const [editId, setEditId] = useState<number | null>(null)
  const [backupMessage, setBackupMessage] = useState('')
  const importInput = useRef<HTMLInputElement>(null)

  const reload = (): void => {
    if (!campaignId) return
    window.api.listPcs(campaignId).then(setPcs)
    window.api.getPartySnapshot(campaignId).then(setSnapshot)
  }
  useEffect(reload, [campaignId])

  if (!campaignId) return <p className="muted">Vyber kampaň.</p>

  const startAdd = (): void => {
    setDraft(blankPc(campaignId))
    setEditId(null)
    setAdding(true)
  }

  const startEdit = (pc: PlayerCharacter): void => {
    const { id: _id, ...rest } = pc
    setDraft(rest)
    setEditId(pc.id)
    setAdding(true)
  }

  const saveDraft = async (): Promise<void> => {
    if (!draft || !draft.name.trim()) return
    const payload = { ...draft, hp: Math.min(draft.hp, draft.maxHp) }
    if (editId !== null) {
      await window.api.updatePc(editId, payload)
    } else {
      await window.api.addPc(payload)
    }
    setAdding(false)
    setDraft(null)
    setEditId(null)
    reload()
  }

  const exportBackup = async (): Promise<void> => {
    if (!campaignId) return
    try {
      const backup = await window.api.exportPartyBundle(campaignId)
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
      )
      const link = document.createElement('a')
      link.href = url
      link.download = `dmapp-druzina-${campaignId.replace(/[^a-z0-9._-]/gi, '-') || 'kampaň'}.json`
      link.click()
      URL.revokeObjectURL(url)
      setBackupMessage(`Exportováno ${backup.characters.length} postav.`)
    } catch (err) {
      setBackupMessage(`Export selhal: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const importBackup = async (file: File): Promise<void> => {
    if (!campaignId) return
    try {
      const backup: unknown = JSON.parse(await file.text())
      const result = await window.api.importPartyBundle(campaignId, backup)
      if (!result.ok) {
        setBackupMessage(`Import selhal: ${result.error}`)
        return
      }
      setBackupMessage(`Importováno ${result.count} postav.`)
      reload()
    } catch (err) {
      setBackupMessage(`Import selhal: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const exportCampaign = async (): Promise<void> => {
    if (!campaignId) return
    try {
      const result = await window.api.exportCampaignBundle(campaignId)
      if (result.cancelled) return
      if (!result.ok) throw new Error('Zálohu se nepodařilo uložit.')
      const name = result.filePath?.split(/[\\/]/).pop() ?? 'soubor'
      setBackupMessage(`Kampaň exportována do ${name} (${result.fileCount ?? 0} souborů).`)
    } catch (err) {
      setBackupMessage(`Export kampaně selhal: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const importCampaign = async (): Promise<void> => {
    try {
      const result = await window.api.importCampaignBundle()
      if (result.cancelled) return
      if (!result.ok || !result.campaignId) throw new Error('Zálohu kampaně se nepodařilo importovat.')
      setBackupMessage(`Importována kampaň „${result.name ?? result.campaignId}“.`)
      onCampaignImported?.(result.campaignId)
    } catch (err) {
      setBackupMessage(`Import kampaně selhal: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const num = (v: string, fallback: number): number => {
    const n = parseInt(v, 10)
    return Number.isFinite(n) ? n : fallback
  }

  return (
    <div className="party-panel">
      {snapshot && snapshot.count > 0 && (
        <div className="party-summary muted small">
          {snapshot.count} postav · ø level {snapshot.averageLevel} · XP rozpočet:{' '}
          {snapshot.xpBudget.easy}/{snapshot.xpBudget.medium}/{snapshot.xpBudget.hard}/
          {snapshot.xpBudget.deadly}
          <span className="muted"> (lehká/střední/těžká/smrtelná)</span>
        </div>
      )}

      {!adding && (
        <div className="party-toolbar">
          <button className="small-btn" onClick={startAdd}>
            + Nová postava
          </button>
          <button className="small-btn ghost" onClick={() => void exportBackup()}>
            Export družiny
          </button>
          <button className="small-btn ghost" onClick={() => importInput.current?.click()}>
            Import družiny
          </button>
          <button
            className="small-btn ghost"
            title="Zahrnuje soubory kampaně a session historii včetně přepisů; limit 100 MB"
            onClick={() => void exportCampaign()}
          >
            Export kampaně
          </button>
          <button
            className="small-btn ghost"
            title="Import vytvoří novou kampaň; nepřepíše žádná stávající data"
            onClick={() => void importCampaign()}
          >
            Import kampaně
          </button>
          <input
            ref={importInput}
            className="visually-hidden"
            type="file"
            accept="application/json,.json"
            aria-label="Vybrat zálohu družiny"
            onChange={(event) => {
              const input = event.currentTarget
              const file = input.files?.[0]
              if (file) void importBackup(file)
              input.value = ''
            }}
          />
        </div>
      )}
      {backupMessage && <p className="muted small" role="status">{backupMessage}</p>}

      {adding && draft && (
        <div className="pc-form">
          <div className="pc-form-row">
            <input
              placeholder="Jméno postavy *"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
            <input
              placeholder="Hráč"
              value={draft.player}
              onChange={(e) => setDraft({ ...draft, player: e.target.value })}
            />
          </div>
          <div className="pc-form-row">
            <input
              placeholder="Povolání (např. klerik)"
              value={draft.className}
              onChange={(e) => setDraft({ ...draft, className: e.target.value })}
            />
            <label className="pc-num">
              lvl
              <input
                type="number"
                min={1}
                max={20}
                value={draft.level}
                onChange={(e) => setDraft({ ...draft, level: num(e.target.value, 1) })}
              />
            </label>
            <label className="pc-num">
              AC
              <input
                type="number"
                value={draft.ac}
                onChange={(e) => setDraft({ ...draft, ac: num(e.target.value, 10) })}
              />
            </label>
            <label className="pc-num">
              max HP
              <input
                type="number"
                min={1}
                value={draft.maxHp}
                onChange={(e) => {
                  const maxHp = Math.max(1, num(e.target.value, 1))
                  setDraft({ ...draft, maxHp, hp: Math.min(draft.hp, maxHp) })
                }}
              />
            </label>
            <label className="pc-num">
              HP
              <input
                type="number"
                value={draft.hp}
                onChange={(e) => setDraft({ ...draft, hp: num(e.target.value, 0) })}
              />
            </label>
            <label className="pc-num" title="DEX modifikátor pro iniciativu">
              DEX
              <input
                type="number"
                value={draft.dexMod}
                onChange={(e) => setDraft({ ...draft, dexMod: num(e.target.value, 0) })}
              />
            </label>
          </div>
          <div className="pc-form-row">
            <label className="pc-num" title="Bonus dovednosti Vnímání — pasivní hodnota = 10 + bonus">
              Vnímání +
              <input
                type="number"
                value={draft.percBonus}
                onChange={(e) => setDraft({ ...draft, percBonus: num(e.target.value, 0) })}
              />
            </label>
            <label className="pc-num" title="Bonus dovednosti Vhled">
              Vhled +
              <input
                type="number"
                value={draft.insBonus}
                onChange={(e) => setDraft({ ...draft, insBonus: num(e.target.value, 0) })}
              />
            </label>
            <label className="pc-num" title="Bonus dovednosti Pátrání">
              Pátrání +
              <input
                type="number"
                value={draft.invBonus}
                onChange={(e) => setDraft({ ...draft, invBonus: num(e.target.value, 0) })}
              />
            </label>
          </div>
          <input
            placeholder="Jazyky (čárkou oddělené)"
            value={draft.languages}
            onChange={(e) => setDraft({ ...draft, languages: e.target.value })}
          />
          <input
            placeholder="Poznámky"
            value={draft.notes}
            onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
          />
          <div className="pc-form-actions">
            <button onClick={() => void saveDraft()} disabled={!draft.name.trim()}>
              {editId !== null ? 'Uložit změny' : 'Přidat postavu'}
            </button>
            <button
              className="ghost"
              onClick={() => {
                setAdding(false)
                setDraft(null)
                setEditId(null)
              }}
            >
              Zrušit
            </button>
          </div>
        </div>
      )}

      {pcs.map((pc) => (
        <PcCard key={pc.id} pc={pc} onChanged={reload} onEdit={() => startEdit(pc)} />
      ))}
      {pcs.length === 0 && !adding && (
        <p className="muted">Zatím žádné postavy — přidej družinu.</p>
      )}
    </div>
  )
}

function PcCard({
  pc,
  onChanged,
  onEdit
}: {
  pc: PlayerCharacter
  onChanged: () => void
  onEdit: () => void
}): React.JSX.Element {
  const [items, setItems] = useState<PcItem[]>([])
  const [open, setOpen] = useState(false)
  const [dmg, setDmg] = useState('')
  const [condDraft, setCondDraft] = useState('')
  const [itemDraft, setItemDraft] = useState('')
  const [itemNote, setItemNote] = useState('')
  const [attuneError, setAttuneError] = useState('')
  const [customFields, setCustomFields] = useState(() => parsePcCustomFields(pc.dataJson))
  const [customFieldError, setCustomFieldError] = useState('')

  const reloadItems = (): void => {
    window.api.listPcItems(pc.id).then(setItems)
  }
  useEffect(reloadItems, [pc.id])
  useEffect(() => setCustomFields(parsePcCustomFields(pc.dataJson)), [pc.dataJson])

  const conditions = parsePcConditions(pc.conditions)
  const sheetAttacks = parsePcSheetData(pc.dataJson).attacks
  const dexMod = Number.isFinite(pc.dexMod) ? pc.dexMod : 0
  const attunedCount = items.filter((i) => i.attuned).length
  const hpPct = pc.maxHp > 0 ? Math.round((pc.hp / pc.maxHp) * 100) : 0

  const applyDamage = async (): Promise<void> => {
    const n = parseInt(dmg, 10)
    if (!Number.isFinite(n) || n === 0) return
    if (n > 0) await window.api.damagePc(pc.id, n)
    else await window.api.healPc(pc.id, -n)
    setDmg('')
    onChanged()
  }

  const addCondition = async (name: string): Promise<void> => {
    if (!name.trim()) return
    await window.api.addPcCondition(pc.id, name.trim())
    setCondDraft('')
    onChanged()
  }

  const saveCustomFields = async (): Promise<void> => {
    const dataJson = withPcCustomFields(pc.dataJson, customFields)
    if (!dataJson) {
      setCustomFieldError('Importovaný sheet obsahuje neplatný JSON; data nebyla změněna.')
      return
    }
    await window.api.updatePc(pc.id, { dataJson })
    setCustomFieldError('')
    onChanged()
  }

  return (
    <div className={`pc-card ${pc.hp === 0 ? 'pc-down' : ''}`}>
      <div className="pc-head" onClick={() => setOpen(!open)}>
        <strong>{pc.name}</strong>
        <span className="muted small">
          {pc.className && `${pc.className} `}
          {pc.level}
          {pc.player && ` · ${pc.player}`}
        </span>
        <span className="pc-ac" title="AC">
          🛡 {pc.ac}
        </span>
        <span className="pc-passive" title="DEX modifikátor pro iniciativu">
          DEX {dexMod >= 0 ? `+${dexMod}` : dexMod}
        </span>
        <span className="pc-passive" title="Pasivní Vnímání / Vhled / Pátrání">
          👁 {passiveScore(pc.percBonus)} · 🧠 {passiveScore(pc.insBonus)} · 🔍{' '}
          {passiveScore(pc.invBonus)}
        </span>
        <span className="pc-caret">{open ? '▾' : '▸'}</span>
      </div>

      <div className="pc-hp-row">
        <div className="hpbar pc-hpbar" title={`HP ${pc.hp}/${pc.maxHp}`}>
          <div
            className={`hpbar-fill ${hpPct <= 25 ? 'low' : ''}`}
            style={{ width: `${hpPct}%` }}
          />
          <span className="hpbar-label">
            {pc.hp}/{pc.maxHp}
          </span>
        </div>
        <input
          className="pc-dmg-input"
          placeholder="±HP"
          value={dmg}
          onChange={(e) => setDmg(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && applyDamage()}
          title="poškození (kladné) nebo léčení (záporné), Enter"
        />
        <button className="small-btn" onClick={applyDamage} disabled={!dmg.trim()}>
          ✔
        </button>
      </div>

      {conditions.length > 0 && (
        <div className="pc-conds">
          {conditions.map((c) => (
            <span key={c} className="cond-chip">
              {c}
              <button
                className="ghost cond-x"
                title="Odebrat stav"
                onClick={async () => {
                  await window.api.removePcCondition(pc.id, c)
                  onChanged()
                }}
              >
                ✕
              </button>
            </span>
          ))}
        </div>
      )}

      {open && (
        <div className="pc-detail">
          <div className="pc-cond-add">
            <input
              placeholder="přidat stav / zranění…"
              list={`cond-sugg-${pc.id}`}
              value={condDraft}
              onChange={(e) => setCondDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addCondition(condDraft)}
            />
            <datalist id={`cond-sugg-${pc.id}`}>
              {CONDITION_SUGGESTIONS.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
            <button className="small-btn" onClick={() => addCondition(condDraft)} disabled={!condDraft.trim()}>
              +
            </button>
          </div>

          {pc.languages && <div className="muted small">Jazyky: {pc.languages}</div>}
          {pc.notes && <div className="muted small">📝 {pc.notes}</div>}
          <section className="pc-custom-fields" aria-label={`Vlastní atributy: ${pc.name}`}>
            <div className="pc-custom-fields-head">
              <h5 className="pc-items-h">Vlastní atributy</h5>
              <button
                type="button"
                className="small-btn ghost"
                onClick={() => setCustomFields((fields) => [...fields, { name: '', value: '' }])}
                disabled={customFields.length >= 40}
              >
                + Přidat
              </button>
            </div>
            {customFields.map((field, index) => (
              <div className="pc-custom-field-row" key={`custom-${index}`}>
                <input
                  aria-label={`Název vlastního atributu ${index + 1}`}
                  placeholder="Atribut"
                  maxLength={80}
                  value={field.name}
                  onChange={(event) =>
                    setCustomFields((fields) =>
                      fields.map((item, itemIndex) =>
                        itemIndex === index ? { ...item, name: event.target.value } : item
                      )
                    )
                  }
                />
                <input
                  aria-label={`Hodnota vlastního atributu ${index + 1}`}
                  placeholder="Hodnota"
                  maxLength={500}
                  value={field.value}
                  onChange={(event) =>
                    setCustomFields((fields) =>
                      fields.map((item, itemIndex) =>
                        itemIndex === index ? { ...item, value: event.target.value } : item
                      )
                    )
                  }
                />
                <button
                  type="button"
                  className="ghost small-btn"
                  aria-label={`Odebrat atribut ${field.name || index + 1}`}
                  onClick={() => setCustomFields((fields) => fields.filter((_, itemIndex) => itemIndex !== index))}
                >
                  ×
                </button>
              </div>
            ))}
            {customFieldError && <p className="error small">{customFieldError}</p>}
            <button type="button" className="small-btn" onClick={() => void saveCustomFields()}>
              Uložit atributy
            </button>
          </section>
          {sheetAttacks.length > 0 && (
            <div className="pc-attacks">
              <h5 className="pc-items-h">Útoky ze sheetu</h5>
              {sheetAttacks.slice(0, 5).map((attack, index) => (
                <div key={`${attack.name}-${index}`} className="pc-attack-row" title={attack.notes || undefined}>
                  <strong>{attack.name}</strong>
                  <span>
                    {attack.toHit !== undefined ? `zásah ${attack.toHit >= 0 ? '+' : ''}${attack.toHit}` : 'bez hodu na zásah'}
                    {attack.damageText ? ` · ${attack.damageText}` : ''}
                  </span>
                </div>
              ))}
              {sheetAttacks.length > 5 && (
                <div className="muted small">…a další {sheetAttacks.length - 5} v importovaném sheetu</div>
              )}
            </div>
          )}

          <h5 className="pc-items-h">
            Inventář{' '}
            <span className="muted small">
              attunement {attunedCount}/{ATTUNEMENT_LIMIT}
            </span>
          </h5>
          {items.map((it) => (
            <div key={it.id} className="pc-item-row">
              <button
                className={`attune-toggle ${it.attuned ? 'on' : ''}`}
                title={
                  it.attuned
                    ? 'Zrušit attunement'
                    : canAttune(attunedCount)
                      ? 'Attunovat (max 3)'
                      : 'Limit 3 attunovaných předmětů je plný'
                }
                onClick={async () => {
                  const ok = await window.api.setPcItemAttuned(it.id, !it.attuned)
                  setAttuneError(ok || it.attuned ? '' : 'Limit 3 attunovaných předmětů — nejdřív jeden zruš.')
                  reloadItems()
                }}
              >
                {it.attuned ? '◆' : '◇'}
              </button>
              <span className={it.attuned ? 'attuned' : ''}>{it.item}</span>
              {it.note && <span className="muted small">{it.note}</span>}
              <button
                className="ghost small-btn npc-del"
                title="Smazat předmět"
                onClick={async () => {
                  await window.api.deletePcItem(it.id)
                  reloadItems()
                }}
              >
                ✕
              </button>
            </div>
          ))}
          {attuneError && <p className="error small">⚠ {attuneError}</p>}
          <div className="pc-item-add">
            <input
              placeholder="nový předmět…"
              value={itemDraft}
              onChange={(e) => setItemDraft(e.target.value)}
            />
            <input
              placeholder="pozn."
              value={itemNote}
              onChange={(e) => setItemNote(e.target.value)}
              onKeyDown={async (e) => {
                if (e.key !== 'Enter' || !itemDraft.trim()) return
                await window.api.addPcItem(pc.id, itemDraft.trim(), itemNote.trim(), false)
                setItemDraft('')
                setItemNote('')
                reloadItems()
              }}
            />
            <button
              className="small-btn"
              disabled={!itemDraft.trim()}
              onClick={async () => {
                await window.api.addPcItem(pc.id, itemDraft.trim(), itemNote.trim(), false)
                setItemDraft('')
                setItemNote('')
                reloadItems()
              }}
            >
              +
            </button>
          </div>

          <div className="pc-actions">
            <button className="small-btn" onClick={onEdit}>
              ✎ Upravit
            </button>
            <button
              className="danger small-btn"
              onClick={async () => {
                if (!confirm(`Opravdu smazat postavu ${pc.name}?`)) return
                await window.api.deletePc(pc.id)
                onChanged()
              }}
            >
              Smazat
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
