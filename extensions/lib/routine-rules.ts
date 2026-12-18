// Only counts from the output allowlist are eligible for local decisions.
export function collapseEligible(eligible: number): boolean {
  return Number.isSafeInteger(eligible) && eligible >= 5;
}
