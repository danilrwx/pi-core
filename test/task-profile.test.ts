import assert from 'node:assert/strict';
import test from 'node:test';
import { taskProfile, levels } from '../benchmarks/jev/task-profile.ts';
import { assess } from '../benchmarks/jev/complexity.ts';
import { development, validation } from '../benchmarks/jev/task-cases.ts';
import { taskScores, taskReport } from '../benchmarks/jev/task-benchmark.ts';

test('bilingual planning labels never inspect the contents of files', () => {
  for (const [q,kind] of [
    ['Как устроен индекс B-tree?', 'question'], ['Locate the config file', 'research'],
    ['Review this diff for regressions', 'review'], ['Исправь расчёт комиссии', 'fix'],
    ['Add a keyboard shortcut', 'feature'], ['Запусти проверку типов', 'verify'],
  ]) assert.equal(taskProfile(q).kind,kind);
  assert.equal(taskProfile('Run lint and tests independently').delegation,'parallel');
  assert.notEqual(taskProfile('Run lint and tests sequentially, not in parallel').delegation,'parallel');
  const plan = {request:'Locate the config file'};
  assert.deepEqual(assess({plan,files:{a:'migration'}},'research'), assess({plan,files:{}},'research'));
});

test('profile is advisory unless explicitly reviewed; applied scores never demote scope or risk', () => {
  const request = 'Investigate intermittent failures across services';
  const preview = assess({plan:{request},files:{}},'research');
  assert.equal(preview.difficulty,0);
  assert.equal(preview.profile.proposed,2.25);
  for (const policy of [{mode:'shadow',shadow_reviewed:true},{mode:'apply'}] as const) {
    assert.deepEqual(assess({plan:{request,task_profile:policy},files:{}},'research'),preview);
  }
  const plan = {request,task_profile:{mode:'apply' as const,shadow_reviewed:true}};
  assert.equal(assess({plan,files:{}},'research').tier,'strong');
  assert.equal(assess({plan,files:{},attempt:2},'executor').difficulty,3);
});

test('offline task report separates development and validation and reports under-routing', () => {
  const all = [...development,...validation];
  assert.equal(development.length,100);
  assert.equal(validation.length,200);
  assert.equal(new Set(all.map(([q])=>q.trim().toLowerCase())).size,300);
  for (const [, ,level] of all) assert.ok(levels.includes(level));
  const scores = taskScores(validation);
  assert.equal(scores.expert,40);
  assert.ok(scores.missed <= scores.expert);
  assert.ok(scores.proposed > scores.baseline);
  const report = taskReport();
  assert.match(report, /offline synthetic replay · no child or provider calls/);
  assert.match(report, /development \(100\).*validation \(200\)/s);
  assert.ok(report.includes(`expert under-routed ${scores.missed}/${scores.expert}`));
});
