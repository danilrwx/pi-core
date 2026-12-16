import type { ClassifierAnswer } from '@earendil-works/pi-ai';

// cN refers to the original shortlist position. Invalid batches trigger fallback;
// an empty ranking is a valid result. Equal probabilities keep shortlist order.
export function rankRelevance(answers: Record<string, ClassifierAnswer>, count: number, threshold: number) {
  const selected: { index: number; probability: number }[] = [];
  for (let index = 0; index < count; index++) {
    const answer = answers?.[`c${index}`];
    if (answer?.type !== 'bool') return;
    const { probability } = answer;
    if (!Number.isFinite(probability) || probability < 0 || probability > 1) return;
    if (probability >= threshold) selected.push({ index, probability });
  }
  return selected.sort((a, b) => b.probability - a.probability);
}
