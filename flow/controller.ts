import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { closeSync, constants, fsyncSync, existsSync, lstatSync, openSync, readFileSync,
  renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { contractRules, digest, ensure, identity, schema, snapshot, transition } from './rules.ts';
import { capture, exportSnapshot } from './workspace.ts';
import { estimateUsd, ladderFor, pickModel } from './ladder.ts';
import { assess } from './complexity.ts';
import { route } from './routing.ts';
import { admitted, observe } from './observations.ts';

import { efforts, type Effort } from './types.ts';
import type { EventType, ExternalRun, Identity, Metric, Plan, Role, Run, Selection } from './types.ts';
import type { Fetch } from './sources.ts';

type Request = {plan: string; teamStop?: {state:'blocked'|'needs_decision'; reason:string}; children?: {role:string; usage:Record<string, unknown>}[]; token?: string; reply?: string; usage?: Record<string, unknown> & {model?: string; fallback?: string; effort?: Effort}};
type ExternalId = ExternalRun['external_id'];
type Service = Partial<Record<'start' | 'lookup', (record: ExternalRun, deadline: number) => ExternalId | Promise<ExternalId>>>;
type Summary = Identity & Pick<Run, 'state' | 'intent' | 'questions' | 'external_run_refs' | 'evidence_refs' | 'result' | 'reason' | 'delta' | 'unknown' | 'last_model'> & {
  contract_ref: string | null; approval?: string; outstanding_role?: Role; gaps?: Run['reviews'][number]['gaps'];
  requirements?: Record<string, Record<string, string>>;
};
const roles = new Map<string, Role>([['requirements_review','review'], ['second_review','review'],
  ['running','executor'], ['research','research']]);
const instructions = {
  review: `Check the request against the supplied code, tests, documentation and decisions.
Compare current and expected behavior. Cite sources. Check neighbors and invariants.
A targeted behavior change is not a conflict. Identify a distinguishing check per item.
Separate proposals from obligations. Report unresolved gaps only. Ask one concrete question only for a material choice.
Missing repository facts mean needs_evidence.`,
  executor: 'Return complete replacement text only for permitted files. No commands or verdicts.',
  research: 'Answer the scoped question from the supplied sources. Respect the stop condition. Cite references and identify unknowns. Do not propose a patch.',
};
const now = () => Date.now()/1000;
const uid = () => randomUUID().replaceAll('-', '');
const read = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8'));

function save(path: string, value: Run) {
  const tmp = `${path}.${uid()}`;
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(value, null, 2));
    fsyncSync(fd);
  } finally { closeSync(fd); }
  renameSync(tmp, path);
  const dir = openSync(dirname(path), constants.O_DIRECTORY);
  try { fsyncSync(dir); } finally { closeSync(dir); }
}

function metric(role: string, usage: Record<string, unknown>) {
  const record: Metric = {role, cost:null};
  for (const k of ['uncached_input','cached_input','cache_write','input_total','output','seconds','cost','window_growth'] as const) {
    const n = usage?.[k];
    record[k] = typeof n === 'number' && Number.isFinite(n) && (n >= 0 || k === 'window_growth') ? n : null;
  }
  return record;
}

function archive({history, ...previous}: Run) {
  return [...history, previous];
}

