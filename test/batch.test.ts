import assert from 'node:assert/strict';
import test from 'node:test';
import { batchPreview } from '../extensions/output/batch.ts';

const path = 'internal/controllers/example/reconcile.go:';
const matches = (count:number) => Array.from({length:count},(_,i) => `${path}${i+1}:\tvalue: ${i}  `).join('\n');
const row = (ns:string,name:string,status:string,restarts:string,age:string) =>
  ns.padEnd(13)+name.padEnd(28)+status.padEnd(24)+restarts.padEnd(18)+age;
const table = [row('NAMESPACE','NAME','STATUS','RESTARTS','AGE'),
  ...Array.from({length:45},(_,i) => row('demo','worker-'+i,i===17?'CrashLoopBackOff':'Running',i===17?'11 (2m ago)':'0','12h'))].join('\n');
const command = "cd ./src && rg -n 'x|y' .; kubectl -n demo get pods && glab mr list";

// Decode the visible preview alone; no original store, shell or command input.
function expand(preview:string) {
  const lines = preview.split('\n'), out:string[] = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i++];
    const run = /^\[Prefix next (\d+) lines with (.*:)\]$/.exec(line);
    if (run) {
      for (let n = 0; n < Number(run[1]); n++) out.push(run[2]+lines[i++]);
      continue;
    }
    const title = /^\[Columns: (.+)\]$/.exec(line)?.[1];
    if (!title) { out.push(line); continue; }
    out.push(title);
    const columns = [...title.matchAll(/\S+/g)];
    const count = /^Complete table: (\d+) records\.$/.exec(lines[i++]);
    assert.ok(count);
    const fields = new Map<string,string>();
    while (lines[i].startsWith('All rows: ')) {
      const fixed = /^All rows: (\S+) = (.+)$/.exec(lines[i++]);
      assert.ok(fixed);
      fields.set(fixed[1],fixed[2]);
    }
    const names = lines[i++].split('\t');
    for (let n = 0; n < Number(count[1]); n++) {
      const values = lines[i++].split('\t');
      assert.equal(values.length,names.length);
      names.forEach((name,j) => fields.set(name,values[j]));
      out.push(columns.map((col,j) => {
        const value = fields.get(col[0]);
        assert.ok(value);
        return j+1 === columns.length ? value : value.padEnd(columns[j+1].index! - col.index!);
      }).join(''));
    }
  }
  return out.join('\n');
}

function check(cmd:string, source:string) {
  const preview = batchPreview(cmd,source);
  assert.ok(preview);
  assert.ok(Buffer.byteLength(source)-Buffer.byteLength(preview) >= 512);
  assert.equal(expand(preview),source);
  return preview;
}

test('direct mixed batches recover exact matches, column widths, static cells and unrelated diagnostics', () => {
  const other = 'Warning: still here\n\n{"title":"A  B"}\nошибка\t  ';
  for (const end of ['','\n']) {
    const input = [other,matches(14),other,table,'ERROR: 503',matches(11),table,other].join('\n')+end;
    const preview = check(command,input);
    assert.equal(preview.split('[Prefix next ').length,3);
    assert.equal(preview.split('[Columns: ').length,3);
    assert.ok(preview.includes(other));
    assert.match(preview,/worker-17\tCrashLoopBackOff\t11 \(2m ago\)/);
    assert.match(preview,/All rows: NAMESPACE = demo/);
  }
});

test('aggregate savings from adjacent runs only, without modifying similar unnumbered lines', () => {
  const source = [matches(9),path+'0:zero',path+'x:not numbered',matches(9),'unrelated',''].join('\n');
  for (const cmd of ['cd src; grep -rn value .','rg -n value .\nglab ci trace 42', 'cd "path with spaces" && grep --line-number value a b']) {
    const preview = check(cmd,source);
    assert.equal(preview.split('[Prefix next 9 lines').length,3);
    assert.ok(preview.includes(path+'0:zero\n'+path+'x:not numbered'));
  }
  assert.equal(batchPreview(command,matches(9)),undefined);
});

test('table detection is contiguous, requires a column command, and leaves malformed rows untouched', () => {
  const cmd = 'glab api projects/1; kubectl get pods -A -o wide';
  check(cmd,'before\n'+table+'\nafter');
  assert.equal(batchPreview('cd src && rg -n a',table),undefined);
  assert.equal(batchPreview(cmd,matches(50)),undefined);
  for (const broken of [table.replace('worker-17',' worker-17'),table.replace('worker-17','wörker-17'),
    table.replace('STATUS','NAME  '),table.replace('worker-17','worker-17\t')]) {
    assert.equal(batchPreview(cmd,broken),undefined);
    assert.ok(check(command,broken+'\n'+matches(40)).startsWith(broken+'\n'));
  }
});

test('unsafe shells, ambiguous framing, truncation and excessive UTF-8 bytes bypass preview', () => {
  const source = matches(60)+'\nother\n'+table;
  for (const cmd of ['rg -n x', 'cd src && sh -c "rg -n x"', 'rg -n x | sort; kubectl get pods',
    'cd src; rg -n x # raw', 'rg -n x && kubectl get pods #raw', 'cd src && rg --json -n x',
    'rg -n x > out; glab mr list','rg -n x || kubectl get pods','cd src; rg -n $(pwd)',
    'cd src; rg -n `pwd`','cd src; rg -n x;','cd src; kubectl get pods -o json', 'cd src; kubectl get --raw=/api']) {
    assert.equal(batchPreview(cmd,source),undefined,cmd);
  }
  for (const extra of ['[Prefix next 1 lines with foo:]','[Columns: NAME STATUS]','Complete table: 1 records.',
    '[Partial result: timeout]','[Showing lines 1-19 of 500.]','[Output truncated]','Command exited with code 1','\x1b[0m','\r','\0']) {
    assert.equal(batchPreview(command,source+'\n'+extra),undefined,extra);
  }
  const exact = source+'\n'+'x'.repeat(131072-Buffer.byteLength(source)-1);
  check(command,exact);
  assert.equal(batchPreview(command,exact.slice(0,-1)+'é'),undefined);
});
