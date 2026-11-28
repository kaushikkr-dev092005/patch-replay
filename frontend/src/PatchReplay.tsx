import { ArrowDownToLine, ArrowRight, ArrowUpRight, Check, ChevronRight, CircleHelp, Dna, FlaskConical, GitCompareArrows, GitPullRequest, LockKeyhole, RotateCcw, ShieldCheck } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import './patchreplay.css'

type CheckResult = { status: string; log: string; ms: number }
type Outcome = { category: string; passed: boolean; reason?: string; checks: Record<string, CheckResult>; test_ms: number | null }
type Attempt = { id: string; strategy: string; result: (Outcome & { patch: string; tokens: number | null; inference_ms: number | null }) | null }
type Bug = { id: string; pr: number; title: string; problem: string; split: string; base: string; fix: string; url: string; repository: string; test: string; existing_test: string; targets: string[]; historical?: { before: Outcome; after: Outcome; verified: boolean }; attempts?: Attempt[] }
const buckets = { both: 'Both fixed', current_only: 'Fixes lost', challenger_only: 'Fixes gained', neither: 'Neither fixed', unresolved: 'Unresolved' }
type Bucket = keyof typeof buckets
type Groups = Record<Bucket, string[]>
type Totals = { attempts: number; distinct_bugs: number; fixes: number; tokens: number | null; tokens_per_fix: number | null; statuses: Record<string, number> }
type Flag = { enabled: boolean; value: string }
type Campaign = {
  id: string; status: string; created_at: string; reason: string | null; bugs: Bug[]; paired: Groups; sealed: Groups | null
  plan: { current: string; challenger: string; public_bugs: number; sealed_bugs: number; fingerprint: string; model_digest: string | null; settings: { model: string; seed: number; max_tokens: number }; strategies: Record<string, string>; policy: { minimum_per_arm: number; minimum_win: number; max_tokens_per_fix: number } }
  arms: Record<string, { label: string; randomized: Totals; public: Totals; sealed: Totals | null }>
  progress: Record<string, { finished: number; planned: number }>
  repeatability?: { case_id: string; title: string; pr: number; arms: Record<string, Totals> }[]
  experiment: { id: number; url: string; reconciled: boolean; before: Flag; counts?: Record<string, { n: number; sum: number }>; win_probability?: number | null; policy_close?: { after: Flag; at: string } } | null
  decision: { eligible: boolean; reasons: string[]; win_probability: number | null }
  review: { who: string; action: 'retain' | 'rollout'; status: string; notes: string; before: Flag; after: Flag | null; approved_at: string; applied_at?: string } | null
}
type Dashboard = { campaign: Campaign | null; public_bugs: Bug[]; history: { id: string; status: string }[] }

const format = (value: number | null | undefined) => value == null ? '—' : new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)
const percent = (value: number | null | undefined) => value == null ? '—' : `${format(value * 100)}%`
const words = (value: string) => value.replaceAll('_', ' ')
const active = ['frozen', 'verifying_history', 'paired', 'sealed', 'randomized']

async function request<T>(path = '', body?: object, token?: string): Promise<T> {
  const response = await fetch(`/api/patchreplay${path}`, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Darwin-Approval': token } : {}) }, body: JSON.stringify(body),
  } : undefined)
  const data = await response.json()
  if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'PatchReplay could not complete the request.')
  return data as T
}

function ResultLog({ title, check }: { title: string; check: CheckResult }) {
  return <details className="pr-log"><summary>{title}<span className={`pr-pill ${check.status === 'passed' ? 'pr-good' : 'pr-warn'}`}>{words(check.status)}</span></summary><pre>{check.log}</pre></details>
}

function Diff({ patch }: { patch: string }) {
  return <pre className="pr-diff" tabIndex={0} aria-label="Saved unified patch">{patch.trimEnd().split('\n').map((line, index) =>
    <span key={index} className={line.startsWith('@@') ? 'pr-hunk' : line.startsWith('+') ? 'pr-add' : line.startsWith('-') ? 'pr-remove' : undefined}>{line}{'\n'}</span>)}</pre>
}

