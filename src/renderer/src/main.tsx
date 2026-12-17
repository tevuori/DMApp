import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { AssistantWorkspace } from './components/AssistantWorkspace'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {new URLSearchParams(window.location.search).get('view') === 'copilot' ? <AssistantWorkspace /> : <App />}
  </React.StrictMode>
)
