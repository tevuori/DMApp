import { useEffect, useId } from 'react'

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

function AnimatedDie({ sides, value, index }: { sides: number; value: number; index: number }): React.JSX.Element {
  const gradientId = useId()
  const shape = sides === 6
    ? {
        outline: 'M50 5 94 30 94 80 50 105 6 80 6 30Z',
        facets: ['M50 5 94 30 50 55Z', 'M6 30 50 55 50 105 6 80Z', 'M50 55 94 30 94 80 50 105Z'],
        edges: 'M50 5 50 55 6 30M50 55 94 30M50 55 50 105M6 80 50 105 94 80',
        faceY: 66
      }
    : sides === 4
      ? {
          outline: 'M50 5 96 95 4 95Z',
          facets: ['M50 5 50 63 4 95Z', 'M50 5 96 95 50 63Z', 'M4 95 50 63 96 95Z'],
          edges: 'M50 5 50 63M4 95 50 63 96 95',
          faceY: 67
        }
      : sides === 8
        ? {
            outline: 'M50 4 96 55 50 106 4 55Z',
            facets: ['M50 4 50 55 4 55Z', 'M50 4 96 55 50 55Z', 'M4 55 50 55 50 106Z', 'M50 55 96 55 50 106Z'],
            edges: 'M50 4 50 55 4 55M50 55 96 55M50 55 50 106',
            faceY: 60
          }
        : {
            outline: 'M50 4 94 35 78 88 50 106 22 88 6 35Z',
            facets: [
              'M50 4 50 41 6 35Z',
              'M50 4 94 35 50 41Z',
              'M6 35 50 41 28 75Z',
              'M94 35 72 75 50 41Z',
              'M28 75 50 41 50 106 22 88Z',
              'M50 41 72 75 78 88 50 106Z'
            ],
            edges: 'M50 4 50 41 6 35M50 41 94 35M50 41 28 75 22 88M50 41 72 75 78 88M28 75 50 106 72 75',
            faceY: 66
          }

  return (
    <div className="dice-roll-die" style={{ '--die-index': index } as React.CSSProperties} aria-label={`d${sides}: ${value}`}>
      <svg viewBox="0 0 100 110" role="img" aria-hidden="true">
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#f3d77d" />
            <stop offset="1" stopColor="#8a6223" />
          </linearGradient>
        </defs>
        <path className="die-outline" fill={`url(#${gradientId})`} d={shape.outline} />
        {shape.facets.map((facet, facetIndex) => (
          <path key={facetIndex} className={`die-facet facet-${facetIndex}`} d={facet} />
        ))}
        <path className="die-edge" d={shape.edges} />
        <text x="50" y={shape.faceY} className="die-face-value">{value}</text>
      </svg>
      <span className="dice-roll-sides">d{sides}</span>
    </div>
  )
}

export function DiceRollOverlay({ animation, onComplete }: Props): React.JSX.Element | null {
  useEffect(() => {
    if (!animation) return
    const timeout = window.setTimeout(onComplete, 2500)
    return () => window.clearTimeout(timeout)
  }, [animation, onComplete])

  if (!animation) return null

  return (
    <div className={`dice-roll-overlay kind-${animation.kind}`} role="status" aria-live="assertive">
      <div className="dice-roll-card" key={animation.id}>
        <div className="dice-roll-kicker">{animation.kind === 'initiative' ? 'Iniciativa' : animation.kind === 'damage' ? 'Damage' : 'Hod kostkami'}</div>
        <div className="dice-roll-label">{animation.label}</div>
        <div className="dice-roll-dice">
          {animation.dice.slice(0, 3).map((die, index) => (
            <AnimatedDie key={`${animation.id}-${index}`} sides={die.sides} value={die.value} index={index} />
          ))}
          {animation.dice.length > 3 && <span className="dice-roll-more">+{animation.dice.length - 3}</span>}
        </div>
        <div className="dice-roll-result">
          <span>{animation.expression} · {animation.detail}</span>
          <strong>{animation.total}</strong>
        </div>
        <button type="button" className="dice-roll-skip" onClick={onComplete}>Přeskočit</button>
      </div>
    </div>
  )
}
