import { useEffect, useState } from 'react'
import type { PlayerViewState } from '../../../shared/types'

/**
 * Spoiler-free player-facing screen. Renders whatever the DM pushes through
 * `player:show` — an image, the initiative order or a handout text block.
 * F11 toggles fullscreen (handled in main), Esc leaves it.
 */
export function PlayerView(): React.JSX.Element {
  const [state, setState] = useState<PlayerViewState>({ kind: 'idle' })

  useEffect(() => {
    window.api.playerGetState().then(setState)
    return window.api.onPlayerState(setState)
  }, [])

  return (
    <div className={`player-view player-${state.kind}`}>
      {state.kind === 'idle' && (
        <div className="player-idle">
          <span className="player-idle-die">d20</span>
        </div>
      )}
      {state.kind === 'image' && (
        <>
          <img className="player-image" src={state.url} alt={state.title ?? ''} />
          {state.title && <div className="player-image-title">{state.title}</div>}
        </>
      )}
      {state.kind === 'initiative' && (
        <div className="player-initiative">
          <h1 className="player-initiative-title">
            {state.title}
            {state.round > 0 && <span className="player-round">kolo {state.round}</span>}
          </h1>
          <ol className="player-initiative-list">
            {state.entries.map((e, i) => (
              <li
                key={i}
                className={`player-init-entry ${e.active ? 'active' : ''} ${e.defeated ? 'defeated' : ''}`}
              >
                <span className="player-init-num">{i + 1}</span>
                <span className="player-init-name">{e.name}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {state.kind === 'text' && (
        <div className="player-text">
          {state.title && <h1 className="player-text-title">{state.title}</h1>}
          <p className="player-text-body">{state.text}</p>
        </div>
      )}
    </div>
  )
}
