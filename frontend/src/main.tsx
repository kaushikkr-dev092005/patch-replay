import { lazy, StrictMode, Suspense, useLayoutEffect, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { LandingPage } from './landing/LandingPage'

const Console = lazy(() => import('./Console'))
const PatchReplay = lazy(() => import('./PatchReplay'))
const consoleRoutes = new Set(['#arena', '#selection', '#lineage', '#simulator', '#releases'])

function subscribe(onChange: () => void) {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

function Root() {
  const view = useSyncExternalStore(subscribe, () => location.hash === '#patchreplay' ? 'patchreplay' : consoleRoutes.has(location.hash) ? 'console' : 'landing')

  useLayoutEffect(() => {
    document.documentElement.dataset.view = view
    document.title = view === 'patchreplay' ? 'PatchReplay · Upgrade review' : view === 'console' ? 'PatchReplay · Strategy Lab' : 'PatchReplay · Replay real bugs before rollout'
    if (view !== 'landing' || !location.hash || location.hash === '#home') window.scrollTo(0, 0)
    else document.getElementById(location.hash.slice(1))?.scrollIntoView()
  }, [view])

  return view !== 'landing'
    ? <Suspense fallback={<div className="console-loading" role="status">Opening PatchReplay…</div>}>{view === 'patchreplay' ? <PatchReplay /> : <Console />}</Suspense>
    : <LandingPage />
}

createRoot(document.getElementById('root')!).render(<StrictMode><Root /></StrictMode>)
