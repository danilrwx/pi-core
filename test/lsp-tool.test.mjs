import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { jiti } from './host.mjs';

const { default: register } = await jiti.import('../extensions/code-intelligence/lsp-tool.ts');
const { getOrCreateManager, shutdownManager } = await jiti.import('../extensions/lib/lsp-core.ts');
const ctx = { cwd: '/repo' };
const manager = getOrCreateManager(ctx.cwd);
after(shutdownManager);
let tool;
register({ registerTool(value) { tool = value; } });
const run = (params, signal, update) => tool.execute('id', params, signal, update, ctx);
const text = result => result.content[0].text;
const file = 'main.go';
const at = { file, line: 4, column: 7 };
const range = { start: { line: 3, character: 6 }, end: { line: 3, character: 10 } };
const symbols = [{ name: 'Group', children: [{ name: 'Run', range }] }];

test('symbol filtering, query positions, definition fallback and explicit references', async t => {
  const lookup = t.mock.method(manager, 'getDocumentSymbols', async () => symbols);
  const definition = t.mock.method(manager, 'getDefinition', async () => []);
  const references = [{ uri: 'file:///repo/pkg/task.go', range }];
  t.mock.method(manager, 'getReferences', async () => references);
  const query = 'run';
  assert.equal(text(await run({ action: 'symbols', file, query })), 'action: symbols\nquery: run\n  Run (4:7)');
  assert.equal(text(await run({ action: 'definition', file, query, line: 1 })),
    'action: definition\nquery: run\nresolvedPosition: 4:7\nmain.go:4:7');
  assert.deepEqual(definition.mock.calls[0].arguments, [file, 4, 7]);
  const result = await run({ action: 'references', query, ...at });
  assert.equal(text(result), 'action: references\nquery: run\npkg/task.go:4:7');
  assert.equal(result.details, references);
  assert.equal(lookup.mock.callCount(), 2);
});

test('hover, signature, rename preview and code actions preserve payloads and ranges', async t => {
  t.mock.method(manager, 'getHover', async () => ({ contents: ['run', { value: 'doc' }] }));
  t.mock.method(manager, 'getSignatureHelp', async () => ({ signatures: [{ label: 'Run(x)', parameters: [{ label: 'x' }] }] }));
  const edits = { changes: { 'file:///repo/main.go': [{ range, newText: 'Start' }] } };
  const rename = t.mock.method(manager, 'rename', async () => edits);
  const actions = t.mock.method(manager, 'getCodeActions', async () => [{ title: 'Extract', kind: 'refactor', isPreferred: true }]);
  assert.equal(text(await run({ action: 'hover', ...at })), 'action: hover\nrun\n\ndoc');
  assert.equal(text(await run({ action: 'signature', ...at })), 'action: signature\nRun(x)\nParameters: x');
  const result = await run({ action: 'rename', ...at, newName: 'Start' });
  assert.equal(result.details, edits);
  assert.equal(text(result), 'action: rename\nnewName: Start\n\nmain.go:\n  [4:7] → "Start"');
  assert.deepEqual(rename.mock.calls[0].arguments, [file, 4, 7, 'Start']);
  assert.equal(text(await run({ action: 'codeAction', ...at, endLine: 6, endColumn: 1 })),
    'action: codeAction\n1. Extract (refactor) ★');
  assert.deepEqual(actions.mock.calls[0].arguments, [file, 4, 7, 6, 1]);
});

test('Go diagnostics filter details; workspace keeps raw items and the longest language timeout', async t => {
  const diagnostics = [{ range, severity: 1, message: 'bad' }, { range, severity: 2, message: 'unused' }];
  const touch = t.mock.method(manager, 'touchFileAndWait', async () => ({ receivedResponse: true, diagnostics }));
  const result = await run({ action: 'diagnostics', file, severity: 'error' });
  assert.deepEqual(touch.mock.calls[0].arguments, [file, 3000]);
  assert.deepEqual(result.details.diagnostics, diagnostics.slice(0, 1));
  assert.equal(text(result), 'action: diagnostics\nseverity: error\nERROR [4:7] bad');
  const files = ['/repo/main.go', 'lib.kt'];
  const raw = { items: [{ file: files[0], status: 'ok', diagnostics }, { file: files[1], status: 'timeout' }] };
  const workspace = t.mock.method(manager, 'getDiagnosticsForFiles', async () => raw);
  const report = await run({ action: 'workspace-diagnostics', files, severity: 'error' });
  assert.deepEqual(workspace.mock.calls[0].arguments, [files, 30000]);
  assert.equal(report.details, raw);
  assert.equal(text(report), 'action: workspace-diagnostics\nseverity: error\nAnalyzed 2 file(s): 1 error(s), 0 warning(s) in 1 file(s)\n\nmain.go:\n  ERROR [4:7] bad\nlib.kt: timeout');
});

test('invalid inputs fail before dispatch and ordinary server errors propagate', async t => {
  t.mock.method(manager, 'getDocumentSymbols', async () => []);
  await assert.rejects(run({ action: 'symbols' }), /requires a file path/);
  await assert.rejects(run({ action: 'workspace-diagnostics', files: [] }), /requires a "files" array/);
  await assert.rejects(run({ action: 'hover', file, query: 'missing' }), /requires line\/column/);
  await assert.rejects(run({ action: 'rename', ...at }), /requires a "newName"/);
  t.mock.method(manager, 'getHover', async () => { throw new Error('server failed'); });
  await assert.rejects(run({ action: 'hover', ...at }), /server failed/);
});

test('both calling conventions support progress and cancellation before or during a request', async t => {
  const update = t.mock.fn();
  const hover = t.mock.method(manager, 'getHover', () => new Promise(() => {}));
  const params = { action: 'hover', ...at };
  const cancelled = await run(params, AbortSignal.abort(), update);
  assert.equal(text(cancelled), 'Cancelled');
  assert.deepEqual(cancelled.details, { cancelled: true });
  assert.equal(update.mock.callCount(), 0);
  assert.equal(hover.mock.callCount(), 0);
  const ac = new AbortController();
  const old = tool.execute('id', params, update, ctx, ac.signal);
  t.mock.method(manager, 'getDocumentSymbols', () => new Promise(() => {}));
  const current = run({ action: 'hover', file, query: 'run' }, ac.signal, update);
  ac.abort();
  assert.deepEqual(await old, cancelled);
  assert.deepEqual(await current, cancelled);
  assert.equal(hover.mock.callCount(), 1);
  assert.equal(update.mock.callCount(), 2);
  assert.equal(text(update.mock.calls[0].arguments[0]), 'Working...');
});
