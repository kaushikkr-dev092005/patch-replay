import { ArrowRight, FileDiff, GitFork, History, RotateCcw, ShieldCheck } from 'lucide-react'
import { Background, BackgroundVariant, Handle, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { post, request, type GenomeDetail, type Proposal, type State } from './api'
import { Chip, Empty, FlagsmithLink, Notice, number, Panel, percent, statusTone, timestamp, words } from './ui'

type GenomeNode = Node<{ label: string; status: string; selected: boolean; parent: boolean; children: boolean }, 'genome'>

function FlowGenome({ id, data }: NodeProps<GenomeNode>) {
  return <div className={`flow-genome node-${statusTone(data.status)} ${data.selected ? 'is-selected' : ''}`}>
    {data.parent && <Handle type="target" position={Position.Top} isConnectable={false} />}
    <div><span className="mono">{id}</span><Chip tone={statusTone(data.status)}>{data.status}</Chip></div>
    <strong>{data.label}</strong>
    {data.children && <Handle type="source" position={Position.Bottom} isConnectable={false} />}
  </div>
}

const nodeTypes = { genome: FlowGenome }

function servedGenomes(releases: State['releases']) {
  return new Set(releases.filter(release => release.status === 'applied').flatMap(release => [release.before_id, release.after_id]))
}

function Diff({ text }: { text: string }) {
  return <pre className="diff" tabIndex={0} aria-label="Prompt diff">{text.split('\n').map((line, index) =>
    <span key={index} className={line.startsWith('+') ? 'add' : line.startsWith('-') ? 'remove' : 'neutral'}>{line || ' '}{'\n'}</span>)}</pre>
}

export function LineagePage({ data }: { data: State }) {
  const [selected, setSelected] = useState(data.champion_id)
  const [details, setDetails] = useState<GenomeDetail | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    setDetails(null)
    setError('')
    void request<GenomeDetail>(`/genomes/${selected}`).then(result => {
      if (current) setDetails(result)
    }).catch(failure => { if (current) setError(failure.message) })
    return () => { current = false }
  }, [selected, data.arenas[0]?.status])

  const { nodes, edges } = useMemo(() => {
    const byDepth: Record<number, string[]> = {}
    const depths: Record<string, number> = {}
    const genomeStatus: Record<string, string> = {}
    const served = servedGenomes(data.releases)
    for (const arena of [...data.arenas].reverse()) {
      for (const arm of arena.decision?.arms ?? []) genomeStatus[arm.genome_id] = arm.status
    }
    const edges: Edge[] = []
    for (const genome of data.genomes) {
      const depth = genome.parent_id ? (depths[genome.parent_id] ?? 0) + 1 : 0
      depths[genome.id] = depth
      const row = byDepth[depth] ??= []
      row.push(genome.id)
      if (genome.parent_id) edges.push({ id: `${genome.parent_id}-${genome.id}`, source: genome.parent_id, target: genome.id,
        style: { stroke: '#a9a8a2', strokeWidth: 1.5 }, type: 'smoothstep' })
    }
    const nodes: GenomeNode[] = data.genomes.map(genome => {
      const depth = depths[genome.id]
      const row = byDepth[depth]
      const previous = genomeStatus[genome.id]
      let status = previous ?? 'Candidate'
      if (genome.id === data.champion_id) status = 'Champion'
      else if (served.has(genome.id) || previous === 'Champion') status = 'Former champion'
      return { id: genome.id, type: 'genome', position: { x: (row.indexOf(genome.id) - (row.length - 1) / 2) * 231, y: depth * 139 },
        data: { label: genome.name, status, selected: selected === genome.id, parent: !!genome.parent_id,
          children: data.genomes.some(child => child.parent_id === genome.id) }, ariaLabel: `${genome.id} ${genome.name}, ${status}` }
    })
    return { nodes, edges }
  }, [data, selected])

  return <div className="page-stack">
    <div className="lineage-grid">
      <Panel title="Lineage tree" subtitle="Open a genome to inspect its evidence"
        action={<label className="label compact-select"><span className="sr-only">Inspect genome</span><select value={selected} onChange={e => setSelected(e.target.value)}>
          {data.genomes.map(genome => <option value={genome.id} key={genome.id}>{genome.id}</option>)}</select></label>}>
        {nodes.length ? <div className="lineage-canvas"><ReactFlow colorMode="light" nodes={nodes} edges={edges} nodeTypes={nodeTypes}
          fitView fitViewOptions={{ padding: 0.3, maxZoom: 1.05 }} nodesDraggable={false} nodesConnectable={false}
          onNodeClick={(_, node) => setSelected(node.id)} onSelectionChange={({ nodes }) => { if (nodes[0]) setSelected(nodes[0].id) }}>
          <Background gap={21} color="#c9c7c1" variant={BackgroundVariant.Dots} />
        </ReactFlow></div> : <Empty title="No genomes" detail="Genomes appear when the workspace initializes." />}
      </Panel>
      <Panel title="Genome inspector" subtitle={selected}>
        {error && <Notice error>{error}</Notice>}
        {!details && !error && <Empty title="Loading genome" detail="Retrieving strategy and evidence." icon={<GitFork size={22} />} />}
        {details && <div className="inspector"><h3>{details.name}</h3><p>{details.rationale}</p>
          <div className="inspector-meta mono">{details.settings.model}<br />{timestamp(details.created_at)}</div>
          {!!details.clusters.length && <ul className="clusters">{details.clusters.map(cluster => <li key={cluster}>{cluster}</li>)}</ul>}
          <h4>{details.prompt_diff ? 'Prompt diff' : 'Baseline prompt'}</h4>
          {details.prompt_diff ? <Diff text={details.prompt_diff} /> : <pre className="diff" tabIndex={0}>{details.prompt}</pre>}
        </div>}
      </Panel>
    </div>
    <Panel title="Recorded evidence" subtitle={details?.name}>
      {!details?.evidence.length ? <Empty title="No measured evidence" detail="Arena results are linked here after selection." icon={<FileDiff size={22} />} /> :
        <div className="table-wrap"><table><thead><tr><th>Arena</th><th>Status</th><th>Pass rate</th><th>Tokens per task</th><th>Win probability</th></tr></thead><tbody>
          {details.evidence.map(arm => <tr key={arm.arena_id}><td className="mono">{arm.arena_id}</td><td><Chip tone={statusTone(arm.status)}>{arm.status}</Chip></td>
            <td className="mono">{percent(arm.pass_rate)}</td><td className="mono">{number(arm.mean_tokens, 1)}</td><td className="mono">{percent(arm.win_probability)}</td></tr>)}
        </tbody></table></div>}
    </Panel>
  </div>
}

