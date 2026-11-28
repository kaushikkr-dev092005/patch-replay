import { ArrowDownToLine, ArrowRight, ArrowUpRight, Check, ChevronRight, CircleHelp, Dna, FlaskConical, GitCompareArrows, GitPullRequest, LockKeyhole, Menu, RotateCcw, ShieldCheck, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react'
import './patchreplay.css'

type CheckResult = { status: string; log: string; ms: number }
type Outcome = { category: string; passed: boolean; reason?: string; checks: Record<string, CheckResult>; test_ms: number | null }
type Attempt = { id: string; strategy: string; result: (Outcome & { patch: string; tokens: number | null; inference_ms: number | null }) | null }
type Bug = { id: string; pr: number; title: string; problem: string; split: string; base: string; fix: string; url: string; repository: string; test: string; existing_test: string; targets: string[]; historical?: { before: Outcome; after: Outcome; verified: boolean }; attempts?: Attempt[] }
const buckets = { both: 'Both fixed', current_only: 'Fixes lost', challenger_only: 'Fixes gained', neither: 'Neither fixed', unresolved: 'Unresolved' }
type Bucket = keyof typeof buckets
const summaryBuckets = ['both', 'current_only', 'challenger_only', 'neither'] as const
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
const unavailable = new Set(['runner_failure', 'inference_failure', 'assignment_failure'])
const strategies = [{ role: 'Current strategy', key: 'current' }, { role: 'Challenger', key: 'challenger' }] as const

async function request<T>(path = '', body?: object, token?: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/patchreplay${path}`, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Darwin-Approval': token } : {}) }, body: JSON.stringify(body), signal,
  } : { signal })
  const data = await response.json()
  if (!response.ok) {
    const validation = Array.isArray(data.detail) ? data.detail.map(({ msg }: { msg: string }) => msg).filter(Boolean).join(' ') : ''
    throw new Error(typeof data.detail === 'string' ? data.detail : validation || 'PatchReplay could not complete the request.')
  }
  return data as T
}

function openSection(id: string) {
  const section = document.getElementById(id)
  section?.focus({ preventScroll: true })
  section?.scrollIntoView({ block: 'start' })
}

function WorkspaceNav({ showRelease, close }: { showRelease: boolean; close?: () => void }) {
  function go(event: MouseEvent<HTMLAnchorElement>, id: string) {
    event.preventDefault()
    close?.()
    requestAnimationFrame(() => openSection(id))
  }

  return <>
    <a className="pr-brand" href="#home"><span className="pr-mark"><Dna size={19} aria-hidden="true" /></span><span className="pr-brand-text"><small>Workspace</small><strong>PatchReplay</strong></span></a>
    <nav className="pr-nav" aria-label="Workspace navigation">
      <a aria-current="page" href="#patchreplay" title="Upgrade review" onClick={close}><GitCompareArrows size={16} aria-hidden="true" /><span>Upgrade review</span></a>
      <a href="#arena" title="Strategy lab"><FlaskConical size={16} aria-hidden="true" /><span>Strategy lab</span></a>
      <div className="pr-nav-divider" />
      <a href="#patch-evidence" title="Bug evidence" onClick={event => go(event, 'patch-evidence')}><GitPullRequest size={16} aria-hidden="true" /><span>Bug evidence</span></a>
      {showRelease && <a href="#patch-release" title="Release decision" onClick={event => go(event, 'patch-release')}><ShieldCheck size={16} aria-hidden="true" /><span>Release decision</span></a>}
    </nav>
  </>
}

function observed(bug: Bug, strategy?: string) {
  const result = bug.attempts?.find(item => item.strategy === strategy)?.result
  if (!result) return { tone: 'missing', label: 'Missing evidence', detail: 'No observed result' }
  if (unavailable.has(result.category)) return { tone: 'missing', label: 'Unresolved', detail: words(result.category) }
  if (result.passed) return { tone: 'verified', label: 'Verified fix', detail: 'Verified fix' }
  return { tone: 'failed', label: 'Failed attempt', detail: words(result.category) }
}

function OutcomeMark({ tone }: { tone: string }) {
  return <span className={`pr-outcome-mark pr-${tone}`} aria-hidden="true">
    {tone === 'verified' && <Check size={13} strokeWidth={2.4} />}{tone === 'failed' && <X size={13} strokeWidth={2.1} />}
  </span>
}

function ReplayMatrix({ bugs, campaign, selected, split, sealedOpen, changeSplit, openBug }: {
  bugs: Bug[]; campaign?: Campaign | null; selected?: string; split: 'public' | 'sealed'; sealedOpen: boolean;
  changeSplit: (split: 'public' | 'sealed') => void; openBug: (id: string) => void;
}) {
  const [tip, setTip] = useState<{ left: number; top: number; issue: number; role: string; result: string } | null>(null)

  useEffect(() => {
    function hide() { setTip(null) }
    window.addEventListener('scroll', hide, { passive: true, capture: true })
    window.addEventListener('resize', hide)
    return () => { window.removeEventListener('scroll', hide, true); window.removeEventListener('resize', hide) }
  }, [])

  function show(target: HTMLButtonElement, issue: number, role: string, result: string) {
    const rect = target.getBoundingClientRect()
    setTip({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 218)),
      top: rect.bottom + 61 > window.innerHeight ? Math.max(4, rect.top - 58) : rect.bottom + 7, issue, role, result })
  }

  return <section className="pr-panel pr-matrix" aria-labelledby="pr-matrix-title">
    <header className="pr-panel-strip"><h2 id="pr-matrix-title">Replay outcomes</h2></header>
    <div className="pr-matrix-body">
      <div className="pr-matrix-tools">
        <ul className="pr-legend" aria-label="Outcome legend">
          {([['verified', 'Verified fix'], ['failed', 'Failed attempt'], ['missing', 'Missing evidence']] as const).map(([tone, label]) => <li key={tone}><OutcomeMark tone={tone} />{label}</li>)}
        </ul>
        <div className="pr-tabs" role="group" aria-label="Replay splits">
          <button type="button" aria-pressed={split === 'public'} onClick={() => changeSplit('public')}>Public replay</button>
          <button type="button" aria-pressed={split === 'sealed'} onClick={() => changeSplit('sealed')}>{!sealedOpen && <LockKeyhole size={13} aria-hidden="true" />} Sealed check</button>
        </div>
      </div>
      {bugs.length ? <div className="pr-matrix-scroll" role="region" aria-label="Replay outcome matrix" tabIndex={0}><table>
        <thead><tr><th scope="col">Strategy</th>{bugs.map(bug => <th scope="col" key={bug.id}>
          <button className="pr-issue-cell" type="button" aria-label={`Open evidence for issue #${bug.pr}`} aria-pressed={selected === bug.id} onClick={() => openBug(bug.id)}>#{bug.pr}</button>
        </th>)}</tr></thead>
        <tbody>{strategies.map(({ key, role }) => <tr key={key}><th scope="row">{role}</th>{bugs.map(bug => {
          const result = observed(bug, campaign?.plan[key])
          const description = result.label === result.detail ? result.label : `${result.label} · ${result.detail}`
          return <td key={bug.id}><button type="button" className="pr-matrix-cell" aria-label={`#${bug.pr}, ${role}, ${description}. Open evidence.`}
            aria-pressed={selected === bug.id} onClick={() => { setTip(null); openBug(bug.id) }}
            onMouseEnter={event => show(event.currentTarget, bug.pr, role, description)} onMouseLeave={() => setTip(null)}
            onFocus={event => show(event.currentTarget, bug.pr, role, description)} onBlur={() => setTip(null)}
            onKeyDown={event => { if (event.key === 'Escape') setTip(null) }}><OutcomeMark tone={result.tone} /></button></td>
        })}</tr>)}</tbody>
      </table></div> : <p className="pr-matrix-empty">{split === 'sealed' && !sealedOpen ? 'The sealed bug list opens after both strategies finish the unseen checks.' : 'No replay bugs are available for this run.'}</p>}
    </div>
    {tip && <div className="pr-tooltip" role="tooltip" style={{ left: tip.left, top: tip.top }}><strong>#{tip.issue} · {tip.role}</strong><span>{tip.result}</span></div>}
  </section>
}

