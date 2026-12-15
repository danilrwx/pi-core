import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { Ajv, type ValidateFunction } from 'ajv';
import type { Contract, EventType, ExecutorReply, Failures, Files, Identity, Review, Run } from './types.ts';
import type { Evidence } from './observations.ts';

export const DATA = process.env.FLOW_DATA ?? fileURLToPath(
  new URL('./data', import.meta.url));
const ajv = new Ajv({ ownProperties: true });
const validators = new Map<string, ValidateFunction>();

export function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

export function schema(name: string) {
  return JSON.parse(readFileSync(join(DATA, `${name}.schema.json`), 'utf8'));
}

type Documents = {contract: Contract; review: Review; executor: ExecutorReply; research: Run['result']; evidence: Evidence};
function validate<K extends keyof Documents>(name: K, value: unknown): asserts value is Documents[K] {
  if (!validators.has(name)) validators.set(name, ajv.compile(schema(name)));
  ensure(validators.get(name)!(value), `invalid ${name}`);
}

// Keep existing snapshot IDs: sorted keys, compact JSON, ASCII escapes.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort((a,b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    return `{${keys.map(k => `${canonical(k)}:${canonical((value as Record<string,unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value).replace(/[\x7f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4,'0')}`);
}

export function digest(value: unknown) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

export function snapshot(files: Files) {
  ensure(files && typeof files === 'object' && !Array.isArray(files) && Object.keys(files).length, 'empty workspace');
  let size = 0;
  for (const [path, content] of Object.entries(files)) {
    const parts = path.split('/');
    ensure(typeof content === 'string' && content.isWellFormed() && path.isWellFormed() &&
      !path.includes('\0') && !content.includes('\0') &&
      parts.every((part, i) => !['', '.', '..', '.git'].includes(part) &&
        (!i || !Object.hasOwn(files, parts.slice(0,i).join('/')))), 'invalid snapshot file');
    size += Buffer.byteLength(content);
  }
  ensure(size <= 65536, 'bundle too large');
  return `snapshot:${digest(files)}`;
}

function indexed<T extends {id: string}>(rows: T[]) {
  const map = new Map(rows.map(r => [r.id, r]));
  ensure(map.size === rows.length, 'duplicate id');
  return map;
}

export function contractRules(c: unknown, intent: string, files: Files, grant: string[] = []): asserts c is Contract {
  validate('contract', c);
  const { write, protected: protectedPaths, environments } = c.scope;
  if (intent === 'change') {
    ensure(write.length && Array.isArray(grant) && write.every(p => grant.includes(p) && !protectedPaths.includes(p)), 'write denied');
    ensure(snapshot(files) === c.base_ref, 'base mismatch');
  } else {
    ensure(!write.length && (/^git:[0-9a-f]{40}$/.test(c.base_ref) || snapshot(files) === c.base_ref), 'invalid verify base');
  }
  const requirements = indexed(c.requirements);
  const covered = new Set();
  for (const check of indexed(c.checks).values()) {
    ensure(check.covers.every(id => requirements.has(id)), 'unknown requirement');
    ensure(environments.includes(check.environment_ref), 'environment denied');
    if (check.mandatory) check.covers.forEach(id => covered.add(id));
    if (check.source === 'local:wt') ensure(c.base_ref.startsWith('snapshot:'), 'wt requires a text snapshot');
    if (check.source === 'stand') ensure(check.mandatory, 'cleanup cannot be optional');
  }
  ensure(covered.size === requirements.size, 'missing mandatory coverage');
}

export function identity({run_id, contract_rev, attempt, candidate_ref}: Identity) {
  return {run_id, contract_rev, attempt, candidate_ref};
}

