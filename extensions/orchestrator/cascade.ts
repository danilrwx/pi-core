import { isDeepStrictEqual } from 'node:util';
import type { ClassifierContext, ClassifierResult, Usage } from '@earendil-works/pi-ai';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { ordinalQuantile } from '../../flow/battery.ts';
import { routeQuestions } from '../../flow/routing.ts';
import { classifiers, classify, probeClassifier } from '../lib/classifier.ts';
import { classifierConfig, featureConfig, preview } from '../lib/classifier-config.ts';
import { measured } from '../lib/classifier-stats.ts';

const probability = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1;

// Validate the whole decision, including optional difficulty, before using either
// choice. Only intent and blocker confidence can cause an escalation.
function confidence(request: ClassifierContext, result: ClassifierResult) {
  if (result.stopReason !== 'stop') return;
  let minimum = 1;
  for (const [key, question] of Object.entries(request.questions)) {
    const answer = result.answers?.[key];
    if (key === 'ordinal') {
      try { ordinalQuantile(answer, 0.8); } catch { return; }
      continue;
    }
    if (question.type === 'score') {
      if (answer?.type !== 'score' || !Number.isFinite(answer.score) || answer.score < 0 ||
          answer.score > question.criteria.length - 1 || !probability(answer.confidence)) return;
      continue;
    }
    if (question.type !== 'choice' || answer?.type !== 'choice' || typeof answer.choice !== 'string' ||
        !Object.hasOwn(question.criteria, answer.choice) || !probability(answer.confidence)) return;
    const scores = answer.probabilities;
    if (scores !== undefined && (!scores || typeof scores !== 'object' || Array.isArray(scores) ||
        Object.entries(scores).some(([option, p]) => !Object.hasOwn(question.criteria, option) || !probability(p)))) return;
    minimum = Math.min(minimum, answer.confidence);
  }
  return minimum;
}

function combinedUsage(first?: Usage, second?: Usage): Usage | undefined {
  if (!first || !second) return first ?? second;
  const sum = { ...first, cost: { ...first.cost } };
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens'] as const) sum[key] += second[key];
  for (const key of ['cacheWrite1h', 'reasoning', 'imageOutput'] as const) {
    if (second[key] !== undefined) sum[key] = (sum[key] ?? 0) + second[key];
  }
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'total'] as const) sum.cost[key] += second.cost[key];
  sum.cost.totalFromProvider = !!first.cost.totalFromProvider && !!second.cost.totalFromProvider;
  return sum;
}

/** Caller must already have authorized escalation for an ambiguous public hint.
 * The controller still owns the reviewed apply policy and confidence floor. */
export async function classifyRoute(ctx: ExtensionContext, request: ClassifierContext, signal: AbortSignal,
  threshold: number): ReturnType<typeof classify> {
  signal.throwIfAborted();
  const root = classifierConfig();
  const config = featureConfig('orchestrator', root);
  const hint = request?.state?.public_hint;
  if ((request?.questions?.ordinal && request.questions.difficulty) || config.mode === 'off' || !probability(threshold) || typeof hint !== 'string' || !hint.trim() ||
      hint.length > 4000 || [...hint].length > 2000 || !isDeepStrictEqual(request, {
        state: { public_hint: hint }, questions: routeQuestions(!!request.questions?.difficulty, !!request.questions?.ordinal),
      })) throw new Error('Invalid orchestrator route request');

  // classify() records its own sample. Do not let that warm-up promote this call.
  const entry = root?.features?.orchestrator;
  const order = typeof entry === 'object' ? entry.order ?? [] : [];
  const active = order.includes('local') && !preview('orchestrator', config.mode);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(config.timeoutMs)]);
  const payload = structuredClone(request);
  const first = await classify(ctx, payload, deadline, 'orchestrator');
  deadline.throwIfAborted();
  if (!active || !first.managedLocal) return first;
  const floor = Math.max(threshold, config.threshold);
  const certainty = confidence(payload, first.result);
  if (certainty === undefined || certainty >= floor || !isDeepStrictEqual(root, classifierConfig())) return first;

  const targets = classifiers(ctx, 'orchestrator');
  const local = targets.findIndex(t => t.local && t.key === first.key);
  if (local < 0) return first;
  const allowed = order.slice(order.indexOf('local') + 1);
  const target = targets.slice(local + 1).find(({ model, local, key }) => !local && model.provider !== 'llama.cpp' &&
    model.provider !== 'local' && /(?:^|\/)jev(?:-|$)/.test(model.id) && key === `${model.provider}/${model.id}` &&
    (allowed.includes(model.provider) || allowed.includes(key)));
  if (!target) return first;
  deadline.throwIfAborted();
  const start = performance.now();
  let remote: ClassifierResult | undefined;
  let score: number | undefined;
  try {
    remote = (await probeClassifier(ctx, payload, deadline, target)).result;
    deadline.throwIfAborted();
    score = confidence(payload, remote);
  } catch {
    deadline.throwIfAborted();
    return first; // Already below the controller's floor. Never replay a failed request.
  } finally {
    const cost = remote?.usage?.cost;
    measured('orchestrator', target.key, performance.now() - start, score !== undefined,
      cost?.totalFromProvider ? cost.total : undefined);
  }
  const chosen = score !== undefined && score >= floor && isDeepStrictEqual(root, classifierConfig())
    ? { key: target.key, result: remote } : first;
  return { ...chosen, result: { ...chosen.result, usage: combinedUsage(first.result.usage, remote.usage) } };
}
