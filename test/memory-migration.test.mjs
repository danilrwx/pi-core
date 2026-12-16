import assert from 'node:assert/strict';
import test from 'node:test';
import { migrationPreview } from '../extensions/memory/migration.ts';

const secret = text => /PRIVATE|password\s*=|^sensitive lesson$/i.test(text);
const note = (text, fields = {}) => Object.freeze({
  id: 'release', scope: 'project', type: 'feedback', description: 'Release notes',
  tags: Object.freeze([]), createdAt: '', updatedAt: '', text, ...fields,
});

test('preview separates explicit English and Russian conditions without changing the source', () => {
  const notes = Object.freeze([
    note('Before publishing, check the version.'),
    note('Если сборка упала, то прочитай журнал.', {scope: 'global', id: 'build'}),
    note('When the queue fills then pause the producer.'),
    note('При смене схемы — обнови примеры.'),
    note('After signing: verify the archive.'),
  ]);
  const preview = migrationPreview(notes, secret);
  assert.match(preview, /read-only.*Candidates: 5.*Skipped: 0.*Shown: 5/);
  assert.match(preview, /Trigger: Before publishing\n  Lesson: check the version\./);
  assert.match(preview, /\[global\] build\n  Trigger: Если сборка упала\n  Lesson: прочитай журнал\./);
  assert.match(preview, /Trigger: When the queue fills\n  Lesson: pause the producer\./);
  assert.match(preview, /Trigger: При смене схемы\n  Lesson: обнови примеры\./);
  assert.equal(migrationPreview(notes, secret), preview);
});

test('ignores existing rules, incidental punctuation, missing parts and ambiguous notes', () => {
  const notes = [
    note('When deploying, inspect the diff.', {trigger:'Before rollout'}),
    note('Keep changes small.', {description:'If deploying, inspect the diff.'}),
    note('Note: use spaces.'), note('Когда будет время посмотри отчёт.'),
    note('If , inspect the diff.'), note('If deploy fails, then'), note('Когда готово — '),
    note('If slow, wait, then retry.'), note('When done, restart.\nAfter restart, verify.'),
    note('When testing, \x1b[31mred'), note(`Before ${'a'.repeat(240)}, wait.`),
  ];
  assert.match(migrationPreview(notes, secret), /Candidates: 0.*Skipped: 11.*Shown: 0$/);
  assert.match(migrationPreview([], secret), /Candidates: 0.*Skipped: 0.*Shown: 0$/);
});

test('screens full notes and individual fields before displaying identifiers or clipped text', () => {
  const notes = [
    note(`When releasing, ${'x'.repeat(500)} password=PRIVATE`, {id:'hidden'}),
    note('If PRIVATE, run tests.'), note('When deploying, sensitive lesson'),
    note('When deploying, run tests.', {id:'PRIVATE'}),
    note('When deploying, run tests.', {tags:['PRIVATE']}),
    note('When deploying, run tests.', {description:'PRIVATE'}),
    note('When deploying, run tests.', {trigger:'PRIVATE'}),
  ];
  const preview = migrationPreview(notes, secret);
  assert.match(preview, /Candidates: 0.*Skipped: 7/);
  assert.doesNotMatch(preview, /private|sensitive|hidden|release|deploying|password/i);
});

test('bounds identifiers, conditions, lessons and rows without counting overflow as skipped', () => {
  const notes = Array.from({length: 50}, (_, i) => note(`Before ${'a'.repeat(200)}, ${'b'.repeat(1000)}`, {id:`${i}-${'c'.repeat(500)}`}));
  const preview = migrationPreview([...notes, note('Plain note')], secret);
  assert.match(preview, /Candidates: 50.*Skipped: 1.*Shown: 8/);
  assert.equal(preview.match(/Trigger:/g)?.length, 8);
  assert.equal(preview.match(/…/g)?.length, 24);
  assert.ok(preview.length < 3200);
});
