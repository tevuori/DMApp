import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { PlayerDisplaySnapshot } from '../../shared/playerDisplay'
import { dfileUrl } from './lib/dfile'
import './player.css'

const EMPTY_SNAPSHOT: PlayerDisplaySnapshot = {
  visible: false,
  title: '',
  imagePath: null,
  characters: []
}

function PlayerScreen(): React.JSX.Element {
  const [snapshot, setSnapshot] = useState(EMPTY_SNAPSHOT)

  useEffect(() => {
    let active = true
    const unsubscribe = window.playerScreen.onSnapshot((next) => {
      if (active) setSnapshot(next)
    })
    void window.playerScreen.getSnapshot().then((next) => {
      if (active) setSnapshot(next)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  if (!snapshot.visible) {
    return (
      <main className="player-curtain" aria-label="Obrazovka pro hráče je zatažená">
        <div className="player-brand">DMApp</div>
      </main>
    )
  }

  return (
    <main className={`player-stage ${snapshot.imagePath ? 'has-image' : ''}`}>
      {snapshot.imagePath && (
        <img className="player-map" src={dfileUrl(snapshot.imagePath)} alt="" />
      )}
      <header className="player-heading">
        <span className="player-brand">DMApp</span>
        <h1>{snapshot.title}</h1>
      </header>
      {snapshot.characters.length > 0 && (
        <section className="player-party" aria-label="Družina">
          {snapshot.characters.map((character) => (
            <article key={`${character.name}-${character.hp}`} className="player-character">
              <strong>{character.name}</strong>
              <span className="player-hp">
                HP {character.hp}/{character.maxHp}
              </span>
              <div className="player-hp-track" aria-hidden="true">
                <span
                  style={{
                    width: `${character.maxHp > 0 ? Math.max(0, Math.min(100, (character.hp / character.maxHp) * 100)) : 0}%`
                  }}
                />
              </div>
            </article>
          ))}
        </section>
      )}
    </main>
  )
}

const rootElement = document.getElementById('root')
if (!rootElement) throw new Error('Player display root element is missing.')
createRoot(rootElement).render(<PlayerScreen />)
