import type { ClassifierResult } from '@earendil-works/pi-ai';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { classifiers, probeClassifier, type Target } from '../lib/classifier.ts';
import { collapseEligible, routineChoice } from '../lib/routine-rules.ts';
import { hasSkillFocus } from './skills.ts';
import { rankingCases, type RankingCase } from './ranking-cases.ts';
import { freshOperations } from './fresh-operations.ts';
import { freshRelevance } from './fresh-relevance.ts';
import { freshRouting } from './fresh-routing.ts';
import { features } from '../lib/classifier-config.ts';
import type { BenchCase } from './bench-types.ts';
import { operationsCases } from './operations-cases.ts';
import { relevanceCases } from './relevance-cases.ts';
import { routingCases } from './routing-cases.ts';

export const policyCases: BenchCase[] = [...freshOperations, ...freshRelevance, ...freshRouting];

// Replay the same decisions as the local-first hooks on one-candidate probes.
// A missing model response stays missing unless a rule needs no inference.
export function ruleDecision(c: BenchCase): boolean | undefined {
  const state = c.request.state as Record<string, unknown>;
  if (c.feature === 'output') return collapseEligible(state.eligible as number);
  if (c.feature === 'background') return routineChoice(state as Record<string, number>) !== 'attention';
  if (c.feature === 'skills' && Array.isArray(state.candidates) && !hasSkillFocus(state.candidates[0])) return false;
}

export const dataset = [...operationsCases, ...relevanceCases, ...routingCases];
const validation = dataset.filter(c => c.split === 'validation');
const calibration = dataset.filter(c => c.split === 'calibration');
type Score = { tokens?: number; billed?: number;  strength: number; confidence: number; ms: number; choice?: string };
type Scores = Map<string, Score>;

// Strength gates the action. Confidence also counts confident negative answers.
export function decode(c: BenchCase, a: ClassifierResult['answers'][string], ms: number): Score | undefined {
  if (!a || a.type !== c.request.questions[c.key].type || a.type === 'score') return;
  const p = a.type === 'bool' ? a.probability : a.confidence;
  if (!Number.isFinite(p) || p < 0 || p > 1) return;
  if (a.type === 'bool') return { strength: p, confidence: Math.max(p, 1-p), ms };
  if (!Object.hasOwn(c.request.questions[c.key].criteria, a.choice)) return;
  return { strength: c.positive?.includes(a.choice) ? p : 0, confidence: p, ms, choice: a.choice };
}

const baseline = () => 0.8;
function stats(cases: BenchCase[], scores: Scores, threshold: (c: BenchCase) => number) {
  let fp = 0, fn = 0, n = 0, ms = 0;
  for (const c of cases) {
    const s = scores.get(c.id);
    if (!s) continue;
    n++;
    ms += s.ms;
    if (s.strength >= threshold(c)) { if (!c.expected) fp++; }
    else if (c.expected) fn++;
  }
  return { n, correct: n-fp-fn, fp, fn, avg: n ? Math.round(ms/n)+'ms' : 'n/a' };
}

export function calibrate(scores: Scores) {
  return new Map(features.map(feature => {
    const rows = calibration.filter(c => c.feature === feature);
    const base = stats(rows, scores, baseline);
    let best = base, threshold = baseline();
    // Require complete calibration and never increase calibration false positives.
    if (base.n === rows.length) for (const t of [0.9, 0.7, 0.6, 0.5]) {
      const trial = stats(rows, scores, () => t);
      if (trial.fp <= base.fp && trial.correct > best.correct) { best = trial; threshold = t; }
    }
    return [feature, threshold] as const;
  }));
}

export function cascade(local: Scores, remote: Scores) {
  const scores: Scores = new Map();
  let calls = 0;
  for (const {id} of validation) {
    const s = local.get(id);
    if (!s) continue;
    if (s.confidence >= baseline()) scores.set(id, s);
    else {
      calls++;
      const r = remote.get(id);
      if (r) scores.set(id, {...r, ms: s.ms + r.ms});
    }
  }
  return {scores, calls};
}

function report(name: string, scores: Scores, threshold: (c: BenchCase) => number = baseline, rows = validation) {
  const line = (label: string, rows: BenchCase[]) => {
    const {correct,n,fp,fn,avg} = stats(rows,scores,threshold);
    return `${label}: ${correct}/${n} correct, ${n}/${rows.length} answered, FP ${fp} FN ${fn}, avg ${avg}`;
  };
  return [line(name,rows), ...[...new Set(rows.map(c => c.feature))].map(f => line(f,rows.filter(c => c.feature === f))),
    ...(rows.some(c => c.id.includes(':stress:')) ? [line('stress only',rows.filter(c => c.id.includes(':stress:'))),
      line('excluding stress',rows.filter(c => !c.id.includes(':stress:')))] : [])].join('\n');
}