function Candidate({ attempt, label, challenger }: { attempt?: Attempt; label: string; challenger?: boolean }) {
  const [rerun, setRerun] = useState<Outcome | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const result = attempt?.result
  async function replay() {
    if (!attempt) return
    setBusy(true); setError(''); setRerun(null)
    try { setRerun(await request<Outcome>(`/attempts/${attempt.id}/rerun`, {})) }
    catch (failure) { setError((failure as Error).message) }
    finally { setBusy(false) }
  }
  return <article className="pr-panel pr-candidate">
    <header><div><p className={`pr-eyebrow ${challenger ? 'pr-violet' : ''}`}>{challenger ? 'Challenger' : 'Current'}</p><h3>{label}</h3></div>
      {result && <span className={`pr-pill ${result.passed ? 'pr-good' : 'pr-warn'}`}>{result.passed ? 'Verified fix' : words(result.category)}</span>}
    </header>
    {result ? <>
      <div className="pr-inline-metrics"><span><strong>{format(result.tokens)}</strong> completion tokens</span><span><strong>{format(result.inference_ms == null ? null : result.inference_ms / 1000)}</strong> s inference</span><span><strong>{format(result.test_ms == null ? null : result.test_ms / 1000)}</strong> s tests</span></div>
      {result.patch ? <Diff patch={result.patch} /> : <p className="pr-empty">{result.reason || 'This attempt produced no applicable patch.'}</p>}
      {Object.entries(result.checks).map(([key, check]) => <ResultLog key={key} title={key === 'hidden' ? 'Historical regression test' : 'Required existing tests'} check={check} />)}
      {result.patch && <div className="pr-actions"><button className="pr-button" type="button" onClick={() => void replay()} disabled={busy}><RotateCcw size={14} />{busy ? 'Rerunning…' : 'Rerun test'}</button>
        <a className="pr-button" href={`/api/patchreplay/attempts/${attempt.id}/bundle`}><ArrowDownToLine size={14} /> Export replay</a></div>}
      {error && <p className="pr-error" role="alert">{error}</p>}
      {rerun && <div className="pr-rerun" aria-live="polite"><strong>Fresh rerun · {words(rerun.category)}</strong>{Object.entries(rerun.checks).map(([key, check]) => <ResultLog key={key} title={key === 'hidden' ? 'Regression test' : 'Existing tests'} check={check} />)}</div>}
    </> : <p className="pr-empty">The patch and test output will appear after the attempt finishes.</p>}
  </article>
}

function Historical({ bug }: { bug: Bug }) {
  return <article className="pr-panel pr-bug">
    <div className="pr-bug-heading"><div><p className="pr-eyebrow"><GitPullRequest size={14} /> Pallets / Click · #{bug.pr}</p><h2>{bug.title}</h2></div>
      <a className="pr-button" href={bug.url} target="_blank" rel="noreferrer">Original PR <ArrowUpRight size={14} /></a></div>
    <p>{bug.problem}</p>
    {bug.id === 'click-3299' && <div className="pr-example"><code>cli --help</code><ArrowRight size={14} /><span>Default object compared to an empty string</span><ArrowRight size={14} /><span>Equality raises during help rendering</span></div>}
    <div className="pr-proof">
      {([["Pre-fix revision", bug.base, bug.historical?.before], ["Merged fix", bug.fix, bug.historical?.after]] as const).map(([title, sha, outcome]) => <div key={sha}>
        <span>{title}</span><a href={`${bug.repository}/commit/${sha}`} target="_blank" rel="noreferrer"><code>{sha.slice(0, 10)}</code><ArrowUpRight size={12} /></a>
        <span className={`pr-pill ${outcome ? outcome.checks.hidden?.status === 'passed' ? 'pr-good' : 'pr-warn' : ''}`}>{outcome ? `Regression ${outcome.checks.hidden?.status ?? 'unavailable'}` : 'Awaiting verification'}</span>
      </div>)}
    </div>
    {bug.historical && <details className="pr-log"><summary>Historical verification output</summary><p>{bug.test}</p>
      <ResultLog title="Pre-fix regression" check={bug.historical.before.checks.hidden} />
      <ResultLog title="Merged-fix regression" check={bug.historical.after.checks.hidden} />
    </details>}
  </article>
}

