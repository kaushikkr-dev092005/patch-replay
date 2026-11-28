import { Activity, ArrowRight, ArrowUpRight, BarChart3, Check, CircleDollarSign, FlaskConical, Info, Plus, Radio, ShieldCheck, TimerReset, Trophy, X } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { post, type Arena, type Arm, type Decision, type Snapshot, type State, type Trial } from './api'
import { Chip, colors, Empty, FlagsmithLink, Notice, number, Panel, percent, statusTone, words } from './ui'

const chartStyle = { background: '#ffffff', border: '1px solid #dcdad5', borderRadius: 12, color: '#1d1e1c', boxShadow: '0 6px 18px rgba(30,30,28,.08)' }
const axisStyle = { fill: '#a3a39d', fontSize: 11, fontFamily: 'IBM Plex Mono' }
const lightAxis = { fill: '#6d6d68', fontSize: 11, fontFamily: 'IBM Plex Mono' }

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

function MetricsStrip({ items }: { items: { label: string; value: string; suffix?: string; detail: string; icon: React.ReactNode; progress?: number | null; accent?: boolean }[] }) {
  return <section className="glass metrics-strip" aria-label="Arena summary">
    {items.map(item => <div className="metric" key={item.label}>
      <div className="metric-label"><span className={`metric-icon ${item.accent ? 'accent' : ''}`} aria-hidden>{item.icon}</span><span>{item.label}</span></div>
      <div className="metric-value"><strong className="mono">{item.value}</strong>{item.suffix && <span className="mono">{item.suffix}</span>}</div>
      <p>{item.detail}</p>
      {item.progress != null && <div className="metric-progress" role="progressbar" aria-label={`${item.label} progress`} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={Math.round(item.progress * 100)}><i style={{ width: `${Math.min(100, item.progress * 100)}%` }} /></div>}
    </div>)}
  </section>
}

type ChartPoint = { trial: number } & Record<string, number>

function ChartTooltip({ active, payload, label, names }: {
  active?: boolean; label?: number | string; names: Record<string, string>
  payload?: { dataKey?: unknown; value?: unknown; color?: string }[]
}) {
  if (!active || !payload?.length) return null
  return <div className="chart-tooltip">
    <div className="mono chart-tooltip-title">Trial {label}</div>
    {payload.map(item => <div key={String(item.dataKey)} className="chart-tooltip-row">
      <i style={{ background: item.color }} /><span className="mono">{String(item.dataKey)}</span><span className="chart-tooltip-name">{names[String(item.dataKey)]}</span>
      <strong className="mono">{typeof item.value === 'number' ? percent(item.value) : '—'}</strong>
    </div>)}
  </div>
}

function RunningChart({ snapshot, names }: { snapshot: Snapshot | null; names: Record<string, string> }) {
  const points = useMemo(() => {
    const counts: Record<string, { n: number; pass: number }> = {}
    return snapshot?.trials.map((trial, index) => {
      if (trial.genome_id) {
        const arm = counts[trial.genome_id] ??= { n: 0, pass: 0 }
        arm.n++
        arm.pass += Number(trial.passed)
      }
      return { trial: index + 1, ...Object.fromEntries(Object.entries(counts).map(([id, arm]) => [id, arm.pass / arm.n])) } as ChartPoint
    }) ?? []
  }, [snapshot])
  if (!snapshot) return <Empty title="Loading trial history" detail="Retrieving recorded outcomes for this arena." icon={<Activity size={23} />} />
  if (!points.length) return <Empty title="Waiting for trial outcomes" detail="The chart updates as sandbox results are recorded." icon={<Activity size={23} />} />
  const last = points[points.length - 1]
  return <div className="chart-area">
    <ul className="legend" aria-label="Series">{snapshot.arms.map((arm, index) => <li key={arm.genome_id}>
      <i style={{ background: colors[index] }} /><span className="mono">{arm.genome_id}</span><span className="legend-name">{names[arm.genome_id]}</span>
      <strong className="mono">{percent(last[arm.genome_id])}</strong>
    </li>)}</ul>
    <div className="chart-canvas" role="group" aria-label={`Cumulative hidden-test pass rate by genome across ${points.length} trials. Focus the chart and use the arrow keys to inspect trials.`}>
      <ResponsiveContainer width="100%" height="100%"><LineChart data={points} margin={{ top: 10, right: 12, left: 0, bottom: 0 }} accessibilityLayer>
        <CartesianGrid stroke="rgba(255,255,255,.08)" vertical={false} />
        <XAxis dataKey="trial" tick={axisStyle} axisLine={{ stroke: 'rgba(255,255,255,.14)' }} tickLine={false} minTickGap={36} />
        <YAxis domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]} width={44} tick={axisStyle} axisLine={false} tickLine={false} tickFormatter={v => percent(v, 0)} />
        <Tooltip cursor={{ stroke: 'rgba(255,255,255,.35)', strokeDasharray: '3 3' }} content={props => <ChartTooltip names={names} active={props.active}
          payload={props.payload as never} label={props.label as number} />} />
        {snapshot.arms.map((arm, index) => <Line key={arm.genome_id} dataKey={arm.genome_id} name={arm.genome_id} stroke={colors[index]} strokeWidth={2}
          dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: '#151615' }} type="monotone" isAnimationActive={false} />)}
      </LineChart></ResponsiveContainer>
    </div>
  </div>
}