export async function benchmark(ctx: ExtensionContext, provider: string, timeout: number) {
  const local = classifiers(ctx, undefined, 'local')[0];
  const direct = /^direct(?:\s|$)/.test(provider);
  if (direct) provider = provider.slice(6).trim();
  const policy = provider === 'policy';
  const external = !policy && provider && provider !== 'local';
  const remote = external ? classifiers(ctx, undefined, provider)[0] : undefined;
  if (!local?.local || (external && !remote) || (direct && policy)) return ctx.ui.notify('Benchmark target unavailable. Check /classifier status.', 'error');
  if (remote && (!ctx.hasUI || !await ctx.ui.confirm('Benchmark classifiers?',
    `Send ${direct ? directCases.length : validation.length} synthetic ${direct ? 'comparison' : 'validation'} requests to ${remote.key}? Provider charges may apply.`))) return;
  async function run(target: Target, cases: BenchCase[]) {
    const scores: Scores = new Map();
    for (const c of cases) {
      if (ctx.signal?.aborted) break;
      const start = performance.now();
      try {
        const deadline = AbortSignal.timeout(timeout);
        const signal = ctx.signal ? AbortSignal.any([ctx.signal,deadline]) : deadline;
        const {result} = await probeClassifier(ctx, c.request, signal, target);
        const score = decode(c, result.answers?.[c.key], performance.now()-start);
        if (score) scores.set(c.id, {...score, tokens: result.usage?.input,
          billed: result.usage?.cost?.totalFromProvider ? result.usage.cost.total : undefined});
      } catch { break; } // Preserve partial coverage; never retry a failed request.
    }
    return scores;
  }
  if (direct) {
    const training = await run(local, calibration.filter(c => semantic.includes(c.feature)));
    const thresholds = calibrate(training);
    const raw = await run(local, directCases);
    const views = [raw];
    for (const shift of [1,2]) views.push(await run(local, rankingCases.map(c => rankingProbe(c,shift))));
    const replay = new Map(raw);
    for (const c of semanticCases) {
      if (ruleDecision(c) === false) replay.set(c.id,{strength:0,confidence:1,ms:0});
    }
    const memory = semanticCases.filter(c => c.feature === 'memory');
    const experiment = memory.map(c => {
      const state = c.request.state as {query:string; candidates:{description:string}[]};
      return passageChoice(c,state.query,state.candidates[0].description);
    });
    const pairs = rankingCases.filter(c => c.feature === 'memory').flatMap(memoryPairs);
    const original = pairs.map(p => p.original);
    const reformatted = pairs.map(p => p.reformatted);
    const lines = ['Direct comparison · calibration ' + training.size + '/80 ' + JSON.stringify(Object.fromEntries(thresholds)),
      directReport(local.key,raw), report('Tuned + skills filter',replay,c => thresholds.get(c.feature)!,semanticCases),
      rankingReport('Three-view consensus',views),
      report('Local memory choice',await run(local,experiment),baseline,experiment),
      report('Local hard pairs bool',await run(local,original),baseline,original),
      report('Local hard pairs choice',await run(local,reformatted),baseline,reformatted)];
    if (remote && !ctx.signal?.aborted && raw.size === directCases.length) {
      const cloud = await run(remote,directCases);
      lines.push(directReport(remote.key,cloud));
      for (const field of ['tokens','billed'] as const) {
        const values = [...cloud.values()].flatMap(s => s[field] === undefined ? [] : [s[field]]);
        lines.push(field + ': ' + (values.length ? values.reduce((a,b) => a+b,0) + ' over ' + values.length + ' answers' : 'unavailable'));
      }
    }
    ctx.ui.notify(lines.join('\n'),'info');
    return;
  }
  if (policy) {
    const raw = await run(local, policyCases);
    if (ctx.signal?.aborted) return;
    const replay = new Map(raw);
    let bypass = 0;
    for (const c of policyCases) {
      const decision = ruleDecision(c);
      if (decision === undefined) continue;
      bypass++;
      replay.set(c.id, { strength: Number(decision), confidence: 1, ms: 0 });
    }
    const intents = freshRouting.filter(c => raw.has(c.id));
    const exact = intents.filter(c => raw.get(c.id)?.choice === c.intent).length;
    ctx.ui.notify([
      report(local.key + ' raw', raw, baseline, policyCases),
      report('Local policy replay (model time only)', replay, baseline, policyCases),
      'Rule bypasses: ' + bypass + '/' + policyCases.length + ' · exact intent before threshold: ' + exact + '/' + intents.length,
    ].join('\n'), 'info');
    return;
  }
  const training = await run(local, calibration);
  const thresholds = calibrate(training);
  const fixed = await run(local, validation);
  const lines = [`Calibration ${training.size}/${calibration.length}: ${JSON.stringify(Object.fromEntries(thresholds))}`,
    report(local.key, fixed), report('Tuned', fixed, c => thresholds.get(c.feature)!)];
  if (remote && !ctx.signal?.aborted) {
    const cloud = await run(remote, validation);
    const sim = cascade(fixed,cloud);
    lines.push(report(remote.key,cloud), report(`Simulated cascade (${sim.calls} external)`,sim.scores));
  }
  ctx.ui.notify(lines.join('\n'),'info');
}

