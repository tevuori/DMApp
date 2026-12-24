import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { AssistantWorkspace } from './components/AssistantWorkspace'
import { PlayerView } from './components/PlayerView'
import './styles.css'

const view = new URLSearchParams(window.location.search).get('view')

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {view === 'copilot' ? <AssistantWorkspace /> : view === 'player' ? <PlayerView /> : <App />}
  </React.StrictMode>
)
