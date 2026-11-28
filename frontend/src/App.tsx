import { Activity, ArrowRight, ChevronDown, ChevronRight, Dna, FlaskConical, GitFork, GraduationCap, Layers3, SlidersHorizontal, Trophy, WifiOff } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { request, type Snapshot, type State } from './api'
import { ArenaPage, SelectionPage, SimulatorPage } from './experiments'
import { LineagePage, ReleasesPage } from './governance'
import { Empty, Notice } from './ui'

const pages = [
  { id: 'arena', label: 'Arena', title: 'Selection Arena', description: 'Run agent strategies against hidden tests with live Flagsmith assignment.', Icon: Activity },
  { id: 'selection', label: 'Selection', title: 'Selection', description: 'Compare measured performance against the policy for this generation.', Icon: FlaskConical },
  { id: 'lineage', label: 'Lineage', title: 'Genome Lineage', description: 'Trace strategies back to their parent prompts and review the evidence.', Icon: GitFork },
  { id: 'simulator', label: 'Policy simulator', title: 'Policy Simulator', description: 'Explore how thresholds change the decision on recorded results.', Icon: SlidersHorizontal },
  { id: 'releases', label: 'Releases', title: 'Releases', description: 'Review holdout evidence, approve releases, and restore previous champions.', Icon: GraduationCap },
] as const

function currentPage() {
  return pages.find(page => page.id === location.hash.slice(1)) ?? pages[0]
}

export default function App() {
  const [page, setPage] = useState(currentPage)
  const [data, setData] = useState<State | null>(null)
  const [arenaId, setArenaId] = useState('')
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [error, setError] = useState('')
  const [streamError, setStreamError] = useState('')
  const [streamOpen, setStreamOpen] = useState(false)

  const refresh = useCallback(async () => {
    try {
      setData(await request<State>('/state'))
      setError('')
    } catch (failure) {
      setError(String(failure instanceof Error ? failure.message : failure))
    }
  }, [])

  useEffect(() => {
    const navigate = () => setPage(currentPage())
    window.addEventListener('hashchange', navigate)
    void refresh()
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => {
      window.removeEventListener('hashchange', navigate)
      window.clearInterval(timer)
    }
  }, [refresh])

  const selected = data?.arenas.find(arena => arena.id === arenaId) ?? data?.arenas[0]
  const selectedId = selected?.id

  useEffect(() => {
    if (!selectedId) return
    let cancelled = false
    setSnapshot(null)
    setStreamError('')
    setStreamOpen(false)

    const stream = new EventSource(`/api/arenas/${selectedId}/stream`)
    stream.onopen = () => { setStreamOpen(true); setStreamError('') }
    stream.addEventListener('snapshot', (event: MessageEvent<string>) => {
      setSnapshot(JSON.parse(event.data) as Snapshot)
      setStreamError('')
    })
    stream.addEventListener('done', () => { stream.close(); setStreamOpen(false); void refresh() })
    stream.onerror = () => {
      setStreamOpen(false)
      setStreamError('The trial stream is reconnecting.')
      void request<Snapshot>(`/arenas/${selectedId}`).then(value => {
        if (!cancelled) setSnapshot(value)
      }).catch(() => undefined)
    }
    return () => { cancelled = true; stream.close(); setStreamOpen(false) }
  }, [selectedId, refresh])

  const arena = snapshot?.arena.id === selectedId ? snapshot?.arena : selected
  const currentSnapshot = snapshot?.arena.id === selectedId ? snapshot : null
  const champion = data?.genomes.find(genome => genome.id === data.champion_id)

  const connection = error ? 'Connection issue' : data?.source === 'live' ? 'Live data' : data?.source === 'sample' ? 'Sample data' : 'Connecting'
  const connectionTone = error ? 'red' : data?.source === 'live' ? 'lime' : data?.source === 'sample' ? 'violet' : 'neutral'

  return <div className="shell">
    <a className="skip" href="#content" onClick={event => { event.preventDefault(); document.getElementById('content')?.focus() }}>Skip to content</a>
    <aside className="rail" aria-label="Workspace navigation">
      <a href="#home" className="brand" aria-label="PatchReplay home page" title="PatchReplay home page">
        <span className="brand-mark"><Dna size={21} strokeWidth={2.2} /></span><span className="brand-name">PatchReplay</span>
      </a>
      <nav aria-label="Console">
        {pages.map(({ id, label, Icon }) => <a key={id} href={`#${id}`} aria-label={label} aria-current={page.id === id ? 'page' : undefined} data-tip={label}>
          <span className="nav-icon"><Icon size={19} strokeWidth={1.8} /></span><span className="nav-label">{label}</span>
        </a>)}
      </nav>
      <div className="rail-footer" data-tip={data ? `Flag · ${data.flag}` : 'PatchReplay workspace'}>
        <span className="nav-icon"><Layers3 size={18} /></span>
        <span className="nav-label"><strong>Workspace</strong>{data && <code>{data.flag}</code>}</span>
      </div>
    </aside>

    <div className="workspace">
      <header className="topbar">
        <div className="breadcrumb"><a href="#patchreplay" className="wordmark">PatchReplay</a><ChevronRight size={14} aria-hidden /><span>{page.label}</span></div>
        <div className="topbar-status">
          {champion && <span className="pill" title={`${champion.id} · ${champion.name}`}><span className="pill-icon lime"><Trophy size={14} /></span>
            <span><span className="mono">{champion.id}</span> <span className="pill-muted">active champion</span></span></span>}
          <span className={`pill pill-${connectionTone}`} role="status"><span className="pill-icon">{error ? <WifiOff size={14} /> : <span className="dot" />}</span>{connection}</span>
        </div>
      </header>

      <main tabIndex={-1} id="content">
        <div className="page-heading">
          <div><h1>{page.title}</h1><p>{page.description}</p></div>
          {(page.id === 'arena' || page.id === 'selection' || page.id === 'simulator') && !!data?.arenas.length &&
            <label className="label arena-select"><span>Arena</span><span className="select-wrap"><select value={selectedId} onChange={event => setArenaId(event.target.value)}>
              {data.arenas.map(round => <option key={round.id} value={round.id}>{round.id} · {round.status.replaceAll('_', ' ')}</option>)}
            </select><ChevronDown size={15} aria-hidden /></span></label>}
        </div>

        {error && <Notice error>{error} <button type="button" className="link-button" onClick={() => void refresh()}>Retry connection <ArrowRight size={14} /></button></Notice>}
        {!data && !error && <div className="glass"><Empty title="Loading workspace" detail="Connecting to the PatchReplay API." /></div>}
        {data && page.id === 'arena' && <ArenaPage data={data} arena={arena} snapshot={currentSnapshot} streamOpen={streamOpen}
          streamError={streamError} refresh={refresh} setArenaId={setArenaId} />}
        {data && page.id === 'selection' && <SelectionPage arena={arena} refresh={refresh} />}
        {data && page.id === 'lineage' && <LineagePage data={data} />}
        {data && page.id === 'simulator' && <SimulatorPage arena={arena} />}
        {data && page.id === 'releases' && <ReleasesPage data={data} refresh={refresh} />}
        <footer><span>Experimentation and release engineering for evolving AI agents</span>{data && <code>{data.flag}</code>}</footer>
      </main>
    </div>
  </div>
}
