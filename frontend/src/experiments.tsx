import { Activity, ArrowRight, BarChart3, Check, CircleDollarSign, FlaskConical, Plus, Radio, ShieldCheck, TimerReset, Trophy, X } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { post, type Arena, type Arm, type Decision, type Snapshot, type State, type Trial } from './api'
import { Chip, colors, Empty, FlagsmithLink, Notice, number, Panel, percent, statusTone, words } from './ui'

const chartStyle = { background: '#17211b', border: '1px solid #3a493d', borderRadius: 12, color: '#eef4ed' }
const axisStyle = { fill: '#a2ada5', fontSize: 11, fontFamily: 'IBM Plex Mono' }

function StartForm({ data, onDone }: { data: State; onDone: (id: string) => Promise<void> }) {
  const candidates = data.genomes.filter(genome => genome.id !== data.champion_id)
  const [chosen, setChosen] = useState(candidates.slice(0, 2).map(genome => genome.id))
  const [size, setSize] = useState(210)
  const [budget, setBudget] = useState(700)
  const [win, setWin] = useState(95)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setPending(true)
    setError('')
    try {
      const result = await post<{ id: string }>('/arenas', { challengers: chosen, size, token_budget: budget, win_probability: win / 100 })
      await onDone(result.id)
    } catch (failure) { setError((failure as Error).message) }
    finally { setPending(false) }
  }

  return <Panel title="Plan a new arena" subtitle="Sample size and policy are fixed before the first trial.">
    <form onSubmit={event => void submit(event)} className="form-stack">
      <fieldset className="candidate-list"><legend>Challengers</legend>
        {candidates.map(genome => <label key={genome.id}><input type="checkbox" checked={chosen.includes(genome.id)}
          disabled={chosen.length === 2 && !chosen.includes(genome.id)} onChange={() => setChosen(items => items.includes(genome.id)
            ? items.filter(id => id !== genome.id) : [...items, genome.id])} /><span className="mono">{genome.id}</span> {genome.name}</label>)}
      </fieldset>
      <div className="form-grid">
        <label className="label">Planned trials<input type="number" min={60 * (1 + chosen.length)} max={2000} value={size} onChange={e => setSize(Number(e.target.value))} required /></label>
        <label className="label">Token budget<input type="number" min={1} max={100000} value={budget} onChange={e => setBudget(Number(e.target.value))} required /></label>
        <label className="label">Minimum win probability (%)<input type="number" min={1} max={100} value={win} onChange={e => setWin(Number(e.target.value))} required /></label>
      </div>
      {error && <Notice error>{error}</Notice>}
      <div><button className="button primary" disabled={pending || !chosen.length}>{pending ? 'Starting…' : 'Start Flagsmith experiment'} <ArrowRight size={16} /></button></div>
    </form>
  </Panel>
}

function MetricCard({ label, value, detail, icon }: { label: string; value: string; detail: string; icon: React.ReactNode }) {
  return <div className="glass metric"><div className="metric-label"><span>{label}</span><span className="metric-icon">{icon}</span></div>
    <strong className="mono">{value}</strong><p>{detail}</p></div>
}

function RunningChart({ snapshot }: { snapshot: Snapshot | null }) {
  const points = useMemo(() => {
    const counts: Record<string, { n: number; pass: number }> = {}
    return snapshot?.trials.map((trial, index) => {
      if (trial.genome_id) {
        const arm = counts[trial.genome_id] ??= { n: 0, pass: 0 }
        arm.n++
        arm.pass += Number(trial.passed)
      }
      return { trial: index + 1, ...Object.fromEntries(Object.entries(counts).map(([id, arm]) => [id, arm.pass / arm.n])) }
    }) ?? []
  }, [snapshot])
  if (!points.length) return <Empty title="Waiting for trial outcomes" detail="The chart updates as sandbox results are recorded." icon={<Activity size={23} />} />
  return <div className="chart-area" aria-label="Cumulative pass rate by strategy">
    <div className="legend">{snapshot?.arms.map((arm, index) => <span key={arm.genome_id}><i style={{ background: colors[index] }} />{arm.genome_id}</span>)}</div>
    <ResponsiveContainer width="100%" height={228}><LineChart data={points} margin={{ top: 12, right: 14, left: 4, bottom: 0 }}>
      <CartesianGrid stroke="#2a372d" vertical={false} strokeDasharray="3 5" />
      <XAxis dataKey="trial" tick={axisStyle} axisLine={false} tickLine={false} minTickGap={27} />
      <YAxis domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]} width={48} tick={axisStyle} axisLine={false} tickLine={false} tickFormatter={v => percent(v, 0)} />
      <Tooltip contentStyle={chartStyle} itemStyle={{ color: '#eef4ed' }} labelFormatter={value => `Trial ${value}`} formatter={value => typeof value === 'number' ? percent(value) : '—'} />
      {snapshot?.arms.map((arm, index) => <Line key={arm.genome_id} dataKey={arm.genome_id} stroke={colors[index]} strokeWidth={2} dot={false} type="monotone" isAnimationActive={false} />)}
    </LineChart></ResponsiveContainer>
  </div>
}

