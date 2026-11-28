import { lazy, StrictMode, Suspense, useLayoutEffect, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { LandingPage } from './landing/LandingPage'

const Console = lazy(() => import('./Console'))
const consoleRoutes = new Set(['#arena', '#selection', '#lineage', '#simulator', '#releases'])

function subscribe(onChange: () => void) {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

function Root() {
  const isConsole = useSyncExternalStore(subscribe, () => consoleRoutes.has(location.hash))

  useLayoutEffect(() => {
    document.documentElement.dataset.view = isConsole ? 'console' : 'landing'
    document.title = isConsole ? 'Darwin · Experimentation Console' : 'Darwin · Evolve your AI agents with evidence'
    if (isConsole || !location.hash || location.hash === '#home') window.scrollTo(0, 0)
    else document.getElementById(location.hash.slice(1))?.scrollIntoView()
  }, [isConsole])

  return isConsole
    ? <Suspense fallback={<div className="console-loading" role="status">Opening the experiment console…</div>}><Console /></Suspense>
    : <LandingPage />
}

createRoot(document.getElementById('root')!).render(<StrictMode><Root /></StrictMode>)