function TrialFeed({ trials }: { trials: Trial[] }) {
  const [expanded, setExpanded] = useState(false)
  const rows = trials.slice(expanded ? 0 : -12).reverse()
  return <Panel title="Trial feed" subtitle="Flagsmith assignments and hidden pytest outcomes" action={trials.length > 12 &&
    <button className="button secondary" onClick={() => setExpanded(value => !value)}>{expanded ? 'Latest trials' : 'Show all trials'}</button>}>
    {!trials.length ? <Empty title="No trials recorded" detail="Completed trials appear here as the arena runs." /> :
      <div className="table-wrap"><table><thead><tr><th>Trial</th><th>Task</th><th>Genome</th><th>Result</th><th className="num">Tokens</th><th className="num">Latency</th></tr></thead><tbody>
        {rows.map(trial => <tr key={trial.id}><td className="mono">#{trial.ordinal}</td><td>{words(trial.task_id)} <span className="task-difficulty">{trial.difficulty}</span></td>
          <td className="mono">{trial.genome_id ?? '—'}</td><td><Chip tone={trial.passed ? 'lime' : 'red'}>{trial.passed ? <Check size={13} /> : <X size={13} />}{trial.passed ? 'Passed' : words(trial.category)}</Chip></td>
          <td className="mono num">{number(trial.tokens)}</td><td className="mono num">{trial.latency_ms == null ? '—' : `${(trial.latency_ms / 1000).toFixed(2)} s`}</td></tr>)}
      </tbody></table></div>}
  </Panel>
}