function TrialFeed({ trials }: { trials: Trial[] }) {
  const [expanded, setExpanded] = useState(false)
  const rows = trials.slice(expanded ? 0 : -12).reverse()
  return <Panel title="Trial feed" subtitle="Flagsmith assignments and hidden pytest outcomes" action={trials.length > 12 &&
    <button className="button secondary" onClick={() => setExpanded(value => !value)}>{expanded ? 'Latest trials' : 'Show all trials'}</button>}>
    {!trials.length ? <Empty title="No trials recorded" detail="Completed trials appear here as the arena runs." /> :
      <div className="table-wrap"><table><thead><tr><th>Trial</th><th>Task</th><th>Genome</th><th>Result</th><th>Tokens</th><th>Latency</th></tr></thead><tbody>
        {rows.map(trial => <tr key={trial.id}><td className="mono">#{trial.ordinal}</td><td>{words(trial.task_id)} <span className="task-difficulty">{trial.difficulty}</span></td>
          <td className="mono">{trial.genome_id ?? '—'}</td><td><Chip tone={trial.passed ? 'lime' : 'red'}>{trial.passed ? <Check size={13} /> : <X size={13} />}{trial.passed ? 'Passed' : words(trial.category)}</Chip></td>
          <td className="mono">{number(trial.tokens)}</td><td className="mono">{trial.latency_ms == null ? '—' : `${(trial.latency_ms / 1000).toFixed(2)} s`}</td></tr>)}
      </tbody></table></div>}
  </Panel>
}

export function ArenaPage({ data, arena, snapshot, streamOpen, streamError, refresh, setArenaId }: {
  data: State; arena?: Arena; snapshot: Snapshot | null; streamOpen: boolean; streamError: string;
  refresh: () => Promise<void>; setArenaId: (id: string) => void
}) {
  const [creating, setCreating] = useState(false)
  const trials = snapshot?.trials ?? []
  const champion = data.genomes.find(genome => genome.id === data.champion_id)
  const active = data.arenas.some(round => round.active_slot === 1) || data.releases.some(release => release.status === 'pending')
  const received = snapshot ? trials.length : null
  return <div className="page-stack">
    <div className="glass arena-banner"><div className="banner-context"><div className="banner-icon"><FlaskConical size={22} /></div><div>
      <h2>{arena ? arena.id : 'No arena runs'}</h2><p>{arena ? champion?.settings.model : 'Choose challengers and lock the trial plan.'}</p></div></div>
      <div className="banner-actions">{arena && <Chip tone={statusTone(arena.status)}>{words(arena.status)}</Chip>}<FlagsmithLink href={arena?.experiment_url} />
        <button className="button primary" disabled={active} title={active ? 'An arena already owns the environment' : undefined} onClick={() => setCreating(value => !value)}>
          {creating ? <X size={16} /> : <Plus size={16} />}{creating ? 'Close' : 'New arena'}</button></div>
    </div>
    {creating && <StartForm data={data} onDone={async id => { setArenaId(id); await refresh(); setCreating(false) }} />}
    {arena?.reason && ['interrupted', 'awaiting_results', 'closing'].includes(arena.status) && <Notice error>{arena.reason}</Notice>}
    {streamError && <Notice error>{streamError}</Notice>}
    <div className="metric-grid">
      <MetricCard label="Champion" value={data.champion_id} detail={champion?.name ?? 'Serving strategy'} icon={<Trophy size={17} />} />
      <MetricCard label="Trials recorded" value={number(received)} detail={arena ? `of ${arena.size} planned trials` : 'Awaiting first experiment'} icon={<Activity size={17} />} />
      <MetricCard label="Token budget" value={number(arena?.policy.token_budget)} detail="Completion tokens per task" icon={<CircleDollarSign size={17} />} />
      <MetricCard label="Win threshold" value={percent(arena?.policy.win_probability, 0)} detail="Policy minimum" icon={<ShieldCheck size={17} />} />
    </div>
    <div className="arena-grid">
      <Panel title="Running pass rate" subtitle="Cumulative hidden-test success by genome"
        action={<Chip tone={streamOpen ? 'lime' : 'neutral'}><Radio size={13} />{streamOpen ? 'Streaming' : 'Recorded'}</Chip>}>
        <RunningChart snapshot={snapshot} />
      </Panel>
      <Panel title="Strategy metrics" subtitle="Current arena assignments">
        {snapshot?.arms.length ? <div className="strategy-list">{snapshot.arms.map((arm, i) => {
          const genome = data.genomes.find(item => item.id === arm.genome_id)
          return <div className="strategy" key={arm.genome_id}><span className="arm-marker" style={{ background: colors[i] }} />
            <div className="min-w-0"><strong>{genome?.name}</strong><span className="mono">{arm.genome_id} · {number(arm.n)} trials</span></div>
            <div className="strategy-value mono"><strong>{percent(arm.pass_rate)}</strong><span>{number(arm.mean_tokens, 1)} tok/task</span></div>
          </div>
        })}</div> : <Empty title="No strategy metrics" detail="Metrics appear after the first trial is scored." icon={<BarChart3 size={22} />} />}
      </Panel>
    </div>
    <TrialFeed trials={trials} />
  </div>
}