async function begin(plan: Plan, old?: Run): Promise<Run> {
  ensure(plan.parallel === undefined || typeof plan.parallel === 'boolean', 'invalid parallel mode');
  ensure(plan.effort === undefined || efforts.includes(plan.effort), 'invalid effort');
  const catalog = process.env.FLOW_CATALOG ? JSON.parse(process.env.FLOW_CATALOG) : undefined;
  const ladder = ladderFor(plan, catalog, old?.ladder, process.env.FLOW_CUSTOM_PRESETS ? JSON.parse(process.env.FLOW_CUSTOM_PRESETS) : undefined);
  const started = now();
  const limits = process.send && process.env.FLOW_CLASSIFIER ? JSON.parse(process.env.FLOW_CLASSIFIER) : undefined;
  const [selected, routing] = await route(plan, plan.jev ?? {}, limits);
  ensure(['discussion','research','change','verify'].includes(selected), 'invalid route');
  const blockers = [plan.blocker, routing.blocker];
  const intent = selected === 'discussion' && blockers.includes('discoverable') ? 'research' : selected;
  const {contract = null, files = {}} = plan;
  let state = intent, seconds = 300, candidate_ref = null;
  if (intent === 'change' || intent === 'verify') {
    contractRules(contract, intent, files, plan.write_grant);
    seconds = contract.budget.seconds;
    state = intent === 'change' ? 'requirements_review' : 'collecting_evidence';
    if (intent === 'verify') candidate_ref = contract.base_ref;
  } else if (intent === 'research') {
    if (plan.request && plan.bounds && plan.stop && plan.files) snapshot(files);
    else state = 'needs_evidence';
  }
  const questions: string[] = [];
  if (blockers.includes('user_decision')) {
    state = 'needs_decision';
    questions.push(plan.question || 'Which observable behavior should the check require?');
  }
  const metrics: Metric[] = [];
  if (routing.latency_ms || routing.proposed) {
    const u = routing.usage;
    metrics.push(metric('jev', {input_total: u.input_tokens ?? u.prompt_tokens,
      output: u.output_tokens ?? u.completion_tokens, seconds: routing.latency_ms/1000}));
  }
  return {run_id: old?.run_id ?? uid(), contract_rev: (old?.contract_rev ?? 0)+1, attempt:1,
    candidate_ref, plan, intent, state, contract, files, reviews:[], questions, evidence_refs:{}, evidence:{},
    external_run_refs:{}, ladder, seen:[], history: old ? archive(old) : [], metrics, routing, started,
    deadline: started + seconds, pending:null};
}

export function apply(s: Run, type: EventType, data: unknown = null, id = uid()) {
  return transition(s, {type, id, key:identity(s), data});
}

function stageFor(s: Run) {
  const role = roles.get(s.state);
  ensure(role, 'invalid stage');
  const {files, contract, plan} = s;
  const context = {files, tools:[], cwd:'snapshot:/', base_ref:snapshot(files)};
  if (role === 'executor') Object.assign(context, {contract, delta:s.delta});
  else {
    Object.assign(context, {request:plan.request, decisions:plan.decisions ?? []});
    if (role === 'research') Object.assign(context, {bounds:plan.bounds, stop:plan.stop});
    else {
      ensure(contract, 'contract required');
      Object.assign(context, {requirements:contract.requirements, independent_review:!!s.reviews.length});
    }
  }
  const prompt = `${instructions[role]}\nReturn JSON per schema:\n${JSON.stringify(schema(role))}\n${JSON.stringify(context)}`;
  const token = uid();
  const complexity = assess(s, role);
  s.ladder ??= ladderFor(plan);
  const choice = pickModel(s.ladder, complexity.difficulty);
  s.pending = {token, key:identity(s), role, complexity, choice, started:now()};
  const target = choice.billing === 'subscription' ? {subscription_model:choice.id} : {provider:choice.provider, provider_model:choice.id || undefined};
  // Only an already approved executor stage can delegate its write scope.
  const split = plan.parallel ?? (contract ? contract.requirements.length >= 3 || contract.scope.write.length >= 2 : Object.keys(files).length >= 4);
  const team = split ? {files, ladder:s.ladder, write:role === 'executor' ? contract!.scope.write : [],
    brief: JSON.stringify({...context, tools:undefined, files:Object.keys(files)})} : undefined;
  return {token, role, team, tier:complexity.tier, difficulty:complexity.difficulty, effort:plan.effort,
    ...target, ...(s.ladder.custom ? {customPreset:s.ladder.preset, provider:choice.provider} : {}), prompt, seconds:Math.max(1, Math.floor(s.deadline-now()))};
}

function receive(s: Run, request: Request): Run {
  const p = s.pending;
  if (!p || request.token !== p.token || !equal(p.key, identity(s)) || !roles.has(s.state)) return s;
  const selection: Selection = {...p.complexity, model:request.usage?.model ?? null, fallback:request.usage?.fallback ?? null};
  if (request.usage?.effort && efforts.includes(request.usage.effort)) selection.effort = request.usage.effort;
  const providers = p.choice?.billing === 'subscription' ? ['openai', 'openai-codex'] : p.choice?.provider ? [p.choice.provider] : [];
  if (p.choice && providers.some(provider => selection.model === provider + '/' + p.choice.id)) {
    const {id, ...details} = p.choice;
    Object.assign(selection, details);
  }
  const usage = metric(p.role, {seconds:now()-p.started, ...request.usage});
  selection.estimated_usd = estimateUsd(selection.usd_per_million, usage);
  for (const {role, usage} of request.children ?? []) {
    s.metrics.push({...metric(role, usage), model:typeof usage.model === 'string' ? usage.model : null});
  }
  if (request.teamStop) {
    const {state, reason} = request.teamStop;
    ensure(state === 'blocked' || state === 'needs_decision', 'invalid team stop');
    return {...s, pending:null, state, reason, questions:state === 'needs_decision' ? [reason] : []};
  }
  s.metrics.push({...usage, ...selection});
  s.last_model = {role:p.role, ...selection};
  s.pending = null;
  if (p.choice?.preset === 'gpt' && selection.preset !== 'gpt') {
    return {...s, state:'blocked', reason:'GPT preset requires Pi with the selected ChatGPT subscription model'};
  }
  try {
    return apply(s, p.role === 'executor' ? 'TASK_DONE' : p.role, JSON.parse(request.reply ?? ''), p.token);
  } catch {
    return {...s, state:'blocked', reason:'missing or invalid child response'};
  }
}

