import { ordinalQuantile } from '../../flow/battery.ts';
import type { ClassifierResult, ClassifierContext, ClassifierModel, ClassifierApi } from '@earendil-works/pi-ai';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';

import { measured, observed } from './classifier-stats.ts';
import { isJevModel } from '../../flow/jev.ts';
import { preview, featureConfig, policyKey, type Feature, classifierConfig, configPath, validTarget } from './classifier-config.ts';

export function classifierError(ctx: ExtensionContext, reason: string, feature?: Feature) {
  const root = classifierConfig();
  const config = feature && root ? featureConfig(feature, root) : root;
  if (feature) reason = feature + ': ' + reason;
  const cause = config ? reason + ' (' + config.order.join(' → ') + ')' : 'Invalid classifier.json';
  ctx.ui?.notify?.(cause + '. ' + (config ? 'Use /classifier to choose a model, /classifier flant or /login openrouter. ' : '') +
    'Config: ' + configPath() + ' e.g. {"order":["openrouter","flant"]}.', 'error');
}

// A bare provider selects its registered Jev model. Explicit IDs can contain '/'.
export function classifiers(ctx: ExtensionContext, feature?: Feature, only?: string) {
  const registry = ctx.modelRegistry;
  const config = classifierConfig();
  const order = only && config ? [only] : feature ? featureConfig(feature, config).order : config?.order ?? [];
  const seen = new Set<string>();
  const targets = order.flatMap<{model:ClassifierModel<ClassifierApi>; key:string}>(item => {
    if (!validTarget(item)) return [];
    const [provider, ...parts] = item.split('/');
    if (seen.has(provider) || !registry?.getModelsOfType) return [];
    const models = registry.getModelsOfType('classifier', provider)
      .filter(m => m.provider === provider && isJevModel(m.id));
    const model = parts.length ? models.find(m => m.id === parts.join('/')) :
      models.find(m => m.id === '~typesafe/jev-latest') ?? models[0];
    if (!model || !registry.getProviderAuthStatus(provider).configured) return [];
    seen.add(provider);
    return [{ model, key: `${provider}/${model.id}` }];
  });
  // Resolve availability first, but never replay these payloads to a second provider.
  return feature === 'memory' || feature === 'sessions' || feature === 'skills' ? targets.slice(0, 1) : targets;
}

// Providers may ignore AbortSignal. Stop waiting locally without replaying the request.
async function bounded<T>(pending: Promise<T>, signal: AbortSignal) {
  let cancel!: () => void;
  const deadline = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener('abort',cancel,{once:true});
  });
  try { return await Promise.race([pending,deadline]); }
  finally { signal.removeEventListener('abort',cancel); }
}

function complete(request:ClassifierContext, result:ClassifierResult) {
  const entries = Object.entries(request.questions);
  return entries.length > 0 && entries.every(([key,q]) => {
    const a = result.answers?.[key];
    if (!a || a.type !== q.type) return false;
    if (a.type === 'score') return Number.isFinite(a.score);
    if (a.type === 'choice' && !Object.hasOwn(q.criteria,a.choice)) return false;
    const p = a.type === 'bool' ? a.probability : a.confidence;
    return Number.isFinite(p) && p >= 0 && p <= 1;
  });
}

export async function classify(ctx: ExtensionContext, request: ClassifierContext, signal: AbortSignal, feature?: Feature) {
  return run(ctx, request, signal, classifiers(ctx,feature),feature);
}

// Comparison probes pin one target and never follow a provider fallback chain.
export type Target = ReturnType<typeof classifiers>[number];
export function probeClassifier(ctx: ExtensionContext, request: ClassifierContext, signal: AbortSignal, target: Target) {
  return run(ctx, request, signal, [target]);
}

async function run(ctx: ExtensionContext, request: ClassifierContext, signal: AbortSignal, targets: Target[], feature?: Feature) {
  const shadow = feature && preview(feature, featureConfig(feature).mode) ? policyKey(feature) : undefined;
  if (feature) signal = AbortSignal.any([signal, AbortSignal.timeout(featureConfig(feature).timeoutMs)]);
  let reason = 'No classifier available';
  for (const {model, key} of targets) {
    signal.throwIfAborted();
    const start = performance.now();
    let recorded = false;
    function record(result?: ClassifierResult) {
      if (!feature) return;
      const cost = result?.usage?.cost;
      let ok = result?.stopReason === 'stop' && complete(request,result);
      // A malformed ordinal distribution cannot satisfy automatic shadow warm-up.
      if (ok && feature === 'orchestrator' && request.questions.ordinal) {
        try { ordinalQuantile(result!.answers.ordinal, 0.8); } catch { ok = false; }
      }
      if (ok && shadow && !signal.aborted) observed(feature,shadow);
      measured(feature, key, performance.now()-start, ok, cost?.totalFromProvider ? cost.total : undefined);
      recorded = true;
    }
    try {
      let status: number | undefined;
      const result = await bounded(ctx.modelRegistry.classify(model, request, {
        signal, maxRetries: 0,
        onResponse(response) { status = response.status; },
      }),signal);
      record(result);
      if (result.stopReason === 'stop') return {key, result};
      reason = status === 402 ? 'Insufficient classifier credits (HTTP 402)' : 'Classifier request failed';
      // Never replay an ambiguous failure, timeout, cancellation or malformed response.
      if (result.stopReason !== 'error' || status !== 402) break;
    } finally { if (!recorded) record(); }
  }
  if (!signal.aborted) classifierError(ctx, reason, feature);
  throw new Error('No classifier result');
}
