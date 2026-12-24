import { useEffect, useState } from 'react'
import type { EntityType, EntityWithAliases, LoreHit } from '../../../shared/types'

interface Props {
  campaignId: string | null
  onOpenFile: (campId: string, rel: string) => void
  /** external request to focus an entity (klik na highlight v dokumentu) */
  focusEntityId?: number | null
  /** bump to reload the list */
  refreshKey?: number
  onChanged?: () => void
}

const TYPE_META: [EntityType, string, string][] = [
  ['npc', '👤', 'NPC'],
  ['place', '📍', 'Místa'],
  ['faction', '⚑', 'Frakce'],
  ['artifact', '🗝', 'Artefakty'],
  ['custom', '✦', 'Vlastní typy']
]

const TYPE_LABEL: Record<EntityType, string> = {
  npc: 'NPC',
  place: 'místo',
  faction: 'frakce',
  artifact: 'artefakt',
  custom: 'vlastní typ'
}

export function EntityPanel({
  campaignId,
  onOpenFile,
  focusEntityId,
  refreshKey,
  onChanged
}: Props): React.JSX.Element {
  const [entities, setEntities] = useState<EntityWithAliases[]>([])
  const [selId, setSelId] = useState<number | null>(null)
  const [newName, setNewName] = useState('')
  const [newType, setNewType] = useState<EntityType>('place')
  const [customType, setCustomType] = useState('')

  const reload = (): void => {
    if (!campaignId) return
    window.api.listEntities(campaignId).then(setEntities)
    onChanged?.()
  }

  useEffect(reload, [campaignId, refreshKey])

  useEffect(() => {
    if (focusEntityId) setSelId(focusEntityId)
  }, [focusEntityId])

  if (!campaignId) return <p className="muted">Vyber kampaň.</p>

  const selected = entities.find((e) => e.id === selId) ?? null
  if (selected) {
    return (
      <EntityDetail
        entity={selected}
        campaignId={campaignId}
        onBack={() => setSelId(null)}
        onChanged={reload}
        onOpenFile={onOpenFile}
      />
    )
  }

  return (
    <div className="entity-panel">
      <div className="entity-add">
        <input
          placeholder="Nová entita…"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={async (e) => {
            if (
              e.key === 'Enter' &&
              newName.trim() &&
              (newType !== 'custom' || customType.trim())
            ) {
              await window.api.upsertEntity({
                campaign: campaignId,
                type: newType,
                name: newName.trim(),
                role: '',
                status: '',
                notes: '',
                custom_type: newType === 'custom' ? customType.trim() : ''
              })
              setNewName('')
              reload()
            }
          }}
        />
        <select value={newType} onChange={(e) => setNewType(e.target.value as EntityType)}>
          {TYPE_META.map(([t, , label]) => (
            <option key={t} value={t}>
              {label}
            </option>
          ))}
        </select>
        {newType === 'custom' && (
          <input
            aria-label="Název vlastního typu entity"
            placeholder="Typ entity"
            maxLength={60}
            value={customType}
            onChange={(event) => setCustomType(event.target.value)}
          />
        )}
        <button
          disabled={!newName.trim() || (newType === 'custom' && !customType.trim())}
          onClick={async () => {
            await window.api.upsertEntity({
              campaign: campaignId,
              type: newType,
              name: newName.trim(),
              role: '',
              status: '',
              notes: '',
              custom_type: newType === 'custom' ? customType.trim() : ''
            })
            setNewName('')
            setCustomType('')
            reload()
          }}
        >
          +
        </button>
      </div>
      {TYPE_META.map(([type, icon, label]) => {
        const rows = entities.filter((e) => e.type === type)
        if (!rows.length) return null
        return (
          <div key={type}>
            <h4 className="panel-h">
              {icon} {label} ({rows.length})
            </h4>
            {rows.map((e) => (
              <div key={e.id} className="npc-row static npc-click" onClick={() => setSelId(e.id)}>
                <strong>{e.name}</strong>
                <span className="muted">
                  {e.type === 'custom' ? `${e.custom_type} · ` : ''}
                  {e.role}
                </span>
                {e.aliases.length > 0 && (
                  <span className="muted small" title={e.aliases.join(', ')}>
                    ≈{e.aliases.length}
                  </span>
                )}
              </div>
            ))}
          </div>
        )
      })}
      {entities.length === 0 && (
        <p className="muted">
          Zatím žádné entity. NPC se zakládají z dokumentů automaticky; místa, frakce a artefakty
          přidej ručně výše.
        </p>
      )}
    </div>
  )
}

