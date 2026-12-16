import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { classifyLocal, readyOnDisk } from '../lib/local-classifier.ts';
import { classifierConfig, featureConfig, localOptions } from '../lib/classifier-config.ts';
import { routeQuestions } from '../../flow/routing.ts';
import { assess } from '../../flow/complexity.ts';
import { ladderFor, pickModel } from '../../flow/ladder.ts';
import { levels, taskProfile, type Kind, type Scenario } from '../../flow/task-profile.ts';
import { development, validation } from './task-cases.ts';
import { freshRouting } from './fresh-routing.ts';
import { freshOperations } from './fresh-operations.ts';
import { ruleDecision } from './benchmark.ts';

// Diagnostic projection only. Never pass an inferred intent to the controller.
export const intent: Record<Kind, string> = {
  question:'discussion', research:'research', review:'research', fix:'change', feature:'change', verify:'verify',
};

export function taskScores(rows: Scenario[]) {
  const ladder = ladderFor({model_preset:'gpt'});
  let kind = 0, level = 0, delegation = 0, joint = 0, near = 0, expert = 0, missed = 0;
  let baseline = 0, proposed = 0, raised = 0;
  for (const [request, expected, target, workers] of rows) {
    // Isolate the prompt signal: same empty snapshot, no contract, no risk flag,
    // no network or child sessions. Use the same stage floors on both sides.
    const role = expected === 'review' ? 'review' : intent[expected] === 'change' ? 'executor' : 'research';
    const before = assess({plan:{request}, files:{}}, role);
    const after = assess({plan:{request, task_profile:{mode:'apply',shadow_reviewed:true}}, files:{}}, role);
    const p = after.profile;
    kind += Number(p.kind === expected);
    level += Number(p.level === target);
    near += Number(Math.abs(levels.indexOf(p.level) - levels.indexOf(target)) <= 1);
    delegation += Number(p.delegation === workers);
    joint += Number(p.kind === expected && p.level === target && p.delegation === workers);
    const targetStep = pickModel(ladder, levels.indexOf(target) * 0.75).step;
    const oldStep = pickModel(ladder, before.difficulty).step;
    const newStep = pickModel(ladder, after.difficulty).step;
    if (target === 'expert') { expert++; missed += Number(newStep < targetStep); }
    baseline += Number(oldStep === targetStep);
    proposed += Number(newStep === targetStep);
    raised += Number(newStep > oldStep);
  }
  return {n:rows.length, kind, level, near, delegation, joint, expert, missed, baseline, proposed, raised};
}

export function taskReport() {
  const lines = ['Task profile · synthetic local replay · no child or provider calls'];
  for (const [label, rows] of [['development',development],['validation',validation]] as const) {
    const r = taskScores(rows);
    lines.push(`${label} (${r.n}): kind ${r.kind}, level ${r.level}, within one ${r.near}, delegation ${r.delegation}, all three ${r.joint}`,
      `GPT step proxy: baseline ${r.baseline}/${r.n}, reviewed ${r.proposed}/${r.n}, raised ${r.raised}, expert under-routed ${r.missed}/${r.expert}`);
  }
  const exact = freshRouting.filter(c => intent[taskProfile(String(c.request.state.public_hint)).kind] === c.intent).length;
  lines.push(`Legacy four-way intent projection: ${exact}/${freshRouting.length} (advisory only)`);
  return lines.join('\n');
}

export function operationsReport() {
  return ['output','background'].map(name => {
    const rows = freshOperations.filter(c => c.feature === name);
    return `${name}: ${rows.filter(c => ruleDecision(c) === c.expected).length}/${rows.length} local rule decisions`;
  }).join('\n');
}

// Compare on identical public synthetic hints, never on a user's session or plan.
export async function benchmarkIntent(ctx: ExtensionContext) {
  const config = classifierConfig();
  const local = localOptions(config?.local);
  if (!readyOnDisk(local)) return ctx.ui.notify('Intent replay requires the managed local classifier.', 'warning');
  const {threshold, timeoutMs} = featureConfig('orchestrator', config);
  const questions = routeQuestions(false);
  let scored = 0, correct = 0, projected = 0, confident = 0, wrong = 0, blocked = 0;
  for (const [public_hint, kind] of validation) {
    if (ctx.signal?.aborted) break;
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = ctx.signal ? AbortSignal.any([ctx.signal,deadline]) : deadline;
    try {
      const result = await classifyLocal(local, {state:{public_hint}, questions}, signal);
      if (result.stopReason !== 'stop' || signal.aborted) break;
      const {intent:a,blocker:b} = result.answers;
      if (a?.type !== 'choice' || b?.type !== 'choice' || !Object.hasOwn(questions.intent.criteria,a.choice) ||
          !Object.hasOwn(questions.blocker.criteria,b.choice) ||
          ![a.confidence,b.confidence].every(p => Number.isFinite(p) && p >= 0 && p <= 1)) break;
      scored++;
      correct += Number(a.choice === intent[kind]);
      projected += Number(intent[taskProfile(public_hint).kind] === intent[kind]);
      if (Math.min(a.confidence,b.confidence) >= threshold) {
        confident++;
        wrong += Number(a.choice !== intent[kind]);
        blocked += Number(b.choice === 'user_decision');
      }
    } catch { break; }
  }
  ctx.ui.notify(`Four-way intent · local/${local.model} · ${scored}/${validation.length} complete\n` +
    `Model ${correct}/${scored}, profile projection ${projected}/${scored}; both confidences ≥ ${threshold}: ${confident}, wrong intent ${wrong}, user_decision proposals ${blocked}`,
    scored === validation.length ? 'info' : 'warning');
}