function ReviewForm({ path, label, genomeId, declinePath, refresh }: {
  path: string; label: string; genomeId?: string; declinePath?: string; refresh: () => Promise<void>
}) {
  const [who, setWho] = useState('')
  const [notes, setNotes] = useState('')
  const [token, setToken] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function submit(target: string, form: HTMLFormElement | null) {
    if (!form?.reportValidity()) return
    setError('')
    setLoading(true)
    try {
      await post(target, { who, notes, ...(genomeId ? { genome_id: genomeId } : {}) }, token)
      setToken('')
      await refresh()
    } catch (failure) { setError((failure as Error).message) }
    finally { setLoading(false) }
  }

  return <form className="form-stack review-form" onSubmit={event => event.preventDefault()}>
    <div className="form-grid"><label className="label">Reviewer name<input value={who} onChange={e => setWho(e.target.value)} required maxLength={100} /></label>
      <label className="label">Approval token<input type="password" value={token} onChange={e => setToken(e.target.value)} required autoComplete="off" /></label></div>
    <label className="label">Review notes<textarea value={notes} onChange={e => setNotes(e.target.value)} required maxLength={2000} rows={2} /></label>
    {error && <Notice error>{error}</Notice>}
    <div className="banner-actions"><button className="button primary" type="button" disabled={loading}
      onClick={event => void submit(path, event.currentTarget.form)}>{loading ? 'Applying…' : label} <ArrowRight size={16} /></button>
      {declinePath && <button className="button secondary" type="button" disabled={loading}
        onClick={event => void submit(declinePath, event.currentTarget.form)}>Decline</button>}</div>
  </form>
}

function ProposalCard({ proposal, approval, refresh }: {
  proposal: Proposal; approval?: State['approvals'][number]; refresh: () => Promise<void>
}) {
  const holdout = proposal.evidence.holdout
  return <article className="proposal"><div className="proposal-title"><div><h3>{proposal.genome_id} release proposal</h3><p className="mono">{proposal.arena_id}</p></div>
    <Chip tone={statusTone(proposal.status)}>{words(proposal.status)}</Chip></div>
    <p>{holdout.reason}</p>
    <div className="table-wrap"><table><thead><tr><th>Holdout genome</th><th>Passed</th><th>Pass rate</th><th>Tokens per task</th><th>Guardrails</th></tr></thead><tbody>
      {Object.entries(holdout.results).map(([id, result]) => <tr key={id}><td className="mono">{id}</td><td className="mono">{result.passes}/{result.n}</td>
        <td className="mono">{percent(result.pass_rate)}</td><td className="mono">{number(result.mean_tokens, 1)}</td><td className="mono">{number(result.guardrails)}</td></tr>)}
    </tbody></table></div>
    <details><summary>Trial evidence and prompt diff</summary>
      <div className="table-wrap"><table><thead><tr><th>Genome</th><th>Pass rate</th><th>95% interval</th><th>Win likelihood</th><th>Tokens/task</th><th>Guardrails</th></tr></thead><tbody>
        {proposal.evidence.arena.arms.map(arm => <tr className="mono" key={arm.genome_id}><td>{arm.genome_id}</td><td>{percent(arm.pass_rate)}</td>
          <td>{arm.interval ? `${percent(arm.interval[0])}–${percent(arm.interval[1])}` : '—'}</td><td>{percent(arm.win_probability)}</td>
          <td>{number(arm.mean_tokens, 1)}</td><td>{arm.guardrails}</td></tr>)}
      </tbody></table></div>
      <Diff text={proposal.evidence.prompt_diff} /><FlagsmithLink href={proposal.evidence.flagsmith_url} />
    </details>
    {approval && <Notice><strong>Approved by {approval.who}</strong><p>{timestamp(approval.when)} · {approval.notes}</p></Notice>}
    {proposal.status === 'awaiting_approval' && holdout.verified &&
      <ReviewForm path={`/proposals/${proposal.id}/approve`} declinePath={`/proposals/${proposal.id}/decline`}
        label={`Approve ${proposal.genome_id} release`} refresh={refresh} />}
  </article>
}