export function summary(s: Run): Summary {
  const result: Summary = {...identity(s), state:s.state, intent:s.intent, questions:s.questions,
    evidence_refs:s.evidence_refs, external_run_refs:s.external_run_refs, contract_ref:s.contract ? digest(s.contract) : null};
  for (const k of ['result','last_model','reason','delta','unknown'] as const) {
    if (Object.hasOwn(s,k)) Object.assign(result, {[k]:s[k]});
  }
  if (s.pending) result.outstanding_role = s.pending.role;
  const review = s.reviews.at(-1);
  if (review && !s.questions.length) Object.assign(result, {questions:review.questions.slice(0,1), gaps:review.gaps.slice(0,3)});
  if (s.state === 'planned') result.approval = digest([identity(s), s.contract, s.reviews]);
  const {contract} = s;
  if (contract) {
    result.requirements = Object.fromEntries(contract.requirements.map(({id}) => [id,
      Object.fromEntries(contract.checks.filter(c => c.covers.includes(id)).map(c =>
        [c.id, s.evidence[s.evidence_refs[c.id]]?.outcome ?? 'unknown']))]));
  }
  return result;
}

async function collect(s: Run, persist: (state: Run) => void, service: Service | null, fetchImpl: Fetch): Promise<Run> {
  ensure(s.contract, 'contract required');
  for (const check of s.contract.checks) {
    const {id, environment_ref} = check;
    if (Object.hasOwn(s.evidence_refs, id)) continue;
    const policy = s.plan.sources?.[id] ?? {};
    let externalId: ExternalId | undefined = null;
    if ((check.mandatory || policy.external_id) && check.source !== 'local:wt' &&
        admitted(check, policy) && now() < s.deadline) {
      const fresh = !Object.hasOwn(s.external_run_refs, id);
      if (fresh) {
        const record = {key:uid(), external_id:null, check_id:id, environment_ref, ...identity(s)};
        s.external_run_refs = {...s.external_run_refs, [id]:record};
        persist(s); // A crash after this point permits lookup, never a second launch.
      }
      const record = s.external_run_refs[id];
      externalId = record.external_id;
      if (!externalId) {
        externalId = policy.external_id || await service?.[fresh ? 'start' : 'lookup']?.({...record}, s.deadline);
        if (!externalId) return {...s, state:'interrupted', previous:'collecting_evidence', reason:'external ID unknown'};
        record.external_id = externalId;
        persist(s);
      }
    }
    const started = now();
    const row = await observe(s, check, policy, externalId, fetchImpl);
    s.metrics.push(metric(check.source, {seconds:now()-started}));
    s = apply(s, 'evidence', row);
    persist(s);
  }
  if (now() >= s.deadline) return {...s, state:'inconclusive', reason:'deadline expired'};
  return apply(s, 'finish');
}

