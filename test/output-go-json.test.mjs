import assert from 'node:assert/strict';
import test from 'node:test';
import { goJson } from '../extensions/output/go-json.ts';

const command = 'go test -json ./...';
const event = (Action, Test, Output) => ({Package:'dispatch', Action, Test, Output});
const encode = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
const passing = name => [event('run', name), event('output', name, `=== RUN   ${name}\n`),
  event('output', name, `--- PASS: ${name} (0.00s)\n`), event('pass', name)];
const rows = [event('start'), ...Array.from({length:20}, (_,i) => passing(`TestShipment${i}`)).flat()];
const success = encode([...rows, event('pass')]);

test('complete successes retain warnings, test logs, skipped names, package timings and summaries', () => {
  const data = encode([...rows, event('run','TestEnv'), event('output','TestEnv','    warning: missing "region": use defaults\n'),
    event('skip','TestEnv'), event('run','TestShift'), event('output','TestShift','    shift.go:24: check default\n'),
    event('pass','TestShift'), event('output',undefined,'ok\tdispatch\t(cached)\n'), {...event('pass'),Elapsed:0.03}]);
  const result = goJson('go test ./... -count=1 -json',data,false);
  assert.match(result,/PASS dispatch: 21 passed, 0 failed, 1 skipped \(0.03s\)/);
  assert.match(result,/SKIP dispatch TestEnv/);
  assert.match(result,/warning: missing "region": use defaults/);
  assert.match(result,/TestShift.*shift.go:24: check default/);
  assert.match(result,/ok\tdispatch\t\(cached\)/);
  assert.doesNotMatch(result,/TestShipment/);
  assert.ok(result.length < data.length / 4);
});

test('mixed packages preserve each failure, multiline diagnostics, package panic and named subtests', () => {
  const other = (action,name,output) => ({...event(action,name,output),Package:'other'});
  const data = encode([...rows, other('start'), other('run','TestShift'), event('run','TestShift'),
    event('pause','TestShift'),other('pass','TestShift'),other('pass'),event('cont','TestShift'),
    event('run','TestShift/night'),event('output','TestShift/night','    cases_test.go:35: warehouse mismatch\nexpected 32, got 500\n'),
    event('fail','TestShift/night'),event('output','TestShift','--- FAIL: TestShift (0.01s)\n'),event('fail','TestShift'),
    event('output',undefined,'panic: scheduling failed\n'),event('output',undefined,'FAIL\tdispatch\t0.002s\n'),event('fail')]);
  const result = goJson(command,data,true);
  assert.match(result,/FAIL dispatch: 20 passed, 2 failed/);
  assert.match(result,/PASS other: 1 passed/);
  assert.match(result,/FAIL dispatch TestShift\/night/);
  assert.match(result,/cases_test.go:35: warehouse mismatch\nexpected 32, got 500/);
  assert.match(result,/--- FAIL: TestShift/);
  assert.match(result,/panic: scheduling failed/);
  assert.match(result,/FAIL\tdispatch\t0.002s/);
  assert.equal(goJson(command,data,false),undefined);
});

test('package-only failure keeps build diagnostics even without failed tests', () => {
  const data = encode([...rows, event('output',undefined,'worker.go:9: missing name\n'),event('fail')]);
  assert.match(goJson(command,data,true), /FAIL dispatch[\s\S]*worker.go:9: missing name/);
});

test('requires 512 characters saved before recovery for both exit states', () => {
  for (const failed of [false,true]) {
    const action = failed ? 'fail' : 'pass';
    const raw = encode([event('start'),event(action)]);
    const summary = `${action.toUpperCase()} dispatch: 0 passed, 0 failed, 0 skipped`;
    assert.equal(goJson(command,raw.padStart(summary.length + 511),failed),undefined);
    assert.equal(goJson(command,raw.padStart(summary.length + 512),failed),summary);
  }
});

test('accepts 128 KiB exactly and rejects larger UTF-8 streams', () => {
  const limit = 128 * 1024;
  const exact = success.padStart(limit);
  assert.equal(goJson(command,exact,false), 'PASS dispatch: 20 passed, 0 failed, 0 skipped');
  assert.equal(goJson(command,' ' + exact,false),undefined);
  const multi = encode([...rows,event('output',undefined,'ж'),event('pass')]).padStart(limit);
  assert.equal(Buffer.byteLength(multi),limit + 1);
  assert.equal(goJson(command,multi,false),undefined);
});

test('unknown commands, compositions, incomplete streams and inconsistent reports stay raw', () => {
  for (const cmd of ['go test ./...', 'go test -json=false', 'go test -args -json', 'go test -json -json',
    `cd dir && ${command}`, `${command} | head`, `${command}; echo ok`, `${command}\necho done`,
    `${command} > out`, `${command} $(pwd)`, `${command} # test`, 'cat test.json', undefined]) {
    assert.equal(goJson(cmd,success,false),undefined,cmd);
  }
  assert.equal(goJson(command,success,true),undefined);
  for (const data of ['', success.slice(10), success.slice(success.indexOf('\n')+1), success.slice(0,-6),
    success+'[truncated]', success+'\nCommand exited with code 1', encode(rows), encode([...rows,event('run','unfinished'),event('pass')]),
    encode([...rows,event('pass','unknown'),event('pass')]),encode([...rows,event('pass'),event('pass')]),
    encode([...rows,event('run','bad'),event('fail','bad'),event('pass')]), encode([...rows,event('build-output'),event('pass')]),
    encode([...rows,event('output',undefined,'\x1b[31mred\n'),event('pass')]),encode([...rows,{...event('pass'),Error:'error'}]),
    success.replace('"Action":"start"','"Action":"fail","Action":"start"'), success+'null\n',success+'{}\n']) {
    assert.equal(goJson(command,data,false),undefined);
  }
});
