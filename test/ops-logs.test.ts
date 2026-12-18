import assert from 'node:assert/strict';
import test from 'node:test';
import { opsLogs } from '../extensions/output/ops-logs.ts';

const cmd = 'kubectl logs pod/demo';
const pulse = 'INFO worker loop: no changes detected\n';
const body = pulse.repeat(80);

// Read only the rendered instructions, without sharing state with the encoder.
function decode(preview: string): string {
  const rows = preview.split('\n'), output: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const match = rows[i].match(/^\[Repeat next (\d+) lines? (\d+) times total\]$/);
    if (!match) { output.push(rows[i]); continue; }
    const width = Number(match[1]);
    const block = rows.slice(i + 1, i + width + 1);
    assert.equal(block.length, width);
    for (let n = 0; n < Number(match[2]); n++) output.push(...block);
    i += width;
  }
  return output.join('\n');
}

function check(command: string, text: string): string {
  const preview = opsLogs(command, text);
  assert.ok(preview, command);
  assert.equal(decode(preview), text);
  assert.ok(Buffer.byteLength(preview) <= Buffer.byteLength(text) * 0.8);
  return preview;
}

test('exact line counts for plain read-only commands with common options', () => {
  for (const command of [cmd, 'kubectl -n dev logs deployment/demo -c main --tail=80 --previous',
    'kubectl logs -l app=demo --all-containers=true --since 1h',
    'kubectl --context=test describe pods -n dev demo --show-events',
    'glab ci trace 42', 'glab ci trace build -R example/demo']) {
    assert.equal(check(command, body), '[Repeat next 1 line 80 times total]\n' + pulse);
  }
});

test('multi-line periods retain indentation, Unicode, partial tails, blank lines and exact final newline', () => {
  const block = '  Normal\tReady  \n  Message: готово\n  State: Running\n';
  const input = '\n' + block.repeat(30) + '  Normal\tReady  \n\n' + body + 'last\t ';
  const result = check('kubectl describe pod demo', input);
  assert.ok(result.includes('[Repeat next 3 lines 30 times total]\n' + block));
  assert.ok(result.endsWith('last\t '));
  check('glab ci trace build', input + '\n\n');
  check(cmd, body.trimEnd());
});

test('diagnostics and timestamp occurrences are not folded, even when identical', () => {
  for (const line of ['ERROR stream closed', 'Warning  FailedScheduling', 'BackOff restarting container',
    'panic: unexpected EOF', 'src/main.go:12:8', 'runner exited with code 1', 'HTTP 503',
    '2026-03-01T10:01:02.321Z INFO started', '10:01:02 INFO started', '1700000000 INFO started',
    'section_start:123:step', '  at worker (main.js:42)', '  $ run_build']) {
    const evidence = (line + '\n').repeat(40);
    assert.equal(opsLogs(cmd, evidence), undefined);
    assert.ok(check(cmd, body + evidence + body).includes(evidence));
  }
  const changing = Array.from({ length: 60 }, (_, i) => `09:10:${String(i).padStart(2, '0')} OK\n`).join('');
  assert.ok(check(cmd, body + changing + body).includes(changing));
});

test('no shell syntax, raw overrides, unrelated subcommands or unsupported flags', () => {
  for (const command of ['kubectl get pod demo', 'kubectl exec demo -- logs', 'glab ci run 42',
    'glab ci trace', 'kubectl logs', 'kubectl describe --raw=/api', 'kubectl logs demo --raw',
    'bash -c kubectl logs pod/demo', 'kubectl logs $pod', 'kubectl logs $(whoami)',
    'kubectl logs demo | sort', 'kubectl logs demo 2>&1', 'kubectl logs demo; echo x',
    cmd + ' # raw', cmd + '\nother', cmd + ' && other', cmd + ' --format=json', cmd + ' --tail']) {
    assert.equal(opsLogs(command, body), undefined, command);
  }
});

test('reject marker collisions, control sequences, bounds and insufficient savings', () => {
  for (const text of ['[Repeat next 1 line 999 times total]\n' + body, body + '\0', body + '\r',
    body + '\x1b[31m', body + 'diff --git a/demo b/demo', pulse.repeat(10),
    body + 'λ'.repeat(4097), '\n'.repeat(8192) + body, ('λ'.repeat(1000) + '\n').repeat(70),
    Array.from({ length: 800 }, (_, i) => `unique request ${i}\n`).join('') + pulse.repeat(20)]) {
    assert.equal(opsLogs(cmd, text), undefined);
  }
});
