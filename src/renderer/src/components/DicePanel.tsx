import { useState } from 'react'
import { rollDice } from '../lib/dice'

export interface RollEntry {
  id: number
  expression: string
  total: number
  detail: string
  label: string
  time: string
}

interface Props {
  rolls: RollEntry[]
  onRoll: (expression: string, total: number, detail: string, label: string) => void
  onClear: () => void
}

const DICE = [4, 6, 8, 10, 12, 20, 100]

export function DicePanel({ rolls, onRoll, onClear }: Props): React.JSX.Element {
  const [count, setCount] = useState(1)
  const [mod, setMod] = useState(0)
  const [adv, setAdv] = useState<'none' | 'adv' | 'dis'>('none')
  const [custom, setCustom] = useState('')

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
