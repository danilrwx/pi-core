import assert from 'node:assert/strict';
import test from 'node:test';
import { jiti } from './host.mjs';

const { candidate } = await jiti.import('../extensions/output/compact.ts');
const { safeBash, safeGrep } = await jiti.import('../extensions/output/literals.ts');
const { groupMatches } = await jiti.import('../extensions/output/meter.ts');

const rows = fn => Array.from({length:100}, (_, i) => fn(i));
function compact(command, lines, kind) {
  const original = lines.join('\n');
  const plan = candidate(original, command);
  assert.deepEqual(plan?.kindsPresent, [kind]);
  assert.doesNotMatch(JSON.stringify(plan.request()), /PRIVATE|TS2345|CVE-|src\//);
  const { output } = plan.render(new Set([kind]));
  assert.ok(original.length - output.length >= 512);
  assert.ok(Buffer.byteLength(original) > Buffer.byteLength(output));
  return output;
}

test('passing test envelopes cannot hide source references, failures, IDs or sensitive warnings', () => {
  for (const literal of ['src/PRIVATE.ts:13:7', 'C:\\src\\app.cs(12,4)', 'TS2345', 'E0425', 'ENOENT',
    'OPS-142', 'issue #12', 'exit status 137', 'HTTP 503', 'SIGKILL', '⚠ unstable', 'CVE-2025-1234',
    'api_key=PRIVATE', 'Bearer PRIVATE', 'permission denied', 'версия v2.4.0-rc.3', 'version: 12.5']) {
    const lines = rows(i => `ok ${i+1} - parses fixture ${i}`);
    lines[50] = `ok 51 - ${literal}`;
    const output = compact('node --test', lines, 'tests');
    assert.ok(output.split('\n').includes(lines[50]), literal);
    assert.doesNotMatch(output, /parses fixture 25\b/);
    assert.equal(safeBash(lines, output.replace(lines[50], '')), false, literal);
  }
});

test('version transitions survive reductions of otherwise routine dependency and build runs', () => {
  for (const [command, kind, prefix] of [['cargo build','build','Compiling'],['go mod download','dependencies','go: downloading']]) {
    const lines = rows(i => `${prefix} crate-${i} ${i === 40 ? 'v2.0.0-beta.1' : 'v1.0.0'}`);
    const output = compact(command, lines, kind);
    assert.ok(output.includes(lines[40]));
    assert.doesNotMatch(output, /crate-12 /);
    assert.equal(safeBash(lines, output.replace('v2.0.0-beta.1', 'v1.0.0')), false);
  }
});

test('lint shortening retains every path, line and column in order, even duplicate locations', () => {
  const locations = rows(i => `src/package${i % 25}.go:${10 + i % 25}:3`);
  const lines = locations.map(path => `${path}: repeated spelling diagnostic (stylecheck)`);
  const output = compact('golangci-lint run ./...', lines, 'lint');
  assert.deepEqual(output.split('\n').filter(l => l.startsWith('src/')).map(l => l.split(': ')[0]), locations);
  assert.equal(safeBash(lines, output.replace('package4.go:14:3', 'package4.go:14:4')), false);
  assert.equal(safeBash(lines, output.replace('src/package5.go:15:3\n', '')), false);
});

test('generated overview keeps warning literals and refuses an unsafe or negligible reduction', () => {
  const header = ['diff --git a/package-lock.json b/package-lock.json', '@@ -1 +1,100 @@'];
  const lines = rows(i => `+  "package-${i}": "ordinary entry"`);
  lines[42] = '+  "password": "PRIVATE"';
  lines[43] = '+  "version": "3.4.5"';
  const output = compact('git diff # overview', [...header, ...lines], 'generated');
  assert.ok(output.includes(lines.slice(42,44).join('\n')));
  assert.equal(candidate(rows(i => `ok ${i+1} - src/code.ts:${i}:4`).join('\n'), 'node --test'), undefined);
  assert.equal(candidate([...header, ...lines.slice(0,7)].join('\n'), 'git diff # overview'), undefined);
});

test('safeGrep verifies the real encoder including path switches, repeats and source whitespace', () => {
  const lines = rows(i => `src/long-name/${i < 25 || i >= 75 ? 'one' : 'two'}.ts:${i+1}: \tFile: код ${i}  `);
  lines[3] = lines[2];
  const original = lines.join('\n');
  const grouped = groupMatches({ toolName:'grep', input:{pattern:'код'}, content:[{type:'text',text:original}] });
  assert.ok(original.length - grouped.length >= 512);
  assert.equal(safeGrep(original, grouped), true);
  for (const altered of [grouped.trimEnd(), grouped.replace('one.ts', 'two.ts'), grouped.replace('1: ', '2: '),
    grouped.replace('код', 'Код'), grouped.replace('  \n', '\n'), grouped.slice(grouped.indexOf('\n') + 1),
    grouped.split('\n').filter((_, i) => i !== 4).join('\n'), grouped+'\nFile: extra.ts', grouped+'\n',
    grouped.replace('File: src', 'File: extra.ts\nFile: src')]) assert.equal(safeGrep(original, altered), false);
  assert.equal(safeGrep('a:1: ', 'File: a\n1: '), true);
  assert.equal(safeGrep('a:0: bad', 'File: a\n0: bad'), false);
  assert.equal(safeGrep('a-1- context', 'File: a\n1- context'), false);
});

test('numbered rg results round-trip paths, tabs, blank matches and final newline', async () => {
  const {groupRg} = await jiti.import('../extensions/output/meter.ts');
  const input = rows(i => `src/${i===50?'другой':'transport'}.go:${i+1}:${i===2?'':'\t x:y  '}`).join('\n');
  for (const end of ['', '\n']) {
    const result = groupRg("rg -n -w 'x' ./src",input+end);
    assert.equal(result.endsWith('\n'),!!end);
    assert.equal(safeGrep(input,end ? result.slice(0,-1) : result,true),true);
    assert.match(result,/File: src\/другой.go\n51:\t x:y  \nFile: src\/transport.go/);
    assert.ok(!safeGrep(input,result.replace('3:\n','3: \n'),true));
  }
  for (const cmd of ['rg -n x | sort','rg -n x --json','rg -n -C 1 x','rg -n x; pwd','cat matches',undefined])
    assert.equal(groupRg(cmd,input),undefined);
  for (const text of [input+'\n--',input+'\nambiguous:path:1:x',input+'\r\n',input.slice(0,100)])
    assert.equal(groupRg('rg -n x',text),undefined);
});