function ArmCard({ arm, index }: { arm: Arm; index: number }) {
  return <article className="glass panel arm-card" style={{ '--arm-color': colors[index] } as React.CSSProperties}>
    <div className="arm-heading"><span className="arm-id mono">{arm.genome_id}</span><Chip tone={statusTone(arm.status)}>{arm.status}</Chip></div>
    {arm.model && <div className="arm-detail mono">{arm.model}</div>}
    <dl className="score-list"><div><dt>Pass rate</dt><dd>{percent(arm.pass_rate)}</dd></div><div><dt>Tokens per task</dt><dd>{number(arm.mean_tokens, 1)}</dd></div>
      <div><dt>Win probability</dt><dd>{percent(arm.win_probability)}</dd></div></dl>
    <div className="arm-detail mono">{arm.passes}/{arm.n} passed · {arm.guardrails} guardrail breaches</div>
    {arm.interval && <div className="arm-detail mono">95% interval {percent(arm.interval[0])}–{percent(arm.interval[1])}</div>}
    <p>{arm.reason}</p>
  </article>
}

function DecisionView({ decision }: { decision: Decision }) {
  const data = decision.arms.map(arm => ({ id: arm.genome_id, tokens: arm.mean_tokens }))
  return <>
    <Notice><strong>{decision.winner ? `Selected ${decision.winner}` : 'Champion retained'}</strong><p>{decision.reason}</p>
      {decision.budget_effect?.changed_winner && <p>Without the token budget, {decision.budget_effect.winner_without_budget} would have advanced.</p>}</Notice>
    <div className="arm-grid">{decision.arms.map((arm, index) => <ArmCard key={arm.genome_id} arm={arm} index={index} />)}</div>
    <Panel title="Completion token budget" subtitle={`Configured limit · ${number(decision.policy.token_budget)} tokens per task`}>
      <ResponsiveContainer width="100%" height={230}><BarChart data={data} margin={{ top: 20, right: 25, bottom: 4, left: 8 }}>
        <CartesianGrid stroke="#2a372d" vertical={false} strokeDasharray="3 5" /><XAxis dataKey="id" tick={axisStyle} axisLine={false} tickLine={false} />
        <YAxis domain={[0, Math.max(decision.policy.token_budget, ...data.map(arm => arm.tokens ?? 0)) * 1.13]} tick={axisStyle} axisLine={false} tickLine={false} />
        <Tooltip contentStyle={chartStyle} itemStyle={{ color: '#eef4ed' }} formatter={value => typeof value === 'number' ? number(value, 1) : '—'} />
        <ReferenceLine y={decision.policy.token_budget} stroke="#C8F53C" strokeDasharray="5 4" label={{ position: 'insideTopRight', value: 'Budget', fill: '#C8F53C', fontSize: 12 }} />
        <Bar dataKey="tokens" name="Tokens per task" fill="#B9A6F5" radius={[7, 7, 0, 0]} maxBarSize={52} isAnimationActive={false} />
      </BarChart></ResponsiveContainer>
    </Panel>
  </>
}

