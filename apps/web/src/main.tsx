import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import Keycloak from 'keycloak-js'

const root = createRoot(document.getElementById('root')!)

async function start() {
  const response = await fetch('/api/auth/config')
  if (!response.ok) throw new Error('Authentication configuration is unavailable')
  const keycloak = new Keycloak(await response.json())
  await keycloak.init({ onLoad: 'login-required', pkceMethod: 'S256', checkLoginIframe: false })
  root.render(<StrictMode><App keycloak={keycloak} /></StrictMode>)
}

start().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown error'
  root.render(<p role="alert">Sign-in failed: {message}. Reload to retry.</p>)
})
