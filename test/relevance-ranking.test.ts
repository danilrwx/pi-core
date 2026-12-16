import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { rankRelevance } from '../extensions/lib/relevance.ts';

const answer = (probability: number) => ({ type: 'bool' as const, probability });

test('ranking keeps shortlist indices, inclusive threshold and stable ties', () => {
  const answers = { c0: answer(0.8), c1: answer(0.2), c2: answer(1), c3: answer(0.8), c4: answer(1) };
  assert.deepEqual(rankRelevance(answers, 4, 0.8), [
    { index: 2, probability: 1 }, { index: 0, probability: 0.8 }, { index: 3, probability: 0.8 },
  ]);
});

test('valid rejections differ from incomplete or malformed batches, even after a match', () => {
  assert.deepEqual(rankRelevance({ c0: answer(0) }, 1, 0.8), []);
  assert.equal(rankRelevance({ c0: answer(1) }, 2, 0.8), undefined);
  for (const c1 of [answer(-0.1), answer(1.1), answer(NaN), answer(Infinity), { type: 'score' as const, score: 1, confidence: 1 }]) {
    assert.equal(rankRelevance({ c0: answer(1), c1 }, 2, 0.8), undefined);
  }
});