export function SelectionPage({ arena, refresh }: { arena?: Arena; refresh: () => Promise<void> }) {
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { setFeedback(null) }, [arena?.id])
  async function action(name: 'holdout' | 'analyze') {
    if (!arena) return
    setBusy(true)
    try {
      await post(`/arenas/${arena.id}/${name}`)
      await refresh()
      setFeedback({ message: name === 'holdout' ? 'Holdout verification started.' : 'Flagsmith results refresh requested.' })
    } catch (failure) { setFeedback({ message: (failure as Error).message, error: true }) }
    finally { setBusy(false) }
  }

  return <div className="page-stack">
    {arena && <div className="glass arena-banner"><div className="banner-context"><div className="banner-icon"><BarChart3 size={21} /></div><div><h2>{arena.id}</h2><p>{words(arena.status)}</p></div></div>
      <div className="banner-actions"><FlagsmithLink href={arena.experiment_url} />
        {arena.status === 'holdout_required' && <button disabled={busy} onClick={() => void action('holdout')} className="button primary"><ShieldCheck size={16} /> Verify holdout</button>}
        {arena.status === 'awaiting_results' && <button disabled={busy} onClick={() => void action('analyze')} className="button secondary"><TimerReset size={16} /> Refresh results</button>}
        {arena.status === 'awaiting_approval' && <a href="#releases" className="button primary">Review release <ArrowRight size={16} /></a>}
      </div></div>}
    {feedback && <Notice error={feedback.error}>{feedback.message}</Notice>}
    {arena?.decision ? <DecisionView decision={arena.decision} /> : <div className="glass"><Empty title="No selection decision yet" detail={arena?.reason ?? 'Darwin evaluates policy after all planned trials complete.'} icon={<FlaskConical size={23} />} /></div>}
  </div>
}

export function SimulatorPage({ arena }: { arena?: Arena }) {
  const [win, setWin] = useState(95)
  const [budget, setBudget] = useState(700)
  const [decision, setDecision] = useState<Decision | null>(null)
  const [error, setError] = useState('')
  const appliedWin = arena?.decision?.policy.win_probability
  const appliedBudget = arena?.decision?.policy.token_budget
  const selectedId = arena?.id
  useEffect(() => { setWin((appliedWin ?? 0.95) * 100); setBudget(appliedBudget ?? 700); setDecision(null) }, [selectedId, appliedWin, appliedBudget])
  useEffect(() => {
    if (!selectedId || appliedWin == null) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void post<Decision>(`/arenas/${selectedId}/simulate`, { win_probability: win / 100, token_budget: budget }).then(result => {
        if (!cancelled) { setDecision(result); setError('') }
      }).catch(failure => { if (!cancelled) setError(failure.message) })
    }, 165)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [selectedId, appliedWin, win, budget])

  return <div className="page-stack">
    <Notice><strong>Simulation, not live Flagsmith data</strong><p>Recalculates the policy on recorded trial evidence. Changes here never trigger a release.</p></Notice>
    {!arena?.decision ? <div className="glass"><Empty title="No recorded result" detail="Complete an arena before simulating a policy change." /></div> : <>
      <Panel title="Policy thresholds"><div className="form-grid sliders">
        <label className="label">Minimum win probability <output className="mono">{win}%</output><input type="range" min={1} max={100} value={win} onChange={e => setWin(Number(e.target.value))} /></label>
        <label className="label">Completion tokens per task <output className="mono">{number(budget)}</output><input type="range" min={1} max={Math.max(1500, appliedBudget ?? 0)} value={budget} onChange={e => setBudget(Number(e.target.value))} /></label>
      </div></Panel>
      {error && <Notice error>{error}</Notice>}
      {decision ? <DecisionView decision={decision} /> : <div className="glass"><Empty title="Calculating policy decision" detail="Applying thresholds to recorded evidence." /></div>}
    </>}
  </div>
}
