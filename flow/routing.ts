import { isDeepStrictEqual } from 'node:util';
import { isJevModel, isJevProvider } from './jev.ts';
import type { ClassifierContext } from '@earendil-works/pi-ai';
import { batteryProbe, batteryScores, ordinalQuestion, ordinalQuantile, readBattery } from './battery.ts';
const criteria = {
  discussion: 'Discuss or explain without inspecting project files.',
  research: 'Read-only investigation of the project.',
  change: 'Modify the project.',
  verify: 'Run checks to verify work.',
};
const blockers = {
  none: 'No blocker.',
  discoverable: 'Missing information can be found by inspection.',
  user_decision: 'Only the user can decide how to proceed.',
};
const readOnly = new Set(['discussion', 'research']);
const tokenFields = ['prompt_tokens', 'completion_tokens', 'total_tokens', 'input_tokens', 'output_tokens'];

type Intent = keyof typeof criteria;
type Blocker = keyof typeof blockers;
interface Plan { intent: string; ambiguous?: unknown; public_hint?: unknown }
interface Policy {
  mode?: string;
  allow_public_hint?: boolean;
  shadow_reviewed?: boolean;
  rate_difficulty?: boolean;
  step_battery?: boolean;
  difficulty_quantile?: 0.8;
  confidence_floor?: number;
}
interface Audit {
  classifier?: string;
  mode: string;
  intent: string;
  selected: string;
  proposed: Intent | null;
  confidence: number | null;
  probabilities: Partial<Record<Intent, number>>;
  disagreement: boolean;
  blocker: Blocker;
  proposed_blocker: Blocker | null;
  blocker_confidence: number | null;
  blocker_probabilities: Partial<Record<Blocker, number>>;
  battery?: ReturnType<typeof readBattery> & { scores: ReturnType<typeof batteryScores> };
  ordinal?: { quantile: 0.8; level: number; eligible: boolean };
  proposed_difficulty?: number;
  difficulty?: number | null;
  latency_ms: number;
  usage: Record<string, number>;
  fallback: string | null;
}
type Result = [intent: string, log: Audit];
interface RawAnswer { choice?: unknown; confidence?: unknown; probabilities?: unknown }
interface Decision {
  classifier?: string;
  answers: { intent: RawAnswer; blocker: RawAnswer; ordinal?: Parameters<typeof ordinalQuantile>[0]; difficulty?: { score?: unknown; confidence?: unknown } };
  usage?: Record<string, unknown>;
}

interface Limits { mode: 'off' | 'shadow' | 'on'; threshold: number; timeoutMs: number }

export function routeQuestions(rate: boolean, ordinal = false) {
  return {
    ...(ordinal ? {ordinal:ordinalQuestion()} : {}),
    ...(rate ? { difficulty: {
      type: 'score' as const, instructions: 'Rate the difficulty of the task.',
      criteria: ['Direct lookup', 'Routine work', 'Coordinated changes', 'Expert analysis'],
    }} : {}),
    intent: { type: 'choice' as const, criteria, instructions: 'Classify the request by intent.' },
    blocker: { type: 'choice' as const, criteria: blockers, instructions: 'Classify what blocks the request.' },
  };
}

function validHint(hint: unknown): hint is string {
  return typeof hint === 'string' && !!hint.trim() && hint.length <= 4000 && [...hint].length <= 2000;
}

// Only the public hint and the controller's fixed question sets may leave Pi.
export function isRouteRequest(value: unknown): value is ClassifierContext {
  const request = value as Partial<ClassifierContext> | null;
  const hint = request?.state?.public_hint;
  if (!validHint(hint)) return false;
  const questions = request?.questions;
  const expected = questions?.step ? {...routeQuestions(false), ...batteryProbe(hint).questions}
    : routeQuestions(!questions?.ordinal && !!questions?.difficulty, !!questions?.ordinal);
  return isDeepStrictEqual(value, {state:{public_hint:hint}, questions:expected});
}

async function decide(hint: string, key: string, questions: ReturnType<typeof routeQuestions>, ipcTimeout: number): Promise<string | null> {
  if (process.send) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { process.off('message', receive); reject(new Error('timeout')); }, ipcTimeout);
      function receive(reply: unknown) {
        clearTimeout(timer);
        if (!reply || typeof reply !== 'object' || !('answers' in reply)) return reject(new Error('unavailable'));
        const raw = JSON.stringify(reply);
        resolve(Buffer.byteLength(raw) <= 65536 ? raw : null);
      }
      process.once('message', receive);
      process.send!({classify:{state:{public_hint:hint}, questions}});
    });
  }
  const url = new URL(process.env.JEV_URL!);
  if (url.protocol !== 'https:') throw new Error('HTTPS required');
  const response = await fetch(url.href, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model:process.env.JEV_MODEL, state:hint, questions }),
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error('Jev request failed');
  }
  if (!response.body) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 65536) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const probability = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

function answer<K extends string>({ choice, confidence = null, probabilities = {} }: RawAnswer, choices: Record<K, string>) {
  if (typeof choice !== 'string' || !Object.hasOwn(choices, choice)
      || (confidence !== null && !probability(confidence))
      || !probabilities || typeof probabilities !== 'object' || Array.isArray(probabilities)
      || Object.entries(probabilities).some(([k, p]) => !Object.hasOwn(choices, k) || !probability(p))) {
    throw new Error('Invalid answer');
  }
  return { choice: choice as K, confidence, probabilities: probabilities as Partial<Record<K, number>> };
}

type DifficultyProbe = 'battery' | 'score' | 'ordinal' | 'none';