function EvidenceList({ bugs, campaign, outcomes, selected, openBug }: {
  bugs: Bug[]; campaign?: Campaign | null; outcomes: Map<string, Bucket>; selected?: string; openBug: (id: string) => void;
}) {
  return <div className="pr-evidence-scroll" role="region" aria-label="Bug outcomes table" tabIndex={0}><table className="pr-evidence-table">
    <thead><tr><th scope="col">Issue</th><th scope="col">Current strategy</th><th scope="col">Challenger</th><th scope="col">Outcome</th></tr></thead>
    <tbody>{bugs.map(bug => <tr key={bug.id} data-selected={bug.id === selected}>
      <th scope="row"><button type="button" aria-pressed={bug.id === selected} onClick={() => openBug(bug.id)}><code>#{bug.pr}</code><span>{bug.title}</span></button></th>
      {strategies.map(({ key }) => { const result = observed(bug, campaign?.plan[key]); return <td key={key}><span className="pr-evidence-result"><OutcomeMark tone={result.tone} />{result.label}</span></td> })}
      <td>{buckets[outcomes.get(bug.id) ?? 'unresolved']}</td>
    </tr>)}</tbody>
  </table></div>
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
    <header><div><p className="pr-eyebrow">{challenger ? 'Challenger' : 'Current'}</p><h3>{label}</h3></div>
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
  return <section id="patch-release" className="pr-panel pr-release" tabIndex={-1} aria-labelledby="pr-release-title">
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
  const drawer = useRef<HTMLDialogElement>(null)
  const pending = useRef<AbortController | null>(null)
  const refresh = useCallback(async () => {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    try {
      const next = await request<Dashboard>(run ? `?campaign=${encodeURIComponent(run)}` : '', undefined, undefined, controller.signal)
      if (!controller.signal.aborted) { setData(next); setError('') }
    } catch (failure) {
      if (!controller.signal.aborted) setError((failure as Error).message)
    }
  }, [run])
  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), 3000)
    return () => { window.clearInterval(timer); pending.current?.abort() }
  }, [refresh])
  useEffect(() => {
    const mobile = window.matchMedia('(max-width: 700px)')
    const closeOnDesktop = () => { if (!mobile.matches) drawer.current?.close() }
    mobile.addEventListener('change', closeOnDesktop)
    return () => mobile.removeEventListener('change', closeOnDesktop)
  }, [])

  const campaign = data?.campaign
  const cases = campaign?.bugs || data?.public_bugs || []
  const groups = split === 'public' ? campaign?.paired : campaign?.sealed
  const splitBugs = cases.filter(bug => bug.split === split)
  const outcomes = new Map<string, Bucket>()
  for (const key of Object.keys(buckets) as Bucket[]) {
    groups?.[key].forEach(id => outcomes.set(id, key))
  }
  const visible = filter ? splitBugs.filter(bug => outcomes.get(bug.id) === filter) : splitBugs
  const bug = visible.find(item => item.id === selected) || visible[0]
  const inProgress = Boolean(campaign && active.includes(campaign.status))
  function selectSplit(target: typeof split) { setSplit(target); setFilter(null); setSelected('') }
  function openFromMatrix(id: string) {
    if (filter && outcomes.get(id) !== filter) setFilter(null)
    setSelected(id)
    requestAnimationFrame(() => openSection('patch-bug-detail'))
  }
  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setBusy(true); setLaunchError('')
    try {
      const result = await request<{ id: string }>('/runs', Object.fromEntries([...fields].map(([key, value]) => [key, Number(value)])))
      selectSplit('public'); setRun(result.id)
    } catch (failure) { setLaunchError((failure as Error).message) } finally { setBusy(false) }
  }
  const source = error ? 'Disconnected' : campaign?.experiment?.reconciled ? 'Recorded Flagsmith' : campaign?.experiment ? 'Live Flagsmith' : data ? 'Local workspace' : 'Connecting'

  return <div className="pr-shell">
    <a className="pr-skip" href="#patch-content" onClick={event => { event.preventDefault(); openSection('patch-content') }}>Skip to content</a>
    <div className="pr-frame">
      <aside className="pr-sidebar"><div className="pr-sidebar-inner"><WorkspaceNav showRelease={Boolean(campaign)} /></div></aside>
      <div className="pr-workspace">
        <header className="pr-top">
          <button className="pr-button pr-drawer-toggle" type="button" aria-label="Open navigation" aria-haspopup="dialog" onClick={() => drawer.current?.showModal()}><Menu size={18} aria-hidden="true" /></button>
          <nav className="pr-breadcrumb" aria-label="Breadcrumb"><a href="#home">PatchReplay</a><span aria-hidden="true">/</span><span aria-current="page">Upgrade review</span></nav>
          <span className="pr-source" role="status" data-live={source === 'Live Flagsmith'} data-error={Boolean(error)}><i aria-hidden="true" />{source}</span>
        </header>
        <dialog className="pr-drawer" ref={drawer} aria-label="Workspace navigation" onClick={event => { if (event.target === event.currentTarget) drawer.current?.close() }}>
          <div className="pr-drawer-inner"><button className="pr-button pr-drawer-close" type="button" aria-label="Close navigation" onClick={() => drawer.current?.close()}><X size={18} aria-hidden="true" /></button>
            <WorkspaceNav showRelease={Boolean(campaign)} close={() => drawer.current?.close()} /></div>
        </dialog>
        <main className="pr-main" id="patch-content" tabIndex={-1}>
          <section className="pr-run" aria-label="Comparison runs">
            <div className="pr-run-row">
              <div className="pr-intro"><h1>Upgrade review</h1><p>{campaign ? <><code>{campaign.id}</code> <span className="pr-pill">{words(campaign.status)}</span></> : data ? 'No comparison recorded' : 'Loading comparison'}</p></div>
              <div className="pr-run-actions">
                {!!data?.history.length && <div className="pr-select"><label htmlFor="patch-run-select">Run</label>
                  <select id="patch-run-select" value={campaign?.id || ''} onChange={event => { selectSplit('public'); setRun(event.target.value) }}>
                    {data.history.map(item => <option key={item.id} value={item.id}>{item.id} · {words(item.status)}</option>)}</select>
                </div>}
                {campaign && <button className="pr-button" type="button" onClick={() => openSection('patch-release')}>Release decision <ChevronRight size={15} aria-hidden="true" /></button>}
              </div>
            </div>
            {error && <p className="pr-error" role="alert">{error} <button type="button" onClick={() => void refresh()}>Retry</button></p>}
            {inProgress && campaign && <div className="pr-progress" aria-live="polite">{Object.entries(campaign.progress).map(([phase, count]) => <span key={phase}>{phase} <strong>{count.finished}/{count.planned}</strong></span>)}</div>}
            {campaign?.reason && <p className="pr-error">{campaign.reason}</p>}
            <details className="pr-log"><summary>Start a frozen comparison</summary><form className="pr-form" onSubmit={event => void start(event)}>
              <label>Randomized attempts<input name="randomized_attempts" type="number" defaultValue={120} min={0} max={240} /></label><label>Completion-token ceiling<input name="token_ceiling" type="number" defaultValue={850} min={150} max={1500} /></label>
              <label>Minimum per arm<input name="minimum_arm" type="number" defaultValue={50} min={5} max={120} /></label><label>Maximum tokens per verified fix<input name="max_tokens_per_fix" type="number" defaultValue={3000} min={100} max={100000} /></label>
              <p className="pr-form-wide">Both strategies use the same model, tools, seed and ceiling. Use zero randomized attempts for paired checks alone.</p>
              <button className="pr-button pr-primary" disabled={inProgress || busy}>{busy ? 'Freezing…' : 'Freeze and run'}</button></form></details>
            {launchError && <p className="pr-error" role="alert">{launchError}</p>}
          </section>
          <section className="pr-buckets" aria-label={`${split === 'public' ? 'Public replay' : 'Sealed check'} summary`}>
            {summaryBuckets.map(key => <button key={key} type="button" className={`pr-bucket pr-${key}`} aria-pressed={filter === key} aria-controls="patch-evidence" onClick={() => { setFilter(filter === key ? null : key); setSelected('') }}>
              <span className="pr-bucket-face"><span>{buckets[key]}</span><strong>{format(groups?.[key].length)}</strong>{filter === key && <Check className="pr-bucket-check" size={15} aria-hidden="true" />}</span>
              <span className="pr-bucket-footer">View bugs <ArrowRight size={14} aria-hidden="true" /></span>
            </button>)}
          </section>
          <ReplayMatrix key={`${campaign?.id ?? 'workspace'}/${split}`} bugs={splitBugs} campaign={campaign} selected={bug?.id} split={split} sealedOpen={Boolean(campaign?.sealed)} changeSplit={selectSplit} openBug={openFromMatrix} />
          <section id="patch-evidence" className="pr-pairs" aria-labelledby="pr-evidence-title" tabIndex={-1}>
            <div className="pr-section-head"><div><h2 id="pr-evidence-title">Bug evidence</h2><p aria-live="polite">{filter ? `${buckets[filter]} · ${visible.length} of ${splitBugs.length} bugs` : `${splitBugs.length} ${splitBugs.length === 1 ? 'bug' : 'bugs'} in ${split === 'public' ? 'public replay' : 'sealed check'}`}</p></div>
              <div className="pr-actions">
                {!!groups?.unresolved.length && filter !== 'unresolved' && <button className="pr-button" type="button" onClick={() => { setFilter('unresolved'); setSelected('') }}>Unresolved ({groups.unresolved.length})</button>}
                {filter && <button className="pr-button" type="button" onClick={() => setFilter(null)}>Show all bugs</button>}
              </div>
            </div>
            {visible.length > 0 ? <EvidenceList bugs={visible} campaign={campaign} outcomes={outcomes} selected={bug?.id} openBug={setSelected} /> :
              <div className="pr-panel pr-empty"><CircleHelp size={18} aria-hidden="true" /> {split === 'sealed' && !groups ? 'Sealed evidence is locked while checks are pending.' : filter ? 'No bugs match this outcome.' : 'No bugs in this run.'}</div>}
            {bug && <div className="pr-bug-detail" id="patch-bug-detail" tabIndex={-1}>
              <Historical bug={bug} />
              {campaign && <div className="pr-candidates" aria-label="Side-by-side patches">{[campaign.plan.current, campaign.plan.challenger].map((key, index) => <Candidate key={`${campaign.id}/${bug.id}/${key}`} label={campaign.arms[key].label} challenger={index === 1} attempt={bug.attempts?.find(item => item.strategy === key)} />)}</div>}
            </div>}
          </section>
          {campaign && <Release key={campaign.id} campaign={campaign} refresh={refresh} />}
          <footer className="pr-footer"><Check size={15} /> Git-pinned source · Protected tests · Recorded release evidence</footer>
        </main>
      </div>
    </div>
  </div>
}
