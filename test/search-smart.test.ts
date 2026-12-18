import assert from 'node:assert/strict';
import test from 'node:test';
import { groupRg } from '../extensions/output/meter.ts';

const dir = 'src/components/long shared path/транспорт/';
const file = dir + 'http-client.ts';
const blocks = Array.from({length:32},(_,i) => {
  const n = 5*i+1;
  return `${file}-${n}-\tbefore:1: x  \n${file}:${n+1}:\tneedle-2-x\n${file}-${n+2}-`;
});
const context = blocks.join('\n--\n');
const paths = Array.from({length:90},(_,i) => dir + `entry-${i}.ts`);

// Expand only what the model sees, independently of the production verifier.
function roundTrip(command:string, original:string) {
  const output = groupRg(command,original);
  assert.ok(output && output.length <= original.length-512);
  const restored:string[] = [];
  let prefix = '', path = '';
  for (const row of output.split('\n')) {
    if (!row) restored.push('');
    else if (row.startsWith('Dir: ')) prefix = row === 'Dir: (root)' ? '' : row.substring(5);
    else if (command.startsWith('rg --files')) restored.push(prefix+row);
    else if (row.startsWith('File: ')) path = prefix+row.substring(6);
    else if (row === '--') restored.push(row);
    else restored.push(path + row.replace(/^\d+/,'')[0] + row);
  }
  assert.equal(restored.join('\n'),original);
  return output;
}

test('rg context preserves match/context punctuation, whitespace, blank lines, file changes and separators', () => {
  const source = context+'\n--\n'+blocks[0].replaceAll(file,dir+'server.ts');
  for (const cmd of ['rg -n -C 1 needle src',"rg -n -w -C1 'needle' ./src",'rg -n -C 1 -w needle']) {
    for (const end of ['','\n']) {
      const output = roundTrip(cmd,source+end);
      assert.ok(output.startsWith(`File: ${file}\n1-\tbefore:1: x  \n2:\tneedle-2-x\n3-\n--\n`));
    }
  }
});

test('common directory prefixes compress numbered matches and file lists without sorting or losing duplicates', () => {
  const names = [...paths,'root.ts',...paths.slice(0,5),...paths.map(p => './other/'+p)];
  const files = roundTrip('rg --files',names.join('\n')+'\n');
  assert.ok(files.startsWith(`Dir: ${dir}\nentry-0.ts\n`));
  assert.match(files,/Dir: \(root\)\nroot.ts\nDir: src\//);
  const matches = roundTrip('rg -n needle src',names.map(p => `${p}:4:needle: \t`).join('\n'));
  assert.ok(matches.startsWith(`Dir: ${dir}\nFile: entry-0.ts\n4:needle: \t`));
  const nested = paths.map((_,i) => `${dir}service-${i}/index.ts`).join('\n');
  assert.ok(roundTrip('rg --files ./src',nested).startsWith(`Dir: ${dir}\nservice-0/index.ts`));
  const multi = paths.map(p => blocks[0].replaceAll(file,p)).join('\n--\n');
  assert.ok(roundTrip('rg -n -C1 needle',multi).startsWith(`Dir: ${dir}\nFile: entry-0.ts`));
});

test('reject shell composition, raw requests, unrecognized options, diagnostics and ambiguous context', () => {
  for (const cmd of ['rg -n -C1 needle','rg --files']) {
    const source = cmd === 'rg --files' ? paths.join('\n') : context;
    for (const suffix of [' # raw',' | sort','; pwd',' || echo',' > out',' && pwd','\npwd',' $(pwd)',' `pwd`',' --json',' -0',' --color always']) {
      assert.equal(groupRg(cmd+suffix,source),undefined,cmd+suffix);
    }
    for (const extra of ['\nrg: error: failed','\n\n','\r\n','\0','\x1b[0m']) assert.equal(groupRg(cmd,source+extra),undefined);
    assert.equal(groupRg(cmd,source.repeat(80)),undefined);
    assert.equal(groupRg(cmd,source.slice(0,800)),undefined);
  }
  for (const source of [context+'\n--','--\n'+context,context.replace('-1-','-0-'),context.replace('-3-','-4-'),
    context.replace(file,'other.ts'),context.replaceAll(file,'src/name-1-ambiguous.ts'),context.replace(':2:', '-2-'),
    context.replaceAll('--\n',''),context.replace(':2:',':2-')]) assert.equal(groupRg('rg -n -C 1 needle',source),undefined);
  assert.equal(groupRg('rg -n needle',context),undefined);
  assert.equal(groupRg('rg --files',paths.map((_,i) => `plain-file-number-${i}.ts`).join('\n')),undefined);
});
