export type Status = 'Champion' | 'Eligible' | 'Rejected' | 'Inconclusive'

export interface Policy {
  win_probability: number
  token_budget: number
}

export interface Metrics {
  n: number
  passes: number
  pass_rate: number | null
  interval: [number, number] | null
  mean_tokens: number | null
  measured_tokens: number
  guardrails: number
}

export interface Arm extends Metrics {
  genome_id: string
  model?: string
  role: 'control' | 'challenger'
  win_probability: number | null
  status: Status
  reason: string
}

export interface Decision {
  winner: string | null
  arms: Arm[]
  reason: string
  policy: Policy
  integrity_issue: string | null
  budget_effect?: { changed_winner: boolean; winner_without_budget: string | null; budget_only_rejections: string[] }
}

export interface Arena {
  id: string
  created_at: string
  finished_at: string | null
  champion_id: string
  challengers: string[]
  status: string
  size: number
  seed: number
  policy: Policy
  experiment_id: number | null
  experiment_url: string | null
  decision: Decision | null
  reason: string | null
  active_slot: number | null
}

export interface Trial {
  id: string
  task_id: string
  difficulty: string
  genome_id: string | null
  ordinal: number
  passed: boolean
  tokens: number | null
  latency_ms: number | null
  guardrail: boolean
  category: string
  completed_at: string
}

export interface Snapshot {
  arena: Arena
  trials: Trial[]
  arms: (Metrics & { genome_id: string })[]
}

export interface Genome {
  id: string
  name: string
  parent_id: string | null
  rationale: string
  clusters: string[]
  settings: { provider: string; model: string; temperature: number; seed: number; max_tokens: number }
  created_at: string
}

export interface GenomeDetail extends Genome {
  prompt: string
  prompt_diff: string | null
  evidence: (Arm & { arena_id: string; flagsmith_url: string | null })[]
}

export interface Proposal {
  id: string
  arena_id: string
  genome_id: string
  status: string
  evidence: {
    arena: Decision
    flagsmith_url: string | null
    prompt_diff: string
    holdout: { verified: boolean; reason: string; results: Record<string, Metrics>; control: string; challenger: string }
  }
}

export interface Release {
  id: string
  kind: 'promotion' | 'rollback'
  before_id: string
  after_id: string
  actor: string
  notes: string
  status: 'pending' | 'applied'
  created_at: string
}

export interface State {
  source: 'live' | 'sample'
  champion_id: string
  flag: string
  genomes: Genome[]
  arenas: Arena[]
  proposals: Proposal[]
  releases: Release[]
  approvals: { proposal_id: string; who: string; when: string; notes: string }[]
  audit: { id: number; at: string; arena_id: string | null; action: string; actor: string; detail: Record<string, unknown> }[]
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, init)
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}))
    throw new Error(typeof payload.detail === 'string' ? payload.detail : `Request failed (${response.status}).`)
  }
  return response.json()
}

export function post<T>(path: string, body: unknown = {}, token?: string) {
  return request<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Darwin-Approval': token } : {}) },
    body: JSON.stringify(body),
  })
}