function StrategyMetrics({ data, snapshot }: { data: State; snapshot: Snapshot | null }) {
  const arms = snapshot?.arms ?? []
  const scored = arms.filter(arm => arm.pass_rate != null)
  const leader = scored.length > 1 ? scored.reduce((best, arm) => (arm.pass_rate ?? 0) > (best.pass_rate ?? 0) ? arm : best) : undefined
  const champion = arms.find(arm => arm.genome_id === data.champion_id)
  const leaderAhead = !!leader && !!champion && leader.genome_id !== champion.genome_id && (leader.pass_rate ?? 0) > (champion.pass_rate ?? 0)
  return <Panel title="Strategy metrics" subtitle="Current arena assignments" className="strategy-panel">
    {!snapshot ? <Empty title="Loading strategies" detail="Retrieving arm metrics for this arena." icon={<BarChart3 size={22} />} /> :
      !arms.length ? <Empty title="No strategy metrics" detail="Metrics appear after the first trial is scored." icon={<BarChart3 size={22} />} /> : <>
        <div className="strategy-head" aria-hidden><span>Strategy</span><span>Pass rate</span></div>
        <ul className="strategy-list">{arms.map((arm, i) => {
          const genome = data.genomes.find(item => item.id === arm.genome_id)
          const deployed = arm.genome_id === data.champion_id
          return <li className="strategy" key={arm.genome_id}>
            <span className="arm-marker" style={{ background: colors[i] }} aria-hidden />
            <div className="strategy-main">
              <strong>{genome?.name ?? arm.genome_id}</strong>
              <span className="strategy-meta mono">{arm.genome_id} · {number(arm.n)} trials</span>
              {(deployed || (leaderAhead && leader?.genome_id === arm.genome_id)) && <span className="strategy-tags">
                {deployed && <span className="tag tag-dark"><Trophy size={11} />Deployed</span>}
                {leaderAhead && leader?.genome_id === arm.genome_id && <span className="tag tag-violet"><ArrowUpRight size={11} />Highest recorded</span>}
              </span>}
            </div>
            <div className="strategy-value mono"><strong>{percent(arm.pass_rate)}</strong><span>{number(arm.mean_tokens, 1)} tok/task</span></div>
          </li>
        })}</ul>
        {leaderAhead && <p className="strategy-note"><Info size={14} aria-hidden /><span><strong className="mono">{leader!.genome_id}</strong> recorded the higher pass rate
          ({percent(leader!.pass_rate)} vs {percent(champion!.pass_rate)}). <strong className="mono">{champion!.genome_id}</strong> remains deployed until a release is approved.</span></p>}
      </>}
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
  const names = Object.fromEntries(data.genomes.map(genome => [genome.id, genome.name]))
  return <div className="page-stack">
    <div className="glass arena-banner"><div className="banner-context"><div className="banner-icon"><FlaskConical size={19} /></div><div className="min-w-0">
      <h2 className="mono">{arena ? arena.id : 'No arena runs'}</h2><p className="mono">{arena ? champion?.settings.model : 'Choose challengers and lock the trial plan.'}</p></div></div>
      <div className="banner-actions">{arena && <Chip tone={statusTone(arena.status)}><span className="dot" />{words(arena.status)}</Chip>}<FlagsmithLink href={arena?.experiment_url} />
        <button className="button primary" disabled={active} aria-expanded={creating} title={active ? 'An arena already owns the environment' : undefined} onClick={() => setCreating(value => !value)}>
          {creating ? <X size={16} /> : <Plus size={16} />}{creating ? 'Close' : 'New arena'}</button></div>
    </div>
    {active && !creating && <p className="hint">New arenas are unavailable while an arena is running or a release is pending.</p>}
    {creating && <StartForm data={data} onDone={async id => { setArenaId(id); await refresh(); setCreating(false) }} />}
    {arena?.reason && ['interrupted', 'awaiting_results', 'closing'].includes(arena.status) && <Notice error>{arena.reason}</Notice>}
    {streamError && <Notice error>{streamError}</Notice>}
    <MetricsStrip items={[
      { label: 'Champion', value: data.champion_id, detail: champion?.name ?? 'Serving strategy', icon: <Trophy size={15} />, accent: true },
      { label: 'Trials recorded', value: number(received), suffix: arena ? `/ ${number(arena.size)}` : undefined,
        detail: arena ? `of ${number(arena.size)} planned trials` : 'Awaiting first experiment', icon: <Activity size={15} />,
        progress: arena && received != null ? received / arena.size : null },
      { label: 'Token budget', value: number(arena?.policy.token_budget), detail: 'Completion tokens per task', icon: <CircleDollarSign size={15} /> },
      { label: 'Win threshold', value: percent(arena?.policy.win_probability, 0), detail: 'Policy minimum to advance', icon: <ShieldCheck size={15} /> },
    ]} />
    <div className="arena-grid">
      <Panel title="Running pass rate" subtitle="Cumulative hidden-test success by genome" className="dark chart-panel"
        action={<Chip tone={streamOpen ? 'lime' : 'neutral'}><Radio size={13} />{streamOpen ? 'Streaming' : 'Recorded'}</Chip>}>
        <RunningChart snapshot={snapshot} names={names} />
      </Panel>
      <StrategyMetrics data={data} snapshot={snapshot} />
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
        <CartesianGrid stroke="#e6e4df" vertical={false} /><XAxis dataKey="id" tick={lightAxis} axisLine={false} tickLine={false} />
        <YAxis domain={[0, Math.max(decision.policy.token_budget, ...data.map(arm => arm.tokens ?? 0)) * 1.13]} tickFormatter={v => number(v)} tick={lightAxis} axisLine={false} tickLine={false} />
        <Tooltip contentStyle={chartStyle} itemStyle={{ color: '#1d1e1c' }} cursor={{ fill: 'rgba(30,30,28,.04)' }} formatter={value => typeof value === 'number' ? number(value, 1) : '—'} />
        <ReferenceLine y={decision.policy.token_budget} stroke="#2b2c29" strokeDasharray="5 4" label={{ position: 'insideTopRight', value: 'Budget', fill: '#2b2c29', fontSize: 12 }} />
        <Bar dataKey="tokens" name="Tokens per task" fill="#9d8ce0" radius={[7, 7, 0, 0]} maxBarSize={52} isAnimationActive={false} />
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
    {arena?.decision ? <DecisionView decision={arena.decision} /> : <div className="glass"><Empty title="No selection decision yet" detail={arena?.reason ?? 'PatchReplay evaluates policy after all planned trials complete.'} icon={<FlaskConical size={23} />} /></div>}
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
