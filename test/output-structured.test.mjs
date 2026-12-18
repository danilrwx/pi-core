import assert from 'node:assert/strict';
import test from 'node:test';
import { jiti } from './host.mjs';

const { table, ranges } = await jiti.import('../extensions/output/structured.ts');
const items = Array.from({ length: 60 }, (_, i) => ({
  metadata: { namespace: 'system', name: `pod\t${i}\nλ`, labels: { 'app.io/name': 'web' } },
  ports: [{ number: 8000 + i, tls: true }],
  state: i % 2 ? null : 'null',
  messages: i % 2 ? [] : ['first', 'second'],
}));

test('table: reconstruct JSON values from the actual header, constants and TSV cells', () => {
  const doc = { kind: 'List', items, next: 'abc' };
  const raw = JSON.stringify(doc);
  const result = table(raw + '\n');
  assert.ok(Buffer.byteLength(result) < Buffer.byteLength(raw) / 2);
  const lines = result.split('\n');
  const wrapper = JSON.parse(lines.shift());
  assert.deepEqual(wrapper, { kind: 'List', items: 'all rows below', next: 'abc' });
  assert.equal(lines.shift(), 'Complete table: 60 records. No omitted fields.');
  const fixed = {};
  while (lines[0].startsWith('All rows: ')) {
    const [, name, value] = /^All rows: (\S+) = (.*)$/.exec(lines.shift());
    fixed[name] = JSON.parse(value);
  }
  assert.deepEqual(Object.keys(fixed), ['metadata.namespace', 'metadata.labels', 'ports[0].tls']);
  assert.equal(lines.shift(), 'metadata.name\tports[0].number\tstate\tmessages');
  wrapper.items = lines.map(line => {
    const [name, number, state, messages] = line.split('\t').map(JSON.parse);
    return {
      metadata: { name, namespace: fixed['metadata.namespace'], labels: fixed['metadata.labels'] },
      ports: [{ number, tls: fixed['ports[0].tls'] }], state, messages,
    };
  });
  assert.deepEqual(wrapper, doc);
  assert.equal(table(JSON.stringify(items)), result.slice(result.indexOf('\n') + 1));
});

test('table: reject malformed, lossy, inconsistent or ambiguous records', () => {
  const raw = JSON.stringify(items);
  for (const text of ['{', 'null', raw.slice(0, -1), JSON.stringify(items, null, 2),
    raw.replace('8000', '9007199254740993'), raw.replace('8000', '-0'),
    raw.replace('"number":8000', '"number":1,"number":8000'),
    JSON.stringify([...items, { unexpected: true }]), JSON.stringify(items.map(x => [x])),
    JSON.stringify(items.map(x => ({ ...x, 'metadata.name': 'shadow' }))),
    '['.repeat(20000) + ']'.repeat(20000)]) assert.equal(table(text), undefined);
});

test('table: reject small savings and oversized input, row count and width', () => {
  for (const list of [items.slice(0, 7), Array(30).fill(items[0]), items.map((_, i) => ({ n: i })),
    items.map((_, i) => ({ longFieldName: String(i).padStart(300, 'x') })),
    items.map((_, i) => ({ i, value: 'λ'.repeat(1200) })),
    Array.from({ length: 2001 }, (_, i) => ({ identifier: i })),
    items.map((_, i) => Object.fromEntries(Array.from({ length: 41 }, (_, j) => [`key${j}`, i])))]) {
    assert.equal(table(JSON.stringify(list)), undefined);
  }
});

function block(i, dir = 'generated') {
  const path = `${dir}/client${i}.go`;
  return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,2 +1,2 @@\n package client${i}\n-// previous client\n+// requests for tenant ${i}\n`;
}
const series = (dir, count = 18) => Array.from({ length: count }, (_, i) => block(i + 1, dir)).join('');

// Decode the displayed range grammar, without relying on the encoder's internal state.
function expand(text) {
  return text.replace(/^\[Repeat for each integer \{\{n\}\} from (\d+) to (\d+) inclusive\]\n(diff --git [^\n]*\n(?:[^\n]*\n)*?)(?=^diff --git |^\[Repeat |(?![\s\S]))/gm,
    (_, from, to, body) => Array.from({ length: Number(to) - Number(from) + 1 },
      (_, i) => body.replaceAll('{{n}}', String(Number(from) + i))).join(''));
}

test('ranges: exact mixed patch, preserving anomalies and handwritten changes', () => {
  const change = '--- a/ip.go\n+++ b/ip.go\n@@ -1 +1 @@\n-return nil\n+return err\n';
  const raw = series().replace('tenant 8\n', 'tenant 8: unexpected\n' + change) + series('src');
  const result = ranges(raw);
  assert.match(result, /^\[Repeat for each integer \{\{n\}\} from 1 to 7 inclusive\]/);
  assert.ok(result.includes('tenant 8: unexpected\n' + change));
  assert.ok(result.endsWith(series('src')));
  assert.equal(expand(result), raw);
  assert.equal(expand(ranges(series().trimEnd())), series().trimEnd());
});

test('ranges: leave unsafe, unprofitable or non-generated runs untouched', () => {
  const raw = series();
  for (const text of ['not a diff', series('src'), series('../generated'), series('generated', 3),
    raw.replaceAll('+++ b/', '+++ b/other/'), raw.replaceAll('tenant', '{{n}}'),
    raw.replace('client', '[Repeat '), raw.replaceAll('\n', '\r\n'), raw + 'x'.repeat(8192),
    raw.repeat(50), raw.replaceAll(/\d+/g, '1'), raw.replaceAll(/client(\d+)/g, 'client0$1')]) {
    assert.equal(ranges(text), undefined);
  }
});
