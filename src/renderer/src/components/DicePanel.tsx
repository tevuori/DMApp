import { useCallback, useEffect, useState } from 'react'
import type { DiceMacro } from '../../../shared/types'
import { rollDice } from '../lib/dice'
import { diceMacroLabel, normalizeDiceExpression, validateDiceMacroDraft } from '../lib/diceMacros'

export interface RollEntry {
  id: number
  expression: string
  total: number
  detail: string
  label: string
  time: string
}

interface Props {
  campaignId: string | null
  rolls: RollEntry[]
  onRoll: (expression: string, total: number, detail: string, label: string) => void
  onClear: () => void
}

const DICE = [4, 6, 8, 10, 12, 20, 100]

export function DicePanel({ campaignId, rolls, onRoll, onClear }: Props): React.JSX.Element {
  const [count, setCount] = useState(1)
  const [mod, setMod] = useState(0)
  const [adv, setAdv] = useState<'none' | 'adv' | 'dis'>('none')
  const [custom, setCustom] = useState('')
  const [macros, setMacros] = useState<DiceMacro[]>([])
  const [macroName, setMacroName] = useState('')
  const [macroExpr, setMacroExpr] = useState('')
  const [macroTarget, setMacroTarget] = useState('')
  const [macroNotes, setMacroNotes] = useState('')
  const [editingMacro, setEditingMacro] = useState<number | null>(null)
  const [macroError, setMacroError] = useState('')
  const [showMacroForm, setShowMacroForm] = useState(false)

  const reloadMacros = useCallback(async (): Promise<void> => {
    if (!campaignId) {
      setMacros([])
      return
    }
    setMacros(await window.api.listDiceMacros(campaignId))
  }, [campaignId])

  useEffect(() => {
    void reloadMacros()
    setEditingMacro(null)
    setMacroError('')
  }, [reloadMacros])

  const doRoll = (sides: number, label?: string): void => {
    const modStr = mod ? (mod > 0 ? `+${mod}` : `${mod}`) : ''
    const expr = `${count}d${sides}${modStr}`
    const r1 = rollDice(expr)
    if (!r1) return
    if (adv === 'none' || !expr.startsWith('1d20')) {
      onRoll(r1.expression, r1.total, r1.detail, label ?? r1.expression)
      return
    }
    // advantage/disadvantage: roll twice
    const r2 = rollDice(expr)!
    const pick = adv === 'adv' ? Math.max(r1.total, r2.total) : Math.min(r1.total, r2.total)
    const detail = `${adv === 'adv' ? 'ADV' : 'DIS'}: ${r1.detail} vs ${r2.detail}`
    onRoll(r1.expression, pick, detail, label ?? r1.expression)
  }

  const rollCustom = (): void => {
    const r = rollDice(custom)
    if (r) onRoll(r.expression, r.total, r.detail, custom)
  }

  const rollMacro = (macro: DiceMacro): void => {
    const r = rollDice(macro.expression)
    if (r) onRoll(r.expression, r.total, r.detail, diceMacroLabel(macro.name, macro.targetName))
  }

  const resetMacroForm = (): void => {
    setEditingMacro(null)
    setMacroName('')
    setMacroExpr('')
    setMacroTarget('')
    setMacroNotes('')
    setMacroError('')
  }

  const saveMacro = async (): Promise<void> => {
    if (!campaignId) return
    const expression = normalizeDiceExpression(macroExpr) ?? macroExpr.trim()
    const validation = validateDiceMacroDraft({
      name: macroName,
      expression,
      targetName: macroTarget
    })
    if (validation) {
      setMacroError(validation)
      return
    }
    const payload = {
      campaign: campaignId,
      name: macroName.trim(),
      expression,
      targetName: macroTarget.trim(),
      notes: macroNotes.trim()
    }
    const ok = editingMacro
      ? await window.api.updateDiceMacro(editingMacro, payload)
      : await window.api.addDiceMacro(payload)
    if (!ok) {
      setMacroError('Makro se nepodařilo uložit.')
      return
    }
    resetMacroForm()
    setShowMacroForm(false)
    await reloadMacros()
    window.dispatchEvent(new Event('dmapp:dice-macros-changed'))
  }

  const editMacro = (macro: DiceMacro): void => {
    setEditingMacro(macro.id)
    setMacroName(macro.name)
    setMacroExpr(macro.expression)
    setMacroTarget(macro.targetName)
    setMacroNotes(macro.notes)
    setMacroError('')
    setShowMacroForm(true)
  }

  return (
    <div className="dice-panel">
      <div className="dice-controls">
        <label>
          ×
          <input
            type="number"
            min={1}
            max={20}
            value={count}
            onChange={(e) => setCount(Math.max(1, +e.target.value || 1))}
          />
        </label>
        <label>
          mod
          <input type="number" value={mod} onChange={(e) => setMod(+e.target.value || 0)} />
        </label>
        <select value={adv} onChange={(e) => setAdv(e.target.value as typeof adv)}>
          <option value="none">—</option>
          <option value="adv">ADV</option>
          <option value="dis">DIS</option>
        </select>
      </div>
      <div className="dice-buttons">
        {DICE.map((s) => (
          <button key={s} onClick={() => doRoll(s)}>
            d{s}
          </button>
        ))}
      </div>
      <div className="dice-custom">
        <input
          placeholder="2d6+3"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && rollCustom()}
        />
        <button onClick={rollCustom}>Hoď</button>
        <button className="ghost" onClick={onClear} title="Vyčistit log">
          ✕
        </button>
      </div>

      <div className="macro-head">
        <h4 className="panel-h">Vlastní makra</h4>
        <button
          className="ghost small-btn"
          onClick={() => {
            resetMacroForm()
            setShowMacroForm((v) => !v)
          }}
        >
          {showMacroForm ? '▾ zavřít' : '+ nové'}
        </button>
      </div>
      {!campaignId && <p className="muted small">Vyber kampaň pro uložená makra.</p>}
      {showMacroForm && campaignId && (
        <div className="macro-form">
          <input
            placeholder="Název (např. zásah mečem)"
            value={macroName}
            onChange={(e) => setMacroName(e.target.value)}
          />
          <div className="macro-form-row">
            <input
              placeholder="1d20+6"
              value={macroExpr}
              onChange={(e) => setMacroExpr(e.target.value)}
            />
            <input
              placeholder="NPC/monstrum/PC (nepovinné)"
              value={macroTarget}
              onChange={(e) => setMacroTarget(e.target.value)}
            />
          </div>
          <input
            placeholder="Poznámka (nepovinná)"
            value={macroNotes}
            onChange={(e) => setMacroNotes(e.target.value)}
          />
          <div className="macro-form-actions">
            <button onClick={() => void saveMacro()} disabled={!macroName.trim() || !macroExpr.trim()}>
              {editingMacro ? 'Uložit změny' : 'Přidat makro'}
            </button>
            {editingMacro && (
              <button className="ghost" onClick={resetMacroForm}>Zrušit editaci</button>
            )}
          </div>
          {macroError && <p className="error small">⚠ {macroError}</p>}
        </div>
      )}
      <div className="macro-list">
        {macros.map((macro) => (
          <div key={macro.id} className="macro-row">
            <button className="macro-btn" title={`${macro.expression}${macro.notes ? ` — ${macro.notes}` : ''}`} onClick={() => rollMacro(macro)}>
              🎲 {diceMacroLabel(macro.name, macro.targetName)}
            </button>
            <button className="ghost small-btn" title="Upravit makro" onClick={() => editMacro(macro)}>✎</button>
            <button
              className="ghost small-btn danger-text"
              title="Smazat makro"
              onClick={() => {
                if (!confirm(`Smazat makro „${macro.name}“?`)) return
                void window.api.deleteDiceMacro(macro.id).then(async () => {
                  await reloadMacros()
                  window.dispatchEvent(new Event('dmapp:dice-macros-changed'))
                })
              }}
            >
              ✕
            </button>
          </div>
        ))}
        {campaignId && macros.length === 0 && !showMacroForm && (
          <p className="muted small">Zatím žádná pojmenovaná makra — přidej vlastní pro NPC, monstra nebo postavy.</p>
        )}
      </div>

      <div className="roll-log">
        {rolls.map((r) => (
          <div key={r.id} className="roll-entry">
            <span className="roll-total">{r.total}</span>
            <div>
              <div className="roll-label">{r.label}</div>
              <div className="roll-detail">
                {r.expression} → {r.detail} <span className="roll-time">{r.time}</span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