function EntityDetail({
  entity,
  campaignId,
  onBack,
  onChanged,
  onOpenFile
}: {
  entity: EntityWithAliases
  campaignId: string
  onBack: () => void
  onChanged: () => void
  onOpenFile: (campId: string, rel: string) => void
}): React.JSX.Element {
  const [notes, setNotes] = useState(entity.notes)
  const [role, setRole] = useState(entity.role)
  const [aliasDraft, setAliasDraft] = useState('')
  const [aliasErr, setAliasErr] = useState('')
  const [aliases, setAliases] = useState(entity.aliases)
  const [hits, setHits] = useState<LoreHit[] | null>(null)

  useEffect(() => {
    setNotes(entity.notes)
    setRole(entity.role)
    setAliases(entity.aliases)
    setHits(null)
    window.api.entityMentions(campaignId, entity.id).then(setHits)
  }, [entity.id, campaignId])

  const reloadAliases = async (): Promise<void> => {
    const rows = await window.api.listAliases(entity.id)
    setAliases(rows.map((r) => r.alias))
  }

  return (
    <div className="npc-detail">
      <div className="npc-toolbar">
        <button className="ghost small-btn" onClick={onBack}>
          ← Zpět
        </button>
        <button
          className="ghost small-btn npc-del"
          title="Smazat entitu"
          onClick={async () => {
            if (!confirm(`Smazat entitu "${entity.name}"?`)) return
            await window.api.deleteEntity(entity.id)
            onBack()
            onChanged()
          }}
        >
          ✕ Smazat
        </button>
      </div>
      <h4 className="npc-detail-name">
        {entity.name}{' '}
        <span className="muted">
          {entity.type === 'custom' ? entity.custom_type || TYPE_LABEL.custom : TYPE_LABEL[entity.type]}
        </span>
      </h4>

      <h4 className="panel-h">Popis / role</h4>
      <input
        value={role}
        placeholder="např. slepá ulička u přístavu…"
        onChange={(e) => setRole(e.target.value)}
        onBlur={async () => {
          if (role !== entity.role) {
            await window.api.updateEntity(entity.id, { role })
            onChanged()
          }
        }}
      />

      <h4 className="panel-h">Aliasy</h4>
      {aliases.map((a) => (
        <div key={a} className="rel-row">
          <span className="rel-label">≈</span>
          <span>{a}</span>
          <button
            className="ghost small-btn npc-del"
            title="Odebrat alias"
            onClick={async () => {
              const rows = await window.api.listAliases(entity.id)
              const row = rows.find((r) => r.alias === a)
              if (row) await window.api.removeAlias(row.id)
              await reloadAliases()
              onChanged()
            }}
          >
            ✕
          </button>
        </div>
      ))}
      {aliases.length === 0 && <p className="muted small">Žádné aliasy.</p>}
      <div className="rel-add">
        <input
          placeholder="např. kapitán, Mirek…"
          value={aliasDraft}
          onChange={(e) => {
            setAliasDraft(e.target.value)
            setAliasErr('')
          }}
          onKeyDown={async (e) => {
            if (e.key !== 'Enter' || !aliasDraft.trim()) return
            const ok = await window.api.addAlias(entity.id, aliasDraft)
            if (ok) {
              setAliasDraft('')
              await reloadAliases()
              onChanged()
            } else {
              setAliasErr('Alias už existuje nebo je shodný se jménem.')
            }
          }}
        />
        <button
          disabled={!aliasDraft.trim()}
          onClick={async () => {
            const ok = await window.api.addAlias(entity.id, aliasDraft)
            if (ok) {
              setAliasDraft('')
              await reloadAliases()
              onChanged()
            } else {
              setAliasErr('Alias už existuje nebo je shodný se jménem.')
            }
          }}
        >
          +
        </button>
      </div>
      {aliasErr && <p className="muted small">⚠ {aliasErr}</p>}

      <h4 className="panel-h">Poznámky</h4>
      <textarea
        rows={3}
        className="npc-notes"
        placeholder="co hráči (ne)ví…"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        onBlur={async () => {
          if (notes !== entity.notes) {
            await window.api.updateEntity(entity.id, { notes })
            onChanged()
          }
        }}
      />

      <h4 className="panel-h">Zmínky v kampani ({hits?.length ?? '…'})</h4>
      {hits === null && <p className="muted small">hledám…</p>}
      {hits?.length === 0 && <p className="muted small">Nenachází se nikde v textech.</p>}
      {hits?.slice(0, 30).map((h, i) => (
        <div
          key={i}
          className="lore-hit"
          title={`${h.file}:${h.line}`}
          onClick={() => onOpenFile(campaignId, h.file)}
        >
          <div className="muted small">
            {h.file}:{h.line}
            {h.heading && ` · ${h.heading}`}
          </div>
          <div className="lore-line">{h.text.slice(0, 140)}</div>
        </div>
      ))}
      {hits && hits.length > 30 && <p className="muted small">…a dalších {hits.length - 30}</p>}
    </div>
  )
}
