import { taskProfile, levels } from './task-profile.ts';

// A local estimate, not an authorization decision. Never inspect source text for instructions.
const highRisk = /безопасност|авторизац|аутентификац|миграци|гонк[аиу]|взаимоблокиров|потер[яию] данных|\b(security|authentication|authorization|migration|race condition|deadlock|data loss)\b/iu;
const analysis = /сравни|проанализир|почему|причин|взаимодейств|\b(compare|analy[sz]e|why|root cause|tradeoffs?)\b/iu;

interface Run {
  plan: { task_profile?: { mode: 'shadow' | 'apply'; shadow_reviewed?: boolean }; request?: string; ambiguous?: boolean; risk_review?: boolean };
  files: Record<string, string>;
  contract?: {
    goal?: string;
    scope: { write: string[]; environments: string[] };
    requirements: { expected: string }[];
    checks: { source: string }[];
  } | null;
  attempt?: number;
  state?: string;
  routing?: { difficulty?: number | null } | null;
}

export function assess({plan, files, contract, attempt, state, routing}: Run, role: string) {
  const reasons: string[] = [];
  let difficulty = 0;
  const raise = (minimum: number, reason: string) => {
    difficulty = Math.max(difficulty, minimum);
    reasons.push(reason);
  };
  const request = [plan.request, contract?.goal, ...(contract?.requirements ?? []).map(r => r.expected)].join('\n');
  if (role !== 'research') raise(1.5, role);
  if (analysis.test(request) || plan.ambiguous) raise(1, 'analysis');
  const profile = taskProfile(plan.request || contract?.goal || '');
  const count = Object.keys(files).length;
  const bytes = Object.values(files).reduce((n, text) => n + Buffer.byteLength(text), 0);
  if (count > 8 || bytes > 32768) raise(2.5, 'large_context');
  else if (count > 2 || bytes > 8192) raise(1.25, 'multiple_sources');
  if (contract && (contract.scope.write.length > 2 || contract.requirements.length > 3 ||
      contract.scope.environments.length > 1)) raise(2.5, 'broad_change');
  if (plan.risk_review || state === 'second_review' || highRisk.test(request) ||
      contract?.checks.some(c => c.source === 'stand')) raise(3, 'high_risk');
  if (attempt !== undefined && attempt > 1) raise(3, 'repair');
  if (contract?.scope.write.length === 2 || contract?.requirements.length === 3) raise(2, 'coordinated_change');
  if (routing?.difficulty != null && routing.difficulty > difficulty) raise(routing.difficulty, 'jev');
  const proposed = Math.max(difficulty, profile.difficulty);
  if (plan.task_profile?.mode === 'apply' && plan.task_profile.shadow_reviewed === true && proposed > difficulty) {
    raise(proposed, 'task_profile');
  }
  if (!reasons.length) reasons.push('focused_lookup');
  const tier = (['weak', 'medium', 'strong'] as const)[Math.round(difficulty / 3 * 2)];
  const level = levels[Math.round(difficulty / 3 * (levels.length - 1))];
  return {tier, difficulty, reasons, level, profile: {...profile, proposed}};
}
