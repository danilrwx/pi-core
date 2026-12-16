import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { classifiers, probeClassifier } from '../lib/classifier.ts';
import { featureConfig } from '../lib/classifier-config.ts';
import { skillCases } from './skill-cases.ts';
import { localSkillRequest, shortlist, skillDecision, type Skill } from './skill-match.ts';

// Probe only the seven bundled, model-visible skills. No sessions, auth or provider fallback.
export async function benchmarkSkills(ctx: ExtensionContext, catalog: Skill[]) {
  const required = new Set(skillCases.map(([,label]) => label).filter(Boolean).map(name => 'skill:'+name));
  const skills = catalog.filter(c => required.has(c.name));
  if (new Set(skills.map(c => c.name)).size !== required.size || skills.length !== required.size)
    return ctx.ui.notify('Skills benchmark requires one copy of each bundled model-visible skill.','warning');
  const target = classifiers(ctx,undefined,'local')[0];
  if (!target?.local) return ctx.ui.notify('Skills benchmark requires the managed local classifier.','warning');
  const {threshold,timeoutMs} = featureConfig('skills');
  const scores = new Map(['bool','choice','hybrid'].map(name => [name,{correct:0,tp:0,fp:0,fn:0,calls:0}]));
  let completed = 0;
  try {
    for (const [query,label] of skillCases) {
      ctx.signal?.throwIfAborted();
      const candidates = shortlist(skills,query);
      const picks = {bool:[] as string[],choice:[] as string[],hybrid:[] as string[]};
      const direct = candidates.filter(c => c.strong);
      if (candidates.length) {
        for (const format of ['bool','choice'] as const) {
          const deadline = AbortSignal.timeout(timeoutMs);
          const signal = ctx.signal ? AbortSignal.any([ctx.signal,deadline]) : deadline;
          const request = localSkillRequest(query,candidates,format);
          const {result} = await probeClassifier(ctx,request,signal,target);
          if (format === 'choice') {
            const {name} = skillDecision(result.answers.pick,candidates,threshold);
            if (name) picks.choice.push(name);
          } else {
            for (const [i,c] of candidates.entries()) {
              const a = result.answers['s'+i];
              if (a?.type !== 'bool' || !Number.isFinite(a.probability) || a.probability<0 || a.probability>1) throw new Error('Invalid answer');
              if (a.probability >= threshold) picks.bool.push(c.name);
            }
          }
        }
        picks.hybrid = direct.length === 1 ? [direct[0].name] : picks.choice;
      }
      for (const [name,names] of Object.entries(picks)) {
        const score = scores.get(name)!;
        const expected = label ? 'skill:'+label : '';
        score.correct += Number(names.join() === expected);
        score.tp += Number(names.includes(expected));
        score.fp += names.filter(n => n !== expected).length;
        score.fn += Number(!!expected && !names.includes(expected));
        score.calls += Number(!!candidates.length && (name !== 'hybrid' || direct.length !== 1));
      }
      completed++;
    }
  } catch { /* Missing responses are not negative predictions. Stop without retrying. */ }
  const lines = [`Skills benchmark · ${target.key} · ${completed}/${skillCases.length} complete · threshold ${threshold}`];
  for (const [name,{correct,tp,fp,fn,calls}] of scores) {
    const f1 = 2*tp/Math.max(1,2*tp+fp+fn);
    if (completed) lines.push(`${name}: ${correct}/${completed} exact, TP ${tp} FP ${fp} FN ${fn} F1 ${f1.toFixed(3)}, ${calls} model requests in replay`);
  }
  if (completed !== skillCases.length) lines.push('Stopped on cancellation or incomplete response. No retries.');
  ctx.ui.notify(lines.join('\n'),'info');
}