function difficultyProbe(policy: Policy, mode: string, defaultShadow: boolean): DifficultyProbe | null {
  const rate = policy.rate_difficulty === true;
  const battery = policy.step_battery === true;
  if (policy.difficulty_quantile !== undefined) {
    if (!process.send || rate || battery || policy.difficulty_quantile !== 0.8) return null;
    return 'ordinal';
  }
  if (rate) return 'score';
  // Experimental questions must never enter apply or replace a requested score.
  if (battery) return process.send && mode === 'shadow' ? 'battery' : 'none';
  return defaultShadow ? 'ordinal' : 'none';
}

// Record the requested difficulty signal only. Applying it requires a separate review gate.
function recordDifficulty(log: Audit, answers: Decision['answers'], hint: string, probe: DifficultyProbe): unknown {
  if (probe === 'battery') {
    const signals = answers as unknown as Parameters<typeof readBattery>[0];
    log.battery = {...readBattery(signals,hint), scores:batteryScores(signals,hint)};
  }
  if (probe === 'ordinal') {
    const quantile = 0.8;
    if (!answers.ordinal) throw new Error('Missing ordinal answer');
    const level = ordinalQuantile(answers.ordinal, quantile);
    // Only trust the model key supplied by the Pi host, never a provider answer.
    const [provider, ...model] = (log.classifier ?? '').split('/');
    const eligible = isJevProvider(provider) && isJevModel(model.join('/'));
    log.ordinal = {quantile, level, eligible};
    if (eligible) log.proposed_difficulty = level * 0.75;
  }
  const score = answers.difficulty?.score;
  if (probe === 'score' && typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 3) {
    log.proposed_difficulty = score;
    return answers.difficulty?.confidence;
  }
}

/** Only a trusted caller may construct the per-run policy. Never derive consent from plan. */
export async function route(plan: Plan, policy: Policy = {}, limits?: Limits): Promise<Result> {
  const { intent, public_hint: hint } = plan;
  const { allow_public_hint, shadow_reviewed, confidence_floor: floor = 0.6 } = policy;
  // The host can veto or downgrade an authorized request, never authorize one.
  const defaultShadow = !!process.send && policy.mode === undefined && allow_public_hint === true;
  let mode = policy.mode ?? (defaultShadow ? 'shadow' : 'off');
  if (limits?.mode === 'off') mode = 'off';
  if (limits?.mode === 'shadow' && mode === 'apply') mode = 'shadow';
  const log: Audit = {
    mode, intent, selected: intent, proposed: null, confidence: null, probabilities: {},
    disagreement: false, blocker: 'none', proposed_blocker: null, blocker_confidence: null,
    blocker_probabilities: {}, latency_ms: 0, usage: {}, fallback: null,
  };
  function keep(reason: string): Result {
    log.fallback = reason;
    return [intent, log];
  }
  if (!['shadow', 'apply'].includes(mode)) return keep('disabled');
  if (plan.ambiguous !== true || typeof intent !== 'string' || !Object.hasOwn(criteria, intent)) {
    return keep('not_eligible');
  }
  if (allow_public_hint !== true) return keep('no_consent');
  if (!validHint(hint)) {
    return keep('invalid_hint');
  }
  if (!probability(floor)) return keep('invalid_floor');
  const probe = difficultyProbe(policy, mode, defaultShadow);
  if (!probe) return keep('invalid_quantile_policy');
  const key = process.env.JEV_API_KEY ?? '';
  if (!process.send && (!key || !process.env.JEV_URL || !process.env.JEV_MODEL)) return keep('missing_key');
  if (!process.send && !isJevModel(process.env.JEV_MODEL!)) return keep('invalid_model');

  const start = performance.now();
  let raw: string | null;
  let scoreConfidence: unknown;
  const questions = probe === 'battery' ? {...routeQuestions(false), ...batteryProbe(hint).questions}
    : routeQuestions(probe === 'score', probe === 'ordinal');
  try {
    raw = await decide(hint, key, questions, (limits?.timeoutMs ?? 4800) + 200);
  } catch {
    return keep('request_failed');
  } finally {
    log.latency_ms = Number((performance.now() - start).toFixed(3));
  }
  try {
    if (raw === null) return keep('invalid_response');
    const { answers, usage, classifier }: Decision = JSON.parse(raw);
    if (process.send && typeof classifier === 'string') log.classifier = classifier;
    scoreConfidence = recordDifficulty(log, answers, hint, probe);
    const proposed = answer(answers.intent, criteria);
    const blocker = answer(answers.blocker, blockers);
    log.proposed = proposed.choice;
    log.confidence = proposed.confidence;
    log.probabilities = proposed.probabilities;
    log.disagreement = proposed.choice !== intent;
    log.proposed_blocker = blocker.choice;
    log.blocker_confidence = blocker.confidence;
    log.blocker_probabilities = blocker.probabilities;
    for (const field of tokenFields) {
      const count = usage?.[field];
      if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) log.usage[field] = count;
    }
  } catch {
    return keep('invalid_response');
  }
  if (mode === 'shadow') return keep('shadow');
  if (shadow_reviewed !== true) return keep('shadow_required');
  const threshold = Math.max(floor, limits?.threshold ?? 0);
  if (log.confidence === null || log.blocker_confidence === null
      || Math.min(log.confidence, log.blocker_confidence) < threshold) return keep('low_confidence');
  log.blocker = log.proposed_blocker;
  // A quantile uses the entire distribution, not the winning class margin.
  const allowScore = log.ordinal?.eligible || !limits || (probability(scoreConfidence) && scoreConfidence >= threshold);
  log.difficulty = allowScore ? log.proposed_difficulty ?? null : null;
  if (log.blocker === 'user_decision') return keep('user_decision');
  if (!readOnly.has(intent) || !readOnly.has(log.proposed)) return keep('restricted_intent');
  log.selected = log.proposed;
  return [log.selected, log];
}