function operate(s: Run, action: string, arg: string, plan: Plan): Run | Promise<Run> {
  switch (action) {
    case 'parent':
      s.metrics.push(metric('parent', JSON.parse(arg)));
      break;
    case 'export':
      ensure(s.candidate_ref, 'no candidate');
      exportSnapshot({files:s.files, candidate_ref:s.candidate_ref}, arg);
      break;
    case 'audit': {
      const audit = JSON.parse(arg);
      ensure(Object.keys(audit).length === 2 && typeof audit.false_acceptance === 'boolean' &&
        Number.isSafeInteger(audit.unnecessary_questions) && audit.unnecessary_questions >= 0, 'invalid audit');
      s.audit = audit;
      break;
    }
    case 'approve':
      ensure(now() < s.deadline, 'deadline expired');
      ensure(s.state === 'planned' && summary(s).approval === arg, 'approval does not match review');
      return apply(s, 'approve');
    case 'repair': {
      ensure(s.state === 'needs_fix' && s.intent === 'change', 'no confirmed defect to repair');
      const next = apply(s, 'repair');
      next.history = archive(s);
      delete next.finished;
      return next;
    }
    case 'revise':
      ensure(!s.pending && !['interrupted','collecting_evidence'].includes(s.state), 'reconcile outstanding work first');
      ensure(!equal(plan, s.plan) && plan.intent === s.plan.intent, 'new route requires a new plan');
      return begin(plan, s);
    case 'interrupt': return apply(s, 'interrupt');
    case 'resume':
      ensure(s.state === 'interrupted' && s.previous, 'not interrupted');
      s.state = s.previous;
      s.pending = null;
      delete s.previous;
      delete s.reason;
      break;
    case 'attach': {
      ensure(s.state === 'interrupted' && s.previous === 'collecting_evidence', 'not awaiting an ID');
      const [key, value] = arg.split('=');
      const record = Object.values(s.external_run_refs).find(r => r.key === key);
      ensure(record && !record.external_id && value, 'unrelated launch');
      record.external_id = value;
      return operate(s, 'resume', '', plan);
    }
    default: throw new Error('unsupported action');
  }
  return s;
}

export async function handle(root: string, request: Request, action: string | null = null, arg: string | null = null,
  service: Service | null = null, fetchImpl: Fetch = globalThis.fetch): Promise<{summary: Summary; stage?: ReturnType<typeof stageFor>}> {
  const name = request.plan;
  ensure(typeof name === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(name), 'invalid plan');
  ensure(process.geteuid, 'Unix host required');
  const dir = lstatSync(root);
  ensure(isAbsolute(root) && dir.isDirectory() && dir.uid === process.geteuid() && !(dir.mode & 0o077),
    'private operator directory required');
  const path = join(root, `${name}.run.json`);
  const lock = openSync(join(root, `${name}.lock`), constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    // flock locks the shared open file description until this process closes it.
    execFileSync('flock', ['-n', '3'], {stdio:['ignore','ignore','pipe',lock]});
    const planPath = join(root, `${name}.json`);
    const info = lstatSync(planPath);
    ensure(info.isFile() && info.uid === process.geteuid(), 'untrusted plan');
    const plan = read<Plan>(planPath);
    ensure(resolve(plan.cwd) === process.cwd(), 'wrong working directory');
    plan.cwd = process.cwd();
    let s: Run;
    const existing = existsSync(path);
    if (existing) {
      s = read<Run>(path);
      ensure(s.plan.cwd === process.cwd(), 'wrong working directory');
      ensure(action === 'revise' || equal(s.plan, plan), 'plan changed; operator revision required');
    } else {
      ensure(!action && Object.keys(request).length === 1, 'start first');
      s = await begin(plan);
      save(path, s);
    }
    if (action) {
      s = await operate(s, action, arg ?? '', plan);
      save(path, s);
      return {summary:summary(s)};
    }
    if (roles.has(s.state) && now() >= s.deadline) {
      Object.assign(s, {state:'blocked', reason:'deadline expired', pending:null});
    } else if (Object.hasOwn(request,'token')) {
      if (!s.pending || request.token !== s.pending.token) return {summary:summary(s)};
      s = receive(s, request);
    }
    if (s.state === 'collecting_evidence') {
      save(path, s);
      s = await collect(s, state => save(path, state), service, fetchImpl);
    }
    const response: {stage?: ReturnType<typeof stageFor>} = {};
    if (roles.has(s.state) && !s.pending) response.stage = stageFor(s);
    if (!roles.has(s.state) && !['planned','interrupted'].includes(s.state)) s.finished ??= now();
    save(path, s);
    if (!existing && s.routing.mode === 'apply' && s.routing.classifier &&
        (s.routing.selected !== plan.intent || s.routing.blocker !== 'none' || s.pending?.complexity.reasons.includes('jev'))) {
      process.send?.({applied: true});
    }
    return {...response, summary:summary(s)};
  } finally { closeSync(lock); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [option, value, action, arg] = process.argv.slice(2);
  const root = process.env.FLOW_HOME ?? '';
  let result;
  if (option === '--capture') result = capture(value);
  else if (option === '--operator') result = await handle(root, {plan:value}, action, arg);
  else {
    ensure(!option, 'unsupported option');
    result = await handle(root, JSON.parse(readFileSync(0,'utf8')));
  }
  console.log(JSON.stringify(result));
}
