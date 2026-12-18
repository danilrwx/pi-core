import assert from 'node:assert/strict';
import test from 'node:test';
import { assess } from './complexity.ts';

const run = {plan: {request: 'Найди определение wt'}, files: {wt: 'migration'}, attempt: 1};

test('complexity depends on task and scope, not instructions embedded in source text', () => {
  assert.equal(assess(run, 'research').tier, 'weak');
  assert.equal(assess({...run, plan:{request:'Сравни две реализации'}}, 'research').tier, 'medium');
  assert.equal(assess({...run, plan:{request:'Проверь миграцию данных'}}, 'research').tier, 'strong');
  assert.equal(assess({...run, files:{a:'x'.repeat(33000)}}, 'research').tier, 'strong');
});

test('risk, scope and a repair raise the tier independently', () => {
  assert.equal(assess(run, 'executor').tier, 'medium');
  assert.equal(assess({...run, plan:{risk_review:true}}, 'review').tier, 'strong');
  const contract = {requirements:[], scope:{write:['a','b','c'], environments:['local']}, checks:[]};
  assert.equal(assess({...run, contract}, 'executor').tier, 'strong');
  assert.deepEqual(assess({...run, attempt:2}, 'executor'), {tier:'strong', difficulty:3, reasons:['executor','repair'], level:'expert', profile:{kind:'research',level:'trivial',delegation:'none',difficulty:0,proposed:3}});
});