function PendingRelease({ id, refresh }: { id: string; refresh: () => Promise<void> }) {
  const [token, setToken] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function retry(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try { await post(`/releases/${id}/apply`, {}, token); setError(''); setToken(''); await refresh() }
    catch (failure) { setError((failure as Error).message) }
    finally { setBusy(false) }
  }
  return <form className="form-stack" onSubmit={event => void retry(event)}>
    <Notice>Release {id} is pending verification.</Notice>
    <label className="label">Approval token<input type="password" value={token} onChange={e => setToken(e.target.value)} required /></label>
    {error && <Notice error>{error}</Notice>}
    <div><button className="button secondary" disabled={busy}>{busy ? 'Verifying…' : 'Retry authorized release'}</button></div>
  </form>
}

export function ReleasesPage({ data, refresh }: { data: State; refresh: () => Promise<void> }) {
  const [target, setTarget] = useState('')
  const pending = data.releases.find(release => release.status === 'pending')
  const prior = [...servedGenomes(data.releases)].filter(id => id !== data.champion_id)
  const active = data.arenas.some(arena => arena.active_slot === 1)
  const rollbackTarget = prior.includes(target) ? target : prior[0]

  return <div className="page-stack">
    <div className="arena-grid release-grid">
      <Panel title="Release proposals" subtitle="Approval requires a verified holdout">
        {data.proposals.length ? <div className="proposals">{data.proposals.map(proposal => <ProposalCard key={proposal.id} proposal={proposal}
          approval={data.approvals.find(approval => approval.proposal_id === proposal.id)} refresh={refresh} />)}</div>
          : <Empty title="No release proposals" detail="Eligible genomes appear after holdout verification." icon={<ShieldCheck size={22} />} />}
      </Panel>
      <Panel title="Restore a champion" subtitle={`Currently serving ${data.champion_id}`}>
        {prior.length ? <div className="form-stack"><label className="label">Previous champion<select value={rollbackTarget} onChange={e => setTarget(e.target.value)}>
          {prior.map(id => <option value={id} key={id}>{id} · {data.genomes.find(genome => genome.id === id)?.name}</option>)}</select></label>
          {active || pending ? <Notice>Finish the active arena or apply the pending release first.</Notice> :
            <ReviewForm key={rollbackTarget} path="/releases/rollback" label={`Restore ${rollbackTarget}`} genomeId={rollbackTarget} refresh={refresh} />}</div>
          : <Empty title="No previous release" detail="A previously served genome becomes available here after promotion." icon={<RotateCcw size={22} />} />}
      </Panel>
    </div>
    <Panel title="Release ledger" subtitle="Human approvals and verified flag changes">
      {pending && <PendingRelease id={pending.id} refresh={refresh} />}
      {!data.releases.length ? <Empty title="No flag releases recorded" detail="Promotions and rollbacks are recorded here." icon={<History size={22} />} /> :
        <div className="table-wrap"><table><thead><tr><th>Release</th><th>Strategy</th><th>Reviewer</th><th>Status</th><th>Recorded at</th></tr></thead><tbody>
          {data.releases.map(item => <tr key={item.id}><td>{item.kind}</td><td className="mono"><span className="inline-flex items-center gap-2">{item.before_id}<ArrowRight size={14} />{item.after_id}</span></td>
            <td>{item.actor}<div className="table-note">{item.notes}</div></td><td><Chip tone={statusTone(item.status)}>{item.status}</Chip></td><td className="mono">{timestamp(item.created_at)}</td></tr>)}
        </tbody></table></div>}
    </Panel>
    <Panel title="Audit trail" subtitle="Arena transitions, reviews, and flag operations">
      {!data.audit.length ? <Empty title="No audit entries" detail="Workspace activity is recorded here." /> :
        <div className="table-wrap"><table><thead><tr><th>Action</th><th>Actor</th><th>Context</th><th>Time</th></tr></thead><tbody>
          {data.audit.map(item => <tr key={item.id}><td>{words(item.action)}</td><td>{item.actor}</td><td className="audit-detail"><span className="mono">{item.arena_id ?? 'Workspace'}</span>
            <div className="table-note">{typeof item.detail.reason === 'string' ? item.detail.reason : typeof item.detail.status === 'string' ? words(item.detail.status) : ''}</div></td><td className="mono">{timestamp(item.at)}</td></tr>)}
        </tbody></table></div>}
    </Panel>
  </div>
}
