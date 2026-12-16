import type { Check, EvidenceKey, Policy } from './sources.ts';
import type { Evidence } from './observations.ts';
import type { route } from './routing.ts';
import type { assess } from './complexity.ts';
import type { ladderFor, pickModel } from './ladder.ts';

export type Files = Record<string, string>;
export type Identity = Pick<EvidenceKey, 'run_id' | 'contract_rev' | 'attempt' | 'candidate_ref'>;
export type ExternalRun = Omit<EvidenceKey, 'external_id'> & { key: string; external_id: string | number | null };
export type Requirement = { id: string; expected: string; sources: string[] };
export interface Contract {
  goal: string;
  base_ref: string;
  scope: { write: string[]; protected: string[]; environments: string[] };
  budget: { seconds: number; repairs: number };
  requirements: Requirement[];
  checks: (Check & { covers: string[]; mandatory: boolean })[];
}
export interface Review {
  items: (Requirement & { origin: 'confirmed' | 'invariant' | 'proposal'; observed: string; verification: string })[];
  gaps: {kind: string; requirement_ids: string[]; evidence: string[]; impact: string}[];
  proposed: {expected: string; rationale: string; source_refs: string[]}[];
  questions: {decision: string; alternatives: string[]; impact: string}[];
  outcome: 'ready' | 'needs_decision' | 'needs_evidence';
}
export interface ExecutorReply {
  status: 'done' | 'blocked' | 'needs_decision';
  summary: string;
  changes: {path: string; content: string}[];
}
export const efforts = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = typeof efforts[number];
export interface Plan {
  parallel?: boolean;
  task_profile?: Parameters<typeof assess>[0]['plan']['task_profile'];
  effort?: Effort;
  cwd: string;
  intent: string;
  request?: string;
  contract?: Contract;
  files?: Files;
  sources?: Record<string, Policy>;
  decisions?: string[];
  write_grant?: string[];
  risk_review?: boolean;
  ambiguous?: boolean;
  blocker?: string;
  question?: string;
  bounds?: string;
  stop?: string;
  jev?: Parameters<typeof route>[1];
  model_preset?: string;
}
export type Role = 'review' | 'research' | 'executor';
export type EventType = 'approve' | 'review' | 'research' | 'TASK_DONE' | 'evidence' | 'finish' | 'repair' | 'interrupt';
export type Choice = ReturnType<typeof pickModel>;
export type Assessment = ReturnType<typeof assess>;
export type Selection = Assessment & Partial<Omit<Choice, 'id'>> & {
  model: string | null; fallback: string | null; estimated_usd?: number | null; effort?: Effort;
};
export interface Metric {
  model?: string | null;
  role: string;
  cost: number | null;
  uncached_input?: number | null;
  cached_input?: number | null;
  cache_write?: number | null;
  input_total?: number | null;
  output?: number | null;
  seconds?: number | null;
  window_growth?: number | null;
}
export type Failures = Record<string, {covers: string[]; observed: Evidence['observed']}>;
export interface Run extends Identity {
  plan: Plan;
  contract: Contract | null;
  state: string;
  intent: string;
  previous?: string;
  reason?: string;
  files: Files;
  history: Omit<Run, 'history'>[];
  reviews: Review[];
  questions: (string | Review['questions'][number])[];
  seen: string[];
  started: number;
  deadline: number;
  finished?: number;
  ladder: ReturnType<typeof ladderFor>;
  routing: Awaited<ReturnType<typeof route>>[1];
  pending: {token: string; key: Identity; role: Role; complexity: Assessment; choice: Choice; started: number} | null;
  last_model?: Selection & {role: string};
  evidence: Record<string, Evidence>;
  evidence_refs: Record<string, string>;
  external_run_refs: Record<string, ExternalRun>;
  failures?: Failures;
  delta?: Record<'new' | 'changed' | 'remaining', Failures>;
  unknown?: string[];
  result?: {conclusion: string; sources: string[]; unknown: string[]};
  metrics: Metric[];
  audit?: {false_acceptance: boolean; unnecessary_questions: number};
}
