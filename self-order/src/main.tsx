import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { setupOrderServiceWorker } from './sw/register'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// After load, so the worker never competes with the first render.
window.addEventListener('load', () => void setupOrderServiceWorker())
