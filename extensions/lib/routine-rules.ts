// Only counts from the output and monitor allowlists are eligible for local decisions.
export function collapseEligible(eligible: number): boolean {
  return Number.isSafeInteger(eligible) && eligible >= 5;
}

export function routineChoice(state: Record<string, number>): 'progress' | 'collect' | 'attention' {
  if (!state || typeof state !== 'object' || Array.isArray(state) || Reflect.ownKeys(state).length !== 2 ||
      !Object.hasOwn(state, 'heartbeats') || !Object.hasOwn(state, 'progress')) return 'attention';
  const { heartbeats, progress } = state;
  if (!Number.isSafeInteger(heartbeats) || heartbeats < 0 || !Number.isSafeInteger(progress) || progress < 0 ||
      heartbeats + progress === 0 || heartbeats + progress > 40) return 'attention';
  return progress > 0 ? 'progress' : 'collect';
}