const semantic = ['memory','sessions','skills','orchestrator'];
const semanticCases = policyCases.filter(c => semantic.includes(c.feature));
const keys = ['a','b','c'];
export function rankingProbe(c: RankingCase, shift = 0): BenchCase {
  const passages = Object.fromEntries(keys.map((k,i) => [k,c.candidates[(i+shift)%3]]));
  return { id:c.id, feature:c.feature, split:'validation', expected:c.expected !== null, positive:keys, key:'pick',
    request:{state:{query:c.query},questions:{pick:{type:'choice',instructions:'Which passage directly answers the question?',
      criteria:{...passages,none:'None of the passages contains the requested detail.'}}}} };
}
export const directCases = [...semanticCases,...rankingCases.map(c => rankingProbe(c))];

// Rotate only the passages. Disagreement means abstain, missing data means unscored.
export function consensus(choices: (string | undefined)[]): number | null | undefined {
  if (!choices.length || choices.some(k => !k || (k !== 'none' && !keys.includes(k)))) return;
  const indices = choices.map((k,i) => k === 'none' ? null : (keys.indexOf(k!)+i)%3);
  return indices.every(x => x === indices[0]) ? indices[0] : null;
}
function rankingReport(label: string, views: Scores[]) {
  return ['all','memory','sessions'].map(feature => {
    const rows = rankingCases.filter(c => feature === 'all' || c.feature === feature);
    let n=0, correct=0, fp=0, missed=0, wrong=0, abstained=0, ms=0;
    for (const c of rows) {
      const answers = views.map(v => v.get(c.id));
      const pick = consensus(answers.map(s => s?.choice));
      if (pick === undefined) continue;
      n++;
      ms += answers.reduce((sum,s) => sum+s!.ms,0);
      if (pick === null) abstained++;
      if (pick === c.expected) correct++;
      else if (c.expected === null) fp++;
      else if (pick === null) missed++;
      else wrong++;
    }
    return `${label} ranking ${feature}: ${correct}/${n} correct, ${n}/${rows.length} answered, abstained ${abstained}, FP ${fp} missed ${missed} wrong passage ${wrong}, avg ${n ? Math.round(ms/n)+'ms' : 'n/a'}`;
  }).join('\n');
}
function directReport(label: string, scores: Scores) {
  const intents = freshRouting.filter(c => scores.has(c.id));
  const exact = intents.filter(c => scores.get(c.id)?.choice === c.intent).length;
  return [report(label,scores,baseline,semanticCases), `Exact intent ${exact}/${intents.length}`,rankingReport(label,[scores])].join('\n');
}

function passageChoice(c: BenchCase, query: string, passage: string): BenchCase {
  return {...c, key:'pick', positive:['a'], request:{state:{query},questions:{pick:{type:'choice',
    instructions:'Which passage directly answers the question?',
    criteria:{a:passage,none:'None of the passages contains the requested detail.'}}}}};
}

// Related distractors from the same question are not independent samples.
export function memoryPairs(c: RankingCase) {
  return c.candidates.map((description,i) => {
    const id = 'project/note';
    const original: BenchCase = {id:`${c.id}-${i}`,feature:'memory',split:'validation',expected:c.expected === i,key:'c0',
      request:{state:{query:c.query,candidates:[{id,description,type:'project',tags:[]}]},questions:{c0:{type:'bool',
        instructions:`Does candidate 1 (${id}) directly help answer the query?`,criteria:{true:'Directly useful',false:'Not useful'}}}}};
    return {original,reformatted:passageChoice(original,c.query,description)};
  });
}