function finish(s: Run) {
  ensure(s.contract, 'contract required');
  const failures = new Map<string, Failures[string]>();
  const unknown: string[] = [];
  const delta: NonNullable<Run['delta']> = {new: {}, changed: {}, remaining: {}};
  for (const {id, covers, mandatory} of s.contract.checks) {
    if (!mandatory) continue;
    const row = s.evidence[s.evidence_refs[id]];
    if (!row || row.check_id !== id || !equal(identity(row), identity(s)) || row.outcome === 'unknown') {
      unknown.push(id);
    } else if (row.outcome === 'fail') {
      const failure = {covers, observed: row.observed};
      failures.set(id, failure);
      const previous = s.failures ?? {};
      const group = !Object.hasOwn(previous, id) ? 'new' : equal(previous[id], failure) ? 'remaining' : 'changed';
      delta[group] = {...delta[group], [id]: failure};
    } else ensure(row.outcome === 'pass', 'invalid observation');
  }
  Object.assign(s, {unknown, delta, failures: Object.fromEntries(failures),
    state: unknown.length ? 'inconclusive' : failures.size ? 'needs_fix' : 'accepted'});
}

// Internal events only. Child replies never select their event type or source.
export function transition(state: Run, {key, id, type, data}: {
  key: Identity; id: string; type: EventType; data?: unknown;
}): Run {
  if (!equal(key, identity(state)) || state.seen.includes(id)) return state;
  const s = structuredClone(state);
  const phase = s.state;
  if (type === 'review' && ['requirements_review', 'second_review'].includes(phase)) {
    validate('review', data);
    const items = indexed(data.items);
    s.reviews.push(data);
    if (data.questions.length || data.outcome === 'needs_decision') {
      ensure(data.questions.length, 'a concrete decision is required');
      s.state = 'needs_decision';
    } else if (data.outcome !== 'ready' || data.gaps.length || !items.size) s.state = 'needs_evidence';
    else s.state = phase === 'requirements_review' && s.plan.risk_review ? 'second_review' : 'planned';
  } else if (type === 'approve' && phase === 'planned') {
    ensure(s.contract, 'contract required');
    const requirements = indexed(s.contract.requirements);
    for (const review of s.reviews) {
      const items = indexed(review.items);
      for (const req of requirements.values()) {
        const item = items.get(req.id);
        ensure(item?.expected === req.expected && item.origin !== 'proposal', 'resolve differences in a new revision');
      }
      ensure(review.items.every(i => i.origin !== 'confirmed' || requirements.has(i.id)), 'uncontracted requirement');
    }
    s.state = 'running';
  } else if (type === 'research' && phase === 'research') {
    validate('research', data);
    Object.assign(s, {state: 'researched', result: data});
  } else if (type === 'TASK_DONE' && phase === 'running') {
    const contract = s.contract;
    ensure(contract, 'contract required');
    validate('executor', data);
    if (data.status !== 'done') Object.assign(s, {state: data.status, reason: data.summary});
    else {
      const changes = new Map(data.changes.map(x => [x.path, x.content]));
      ensure(changes.size === data.changes.length && [...changes.keys()].every(p => contract.scope.write.includes(p)), 'unauthorized or duplicate change');
      const files = {...s.files, ...Object.fromEntries(changes)};
      const candidate_ref = snapshot(files);
      ensure(candidate_ref !== snapshot(s.files), 'no change');
      Object.assign(s, {candidate_ref, files, state: 'collecting_evidence'});
    }
  } else if (type === 'evidence' && phase === 'collecting_evidence') {
    ensure(s.contract, 'contract required');
    validate('evidence', data);
    const check = indexed(s.contract.checks).get(data.check_id);
    if (!check || !equal(identity(data), key) || Object.hasOwn(s.evidence_refs, data.check_id) ||
        check.expected !== data.expected || check.environment_ref !== data.environment_ref) return state;
    s.evidence_refs = {...s.evidence_refs, [check.id]: id};
    s.evidence = {...s.evidence, [id]: data};
  } else if (type === 'finish' && phase === 'collecting_evidence') finish(s);
  else if (type === 'repair' && phase === 'needs_fix' && s.intent === 'change') {
    ensure(s.contract && s.attempt <= s.contract.budget.repairs, 'repair budget exhausted');
    Object.assign(s, {attempt: s.attempt+1, state:'running', evidence_refs:{}, candidate_ref:null, external_run_refs:{}});
  } else if (type === 'interrupt' && !['accepted','interrupted'].includes(phase)) {
    Object.assign(s, {state:'interrupted', previous:phase});
  } else return state;
  s.seen.push(id);
  return s;
}
