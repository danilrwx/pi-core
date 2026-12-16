import type { ClassifierAnswer, ClassifierContext } from '@earendil-works/pi-ai';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { classifiers, probeClassifier } from '../../extensions/lib/classifier.ts';
import { freshOperations } from './fresh-operations.ts';
import { freshRelevance } from './fresh-relevance.ts';
import { freshRouting } from './fresh-routing.ts';
import { rankingCases } from './ranking-cases.ts';

// Only request goes to the provider. Score intent and passage choices exactly;
// a wrong passage is not a hit just because the question has an answer.
type Sample = {
  group: string;
  key: string;
  request: ClassifierContext;
  expected: boolean | string;
  positive?: string[];
};
const keys = ['a', 'b', 'c'];
export const dataset: Sample[] = [
  ...[...freshOperations, ...freshRelevance].map(({feature, key, request, expected, positive}) =>
    ({group: feature, key, request, expected, positive})),
  ...freshRouting.map(({feature, key, request, intent}) => ({group: feature, key, request, expected: intent})),
  ...rankingCases.map<Sample>(({feature, query, candidates: [a,b,c], expected}) => ({
    group: `${feature} ranking`, key: 'pick', expected: expected === null ? 'none' : keys[expected],
    request: {state: {query}, questions: {pick: {
      type: 'choice', instructions: 'Which passage directly answers the question?',
      criteria: {a, b, c, none: 'None of the passages contains the requested detail.'},
    }}},
  })),
];

// Keep a fixed gate for the binary decisions so that runs remain comparable.
export function decode(sample: Sample, answer?: ClassifierAnswer): string | boolean | undefined {
  const question = sample.request.questions[sample.key];
  if (!answer || answer.type !== question.type || answer.type === 'score') return;
  const p = answer.type === 'bool' ? answer.probability : answer.confidence;
  if (!Number.isFinite(p) || p < 0 || p > 1) return;
  if (answer.type === 'bool') return p >= 0.8;
  if (typeof answer.choice !== 'string' || !Object.hasOwn(question.criteria, answer.choice)) return;
  return sample.positive ? p >= 0.8 && sample.positive.includes(answer.choice) : answer.choice;
}

export async function benchmark(ctx: ExtensionContext, provider = '', timeout = 2500) {
  if (!ctx.hasUI || ctx.signal?.aborted) return;
  const target = classifiers(ctx, undefined, provider.trim() || undefined)[0];
  if (!target) {
    return ctx.ui.notify('Choose an available Jev model: /classifier benchmark [PROVIDER[/MODEL]].', 'warning');
  }
  if (!await ctx.ui.confirm('Benchmark Jev?',
    `Send ${dataset.length} synthetic requests to ${target.key}? Provider charges may apply.`)) return;

  const groups = new Map<string, {answered: number; correct: number; fp: number; fn: number}>();
  let attempts = 0, answered = 0, correct = 0, billed = 0, cost = 0;
  const start = performance.now();
  for (const sample of dataset) {
    if (ctx.signal?.aborted) break;
    try {
      const deadline = AbortSignal.timeout(timeout);
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, deadline]) : deadline;
      attempts++;
      const {result} = await probeClassifier(ctx, structuredClone(sample.request), signal, target);
      const usage = result.usage?.cost;
      if (usage?.totalFromProvider && Number.isFinite(usage.total)) { cost += usage.total; billed++; }
      if (signal.aborted || result.stopReason !== 'stop') break;
      const prediction = decode(sample, result.answers?.[sample.key]);
      if (prediction === undefined) break;
      const row = groups.get(sample.group) ?? {answered: 0, correct: 0, fp: 0, fn: 0};
      groups.set(sample.group, row);
      row.answered++;
      answered++;
      if (prediction === sample.expected) { row.correct++; correct++; }
      else if (prediction === true) row.fp++;
      else if (prediction === false) row.fn++;
    } catch { break; } // Never retry, switch providers or impute a missing answer.
  }
  const elapsed = Math.round(performance.now() - start);
  const lines = [
    `${target.key}: ${correct}/${answered} correct, ${answered}/${dataset.length} answered, ${attempts} attempted in ${elapsed}ms`,
    'Binary threshold 0.8; exact intent and passage choices.',
  ];
  for (const [name, row] of groups) {
    const binary = dataset.some(sample => sample.group === name && typeof sample.expected === 'boolean');
    lines.push(`${name}: ${row.correct}/${row.answered}` + (binary ? `, FP ${row.fp} FN ${row.fn}` : ''));
  }
  lines.push(billed ? `Provider cost: $${cost.toFixed(6)} for ${billed}/${attempts} requests` : 'Provider cost unavailable');
  ctx.ui.notify(lines.join('\n'), answered === dataset.length ? 'info' : 'warning');
}
