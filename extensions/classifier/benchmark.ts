import type { ClassifierResult } from '@earendil-works/pi-ai';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { classifiers, probeClassifier, type Target } from '../lib/classifier.ts';
import { features } from '../lib/classifier-config.ts';
import type { BenchCase } from './bench-types.ts';
import { operationsCases } from './operations-cases.ts';
import { relevanceCases } from './relevance-cases.ts';
import { routingCases } from './routing-cases.ts';

export const dataset = [...operationsCases, ...relevanceCases, ...routingCases];
const validation = dataset.filter(c => c.split === 'validation');
const calibration = dataset.filter(c => c.split === 'calibration');
type Score = { strength: number; confidence: number; ms: number };
type Scores = Map<string, Score>;

// Strength gates the action. Confidence also counts confident negative answers.
export function decode(c: BenchCase, a: ClassifierResult['answers'][string], ms: number): Score | undefined {
  if (!a || a.type !== c.request.questions[c.key].type || a.type === 'score') return;
  const p = a.type === 'bool' ? a.probability : a.confidence;
  if (!Number.isFinite(p) || p < 0 || p > 1) return;
  if (a.type === 'bool') return { strength: p, confidence: Math.max(p, 1-p), ms };
  if (!Object.hasOwn(c.request.questions[c.key].criteria, a.choice)) return;
  return { strength: c.positive?.includes(a.choice) ? p : 0, confidence: p, ms };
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

function report(name: string, scores: Scores, threshold: (c: BenchCase) => number = baseline) {
  const line = (label: string, rows: BenchCase[]) => {
    const {correct,n,fp,fn,avg} = stats(rows,scores,threshold);
    return `${label}: ${correct}/${n} correct, ${n}/${rows.length} answered, FP ${fp} FN ${fn}, avg ${avg}`;
  };
  return [line(name,validation), ...features.map(f => line(f,validation.filter(c => c.feature === f))),
    line('stress only',validation.filter(c => c.id.includes(':stress:'))),
    line('excluding stress',validation.filter(c => !c.id.includes(':stress:')))].join('\n');
}

export async function benchmark(ctx: ExtensionContext, provider: string, timeout: number) {
  const local = classifiers(ctx, undefined, 'local')[0];
  const remote = provider && provider !== 'local' ? classifiers(ctx, undefined, provider)[0] : undefined;
  if (!local?.local || (provider && provider !== 'local' && !remote)) return ctx.ui.notify('Benchmark target unavailable. Check /classifier status.', 'error');
  if (remote && (!ctx.hasUI || !await ctx.ui.confirm('Benchmark classifiers?',
    `Send ${validation.length} synthetic validation requests to ${remote.key}? Provider charges may apply.`))) return;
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
        if (score) scores.set(c.id, score);
      } catch { break; } // Preserve partial coverage; never retry a failed request.
    }
    return scores;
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
