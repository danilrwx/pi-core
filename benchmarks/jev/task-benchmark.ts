import { assess } from './complexity.ts';
import { levels, taskProfile, type Kind, type Scenario } from './task-profile.ts';
import { development, validation } from './task-cases.ts';
import { freshRouting } from './fresh-routing.ts';

// Historical four-step proxy for synthetic comparisons only. No model selection.
const step = (difficulty:number) => Math.round(difficulty) + 1;
export const intent: Record<Kind, string> = {
  question:'discussion', research:'research', review:'research', fix:'change', feature:'change', verify:'verify',
};

export function taskScores(rows: Scenario[]) {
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
    const targetStep = step(levels.indexOf(target) * 0.75);
    const oldStep = step(before.difficulty);
    const newStep = step(after.difficulty);
    if (target === 'expert') { expert++; missed += Number(newStep < targetStep); }
    baseline += Number(oldStep === targetStep);
    proposed += Number(newStep === targetStep);
    raised += Number(newStep > oldStep);
  }
  return {n:rows.length, kind, level, near, delegation, joint, expert, missed, baseline, proposed, raised};
}

export function taskReport() {
  const lines = ['Task profile · offline synthetic replay · no child or provider calls'];
  for (const [label, rows] of [['development',development],['validation',validation]] as const) {
    const r = taskScores(rows);
    lines.push(`${label} (${r.n}): kind ${r.kind}, level ${r.level}, within one ${r.near}, delegation ${r.delegation}, all three ${r.joint}`,
      `GPT step proxy: baseline ${r.baseline}/${r.n}, reviewed ${r.proposed}/${r.n}, raised ${r.raised}, expert under-routed ${r.missed}/${r.expert}`);
  }
  const exact = freshRouting.filter(c => intent[taskProfile(String(c.request.state.public_hint)).kind] === c.intent).length;
  lines.push(`Legacy four-way intent projection: ${exact}/${freshRouting.length} (advisory only)`);
  return lines.join('\n');
}