function Release({ campaign, refresh }: { campaign: Campaign; refresh: () => Promise<void> }) {
  const { plan, arms, experiment, decision, review } = campaign
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [action, setAction] = useState<'retain' | 'rollout'>('retain')
  async function change(job: () => Promise<unknown>) {
    setBusy(true); setError('')
    try { await job(); await refresh() } catch (failure) { setError((failure as Error).message) } finally { setBusy(false) }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    void change(() => request(`/runs/${campaign.id}/review`, { who: fields.get('who'), notes: fields.get('notes'), action: review?.action || action }, String(fields.get('token'))))
  }
  const reviewable = experiment && ['awaiting_review', 'awaiting_results', 'interrupted', 'applying_review', 'policy_retained'].includes(campaign.status)
  return <section id="patch-release" className="pr-panel pr-release" aria-labelledby="pr-release-title">
    <div className="pr-bug-heading"><div><p className="pr-eyebrow"><ShieldCheck size={14} /> Release check</p><h2 id="pr-release-title">{review?.status === 'applied' ? review.action === 'retain' ? 'Current version retained' : 'Challenger rolled out' : experiment?.policy_close ? 'Current version retained' : campaign.status === 'paired_complete' ? 'Paired evidence only' : !experiment?.reconciled ? 'Awaiting experiment evidence' : decision.eligible ? 'Ready for maintainer review' : 'Keep the current version'}</h2></div>
      {experiment && <a className="pr-button" href={experiment.url} target="_blank" rel="noreferrer">Flagsmith #{experiment.id} <ArrowUpRight size={14} /></a>}</div>
    <div className="pr-table-wrap"><table><thead><tr><th>Evidence</th><th>Current · {arms[plan.current].label}</th><th>Challenger · {arms[plan.challenger].label}</th></tr></thead><tbody>
      <tr><th scope="row">Public paired fixes</th>{[plan.current, plan.challenger].map(key => <td key={key}>{arms[key].public.fixes} / {arms[key].public.distinct_bugs} bugs</td>)}</tr>
      <tr><th scope="row">Sealed fixes</th>{[plan.current, plan.challenger].map(key => <td key={key}>{arms[key].sealed ? `${arms[key].sealed.fixes} / ${arms[key].sealed.distinct_bugs} bugs` : '—'}</td>)}</tr>
      <tr><th scope="row">Regressions on distinct bugs</th><td>Control</td><td>{campaign.sealed ? `${campaign.paired.current_only.length} public · ${campaign.sealed.current_only.length} sealed` : 'Sealed check pending'}</td></tr>
      <tr><th scope="row">Existing-suite regressions on sealed attempts</th>{[plan.current, plan.challenger].map(key => <td key={key}>{arms[key].sealed ? arms[key].sealed.statuses.existing_test_regression ?? 0 : '—'}</td>)}</tr>
      <tr><th scope="row">Randomized verified fixes</th>{[plan.current, plan.challenger].map(key => <td key={key}>{arms[key].randomized.fixes} / {arms[key].randomized.attempts} attempts · {arms[key].randomized.distinct_bugs} distinct bugs</td>)}</tr>
      <tr><th scope="row">Flagsmith exposures / conversions</th>{['control', plan.challenger].map(key => <td key={key}>{format(experiment?.counts?.[key]?.n)} / {format(experiment?.counts?.[key]?.sum)}</td>)}</tr>
      <tr><th scope="row">Win probability</th><td>Control</td><td>{percent(decision.win_probability)}</td></tr>
      <tr><th scope="row">Completion tokens per verified randomized fix</th>{[plan.current, plan.challenger].map(key => <td key={key}>{format(arms[key].randomized.tokens_per_fix)}</td>)}</tr>
    </tbody></table></div>
    {!!campaign.repeatability?.length && <details className="pr-log"><summary>Repeat attempts by public bug</summary>
      <div className="pr-table-wrap"><table><thead><tr><th>Distinct bug</th><th>Current fixes / attempts</th><th>Challenger fixes / attempts</th></tr></thead><tbody>
        {campaign.repeatability.map(bug => <tr key={bug.case_id}><th scope="row">#{bug.pr} {bug.title}</th>
          {[plan.current, plan.challenger].map(key => <td key={key}>{bug.arms[key].fixes} / {bug.arms[key].attempts}</td>)}</tr>)}
      </tbody></table></div></details>}
    <div className="pr-decision"><span className="pr-eyebrow">Frozen criteria</span><ul>{decision.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul></div>
    <details className="pr-log"><summary><LockKeyhole size={14} /> Inspect frozen plan</summary><dl className="pr-plan">
      <div><dt>Common model</dt><dd>{plan.settings.model}</dd></div><div><dt>Completion-token ceiling</dt><dd>{plan.settings.max_tokens}</dd></div>
      <div><dt>Seed</dt><dd>{plan.settings.seed}</dd></div><div><dt>Minimum arm size</dt><dd>{plan.policy.minimum_per_arm}</dd></div>
      <div><dt>Win threshold</dt><dd>{percent(plan.policy.minimum_win)}</dd></div><div><dt>Max tokens per fix</dt><dd>{plan.policy.max_tokens_per_fix}</dd></div>
      <div><dt>Plan fingerprint</dt><dd><code>{plan.fingerprint}</code></dd></div>{plan.model_digest && <div><dt>Model digest</dt><dd><code>{plan.model_digest}</code></dd></div>}
      {[plan.current, plan.challenger].map(key => <div key={key}><dt>{arms[key].label}</dt><dd>{plan.strategies[key]}</dd></div>)}
    </dl></details>
    {experiment && <div className="pr-flag"><span>Flag before <code>{review?.before.value || experiment.before.value}</code></span><ArrowRight size={15} /><span>Flag after <code>{review?.after?.value || experiment.policy_close?.after.value || 'Awaiting decision'}</code></span></div>}
    {experiment?.policy_close && <p className="pr-review-note">Policy closed the experiment on control · {new Date(experiment.policy_close.at).toLocaleString()}</p>}
    {review?.status === 'applied' && <p className="pr-review-note">{review.who} · {new Date(review.applied_at || review.approved_at).toLocaleString()} · {review.notes}</p>}
    {campaign.status === 'awaiting_results' && <button className="pr-button" type="button" disabled={busy} onClick={() => void change(() => request(`/runs/${campaign.id}/analyze`, {}))}><RotateCcw size={14} /> Refresh Flagsmith results</button>}
    {reviewable && <details className="pr-log"><summary>Record maintainer decision</summary><form className="pr-form" onSubmit={submit}>
      <label>Decision<select value={review?.action || action} onChange={event => setAction(event.target.value as typeof action)} disabled={Boolean(review)}>
        <option value="retain">Retain current version</option><option value="rollout" disabled={!decision.eligible}>Approve rollout</option>
      </select></label><label>Reviewer<input name="who" required maxLength={100} defaultValue={review?.who} /></label>
      <label>Approval token<input name="token" type="password" required autoComplete="off" /></label>
      <label className="pr-form-wide">Reason<textarea name="notes" required maxLength={2000} defaultValue={review?.notes} /></label>
      <button className="pr-button pr-primary" type="submit" disabled={busy}>{busy ? 'Applying…' : review ? 'Retry recorded decision' : 'Record and verify decision'}</button>
    </form></details>}
    {error && <p className="pr-error" role="alert">{error}</p>}
  </section>
}

export default function PatchReplay() {
  const [data, setData] = useState<Dashboard | null>(null)
  const [run, setRun] = useState(() => new URLSearchParams(location.search).get('campaign') || '')
  const [split, setSplit] = useState<'public' | 'sealed'>('public')
  const [filter, setFilter] = useState<Bucket | null>(null)
  const [selected, setSelected] = useState('')
  const [error, setError] = useState('')
  const [launchError, setLaunchError] = useState('')
  const [busy, setBusy] = useState(false)
  const refresh = useCallback(async () => {
    try { setData(await request<Dashboard>(run ? `?campaign=${encodeURIComponent(run)}` : '')); setError('') }
    catch (failure) { setError((failure as Error).message) }
  }, [run])
  useEffect(() => { void refresh(); const timer = window.setInterval(() => void refresh(), 3000); return () => window.clearInterval(timer) }, [refresh])

  const campaign = data?.campaign
  const cases = campaign?.bugs || data?.public_bugs || []
  const groups = split === 'public' ? campaign?.paired : campaign?.sealed
  const visible = cases.filter(bug => bug.split === split && (!filter || groups?.[filter].includes(bug.id)))
  const bug = visible.find(item => item.id === selected) || visible[0]
  const inProgress = Boolean(campaign && active.includes(campaign.status))
  function selectSplit(target: typeof split) { setSplit(target); setFilter(null); setSelected('') }
  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setBusy(true); setLaunchError('')
    try {
      const result = await request<{ id: string }>('/runs', Object.fromEntries([...fields].map(([key, value]) => [key, Number(value)])))
      selectSplit('public'); setRun(result.id)
    } catch (failure) { setLaunchError((failure as Error).message) } finally { setBusy(false) }
  }
  return <div className="pr-shell">
    <a className="pr-skip" href="#patch-content" onClick={event => { event.preventDefault(); document.getElementById('patch-content')?.focus() }}>Skip to content</a>
    <header className="pr-top"><a className="pr-brand" href="#home"><span><Dna size={21} /></span> PatchReplay</a>
      <nav aria-label="Workflows"><a aria-current="page" href="#patchreplay"><GitCompareArrows size={16} /> Upgrade review</a><a href="#arena"><FlaskConical size={16} /> Strategy lab</a></nav>
      <span className="pr-pill"><i />{error ? 'Disconnected' : campaign?.experiment?.reconciled ? 'Recorded Flagsmith' : campaign?.experiment ? 'Live Flagsmith' : data ? 'Local workspace' : 'Connecting'}</span></header>
    <main className="pr-main" id="patch-content" tabIndex={-1}>
      <div className="pr-intro"><div><p className="pr-eyebrow"><GitCompareArrows size={15} /> Coding-agent upgrade review</p><h1>PatchReplay</h1><p>Which bugs will the upgrade fix, which fixes will you lose, and should you roll it out?</p></div>
        {campaign && <button className="pr-button" onClick={() => document.getElementById('patch-release')?.scrollIntoView({ behavior: 'auto' })}>Release decision <ChevronRight size={15} /></button>}</div>
      {error && <p className="pr-error" role="alert">{error} <button type="button" onClick={() => void refresh()}>Retry</button></p>}
      <section className="pr-panel pr-run" aria-label="Comparison runs">
        <div className="pr-run-row"><div><span className="pr-eyebrow">Comparison</span><p>{campaign ? <><code>{campaign.id}</code> <span className="pr-pill">{words(campaign.status)}</span></> : 'No comparison recorded'}</p></div>
          {!!data?.history.length && <label className="pr-select">Run<select value={campaign?.id || ''} onChange={event => { selectSplit('public'); setRun(event.target.value) }}>
            {data.history.map(item => <option key={item.id} value={item.id}>{item.id} · {words(item.status)}</option>)}</select></label>}</div>
        {inProgress && campaign && <div className="pr-progress" aria-live="polite">{Object.entries(campaign.progress).map(([phase, count]) => <span key={phase}>{phase} <strong>{count.finished}/{count.planned}</strong></span>)}</div>}
        {campaign?.reason && <p className="pr-error">{campaign.reason}</p>}
        <details className="pr-log"><summary>Start a frozen comparison</summary><form className="pr-form" onSubmit={event => void start(event)}>
          <label>Randomized attempts<input name="randomized_attempts" type="number" defaultValue={120} min={0} max={240} /></label><label>Completion-token ceiling<input name="token_ceiling" type="number" defaultValue={850} min={150} max={1500} /></label>
          <label>Minimum per arm<input name="minimum_arm" type="number" defaultValue={50} min={5} max={120} /></label><label>Maximum tokens per verified fix<input name="max_tokens_per_fix" type="number" defaultValue={3000} min={100} max={100000} /></label>
          <p className="pr-form-wide">Both strategies use the same model, tools, seed and ceiling. Use zero randomized attempts for paired checks alone.</p>
          <button className="pr-button pr-primary" disabled={inProgress || busy}>{busy ? 'Freezing…' : 'Freeze and run'}</button></form></details>
        {launchError && <p className="pr-error" role="alert">{launchError}</p>}
      </section>
      <section className="pr-pairs" aria-labelledby="pr-pairs-title"><div className="pr-section-head"><div><h2 id="pr-pairs-title">What changed?</h2><p>One matched attempt per strategy on each distinct bug.</p></div>
        <div className="pr-tabs" aria-label="Replay splits"><button aria-pressed={split === 'public'} onClick={() => selectSplit('public')}>Public replay</button><button aria-pressed={split === 'sealed'} onClick={() => selectSplit('sealed')}><LockKeyhole size={13} /> Sealed check</button></div></div>
        <div className="pr-buckets">{(Object.keys(buckets) as Bucket[]).filter(key => key !== 'unresolved' || Boolean(groups?.unresolved.length)).map(key => <button key={key} type="button" className={`pr-bucket pr-${key}`} aria-pressed={filter === key} onClick={() => { setFilter(filter === key ? null : key); setSelected('') }}>
          <span>{buckets[key]}</span><strong>{format(groups?.[key].length)}</strong><ChevronRight size={16} aria-hidden="true" /></button>)}</div>
        {visible.length > 0 && <nav className="pr-case-list" aria-label="Matching bugs">{visible.map(item => <button key={item.id} type="button" aria-pressed={bug?.id === item.id} onClick={() => setSelected(item.id)}><GitPullRequest size={14} /> #{item.pr} {item.title}</button>)}</nav>}
        {bug ? <>
          <Historical bug={bug} />
          {campaign && <div className="pr-candidates" aria-label="Side-by-side patches">{[campaign.plan.current, campaign.plan.challenger].map((key, index) => <Candidate key={`${campaign.id}/${bug.id}/${key}`} label={campaign.arms[key].label} challenger={index === 1} attempt={bug.attempts?.find(item => item.strategy === key)} />)}</div>}
        </> : <div className="pr-panel pr-empty"><CircleHelp size={18} /> {split === 'sealed' && !groups ? 'The sealed bug list opens after both strategies finish the unseen checks.' : 'No bugs in this group.'}</div>}
      </section>
      {campaign && <Release key={campaign.id} campaign={campaign} refresh={refresh} />}
      <footer className="pr-footer"><Check size={15} /> Git-pinned source · Protected tests · Recorded release evidence</footer>
    </main>
  </div>
}
