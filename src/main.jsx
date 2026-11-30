import React from 'react'
import ReactDOM from 'react-dom/client'
import { initSessionGuard } from './sessionGuard.js'
import './index.css'

// The session rules must run before the Supabase client (imported by App)
// reads the saved login, so App is loaded only after the guard.
async function start() {
  await initSessionGuard()
  const { default: App } = await import('./App.jsx')
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
}
start()
