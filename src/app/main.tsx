import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { MessagingProvider } from './hooks/useMessaging'
import { mirrorActiveFolderId } from './store'
import { APP_WINDOW_ID_KEY } from '../shared/constants'
import './index.css'

// The active-folder mirror in chrome.storage.session must never outlive the
// UI that shows the destination chip: clear it on load (a fresh page starts
// with no active folder) and on pagehide (window or side panel closing), so a
// context-menu capture never lands in a destination the user cannot see.
mirrorActiveFolderId(null)
window.addEventListener('pagehide', () => mirrorActiveFolderId(null))

// Ensure session storage holds the window ID if running inside a popup window
if (typeof chrome !== 'undefined' && chrome.windows?.getCurrent && chrome.storage?.session) {
  chrome.windows.getCurrent((win) => {
    if (win && win.type === 'popup' && win.id !== undefined) {
      void chrome.storage.session.set({ [APP_WINDOW_ID_KEY]: win.id })
    }
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MessagingProvider>
      <App />
    </MessagingProvider>
  </StrictMode>,
)
