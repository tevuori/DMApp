import { useEffect, useRef } from 'react'
import { DICE_ROLL_MS, DICE_VISIBLE_LIMIT, paintDie } from '../lib/diceCanvas'
import { displayDice, type DisplayDie } from '../lib/diceGeometry'

export interface DiceAnimation {
  id: number
  kind: 'initiative' | 'damage' | 'roll'
  expression: string
  total: number
  detail: string
  label: string
  dice: Array<{ sides: number; value: number }>
}

interface Props {
  animation: DiceAnimation | null
  onComplete: () => void
}

function AnimatedDie({ die, index }: { die: DisplayDie; index: number }): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const label = die.percentile === 'tens' ? `${(die.value - 1) * 10}`.padStart(2, '0') : die.percentile === 'units' ? `${die.value - 1}` : `${die.value}`
  const name = die.percentile === 'tens' ? 'desítky' : die.percentile === 'units' ? 'jednotky' : `d${die.sides}`
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    const start = performance.now()
    const draw = (now: number): void => {
      const progress = media.matches ? 1 : Math.min(1, Math.max(0, (now - start - index * 65) / DICE_ROLL_MS))
      paintDie(canvas, die, progress, index)
      if (progress < 1) frame = requestAnimationFrame(draw)
    }
    draw(start)
    return () => cancelAnimationFrame(frame)
  }, [die.sides, die.value, die.percentile, index])
  return (
    <div className="dice-roll-die" role="img" aria-label={`${name}: ${label}`}>
      <canvas ref={canvasRef} width={400} height={440} aria-hidden="true" />
      <span className="dice-roll-sides">{name}</span>
      <span className="dice-roll-face-result">{label}</span>
    </div>
  )
}

export function DiceRollOverlay({ animation, onComplete }: Props): React.JSX.Element | null {
  useEffect(() => {
    if (!animation) return
    const count = Math.min(displayDice(animation.dice).length, DICE_VISIBLE_LIMIT)
    const timeout = window.setTimeout(onComplete, DICE_ROLL_MS + count * 65 + 2000)
    return () => window.clearTimeout(timeout)
  }, [animation, onComplete])

  if (!animation) return null
  const dice = displayDice(animation.dice)
  return (
    <div className={`dice-roll-overlay kind-${animation.kind}`} role="status" aria-live="polite">
      <div className="dice-roll-card" key={animation.id}>
        <div className="dice-roll-kicker">{animation.kind === 'initiative' ? 'Iniciativa' : animation.kind === 'damage' ? 'Damage' : 'Hod kostkami'}</div>
        <div className="dice-roll-label">{animation.label}</div>
        <div className="dice-roll-dice">
          {dice.slice(0, DICE_VISIBLE_LIMIT).map((die, index) => (
            <AnimatedDie key={`${animation.id}-${index}`} die={die} index={index} />
          ))}
        </div>
        {dice.length > DICE_VISIBLE_LIMIT && <span className="dice-roll-more">Další kostky: {dice.length - DICE_VISIBLE_LIMIT} · všechny výsledky jsou v historii</span>}
        <div className="dice-roll-result">
          <span>{animation.expression} · {animation.detail}</span>
          <strong>{animation.total}</strong>
        </div>
        <button type="button" className="dice-roll-skip" onClick={onComplete}>Přeskočit</button>
      </div>
    </div>
  )
}
