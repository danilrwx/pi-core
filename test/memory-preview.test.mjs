import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti } from './host.mjs';
const { previewRecall } = await jiti.import('../extensions/memory/preview.ts');
const { default: memory, looksLikeSecret } = await jiti.import('../extensions/memory/index.ts');
const store = await jiti.import('../extensions/memory/store.ts');
const note = (id, text, props = {}) => ({ id, text, description: text, scope: 'project', type: 'project', tags: [], updatedAt: '2026', ...props });

test('preview separates stable notes, matches conditions rather than lessons, and forgets repeats between samples', () => {
  const notes = [note('a','Use TypeScript',{tags:['stable']}), note('b','Use staging',{trigger:'before desktop release'}), note('c','Run vitest')];
  const queries = ['давай','after desktop release','staging','before desktop release','run vitest','vitest'];
  const result = previewRecall(notes, queries, looksLikeSecret);
  assert.deepEqual(result.stable, [notes[0]]);
  assert.deepEqual(result.turns.map(t=>t.dynamic.map(n=>n.id)), [[],[],[],['b'],['c'],[]]);
  assert.equal(result.turns.at(-1).repeated,1);
  assert.equal(previewRecall(notes,['vitest'],looksLikeSecret).turns[0].dynamic.length,1);
});

test('preview rejects substrings and secret-like notes; bounds both tiers', () => {
  const notes = [note('a','регистрация'), note('b','token=abcdefghijk',{tags:['stable']})];
  const t = previewRecall(notes,['стра'],looksLikeSecret);
  assert.equal(t.turns[0].baseline,0);
  assert.equal(store.searchMemories(notes,"стра").length,1);
  assert.deepEqual([t.stable,t.turns[0].dynamic],[[],[]]);
  const many = Array.from({length:10},(_,i)=>note(String(i),`vitest ${i}`,{tags:i<4?['stable']:[]}));
  const r = previewRecall(many,['vitest'],looksLikeSecret);
  assert.equal(r.stable.length,3);
  assert.equal(r.turns[0].dynamic.length,3);
});

test('preview command reads only user prompts, does not call Jev or change storage', async t => {
  const prev = process.env.PI_MEMORY_DIR;
  const dir = await mkdtemp(join(tmpdir(),'pi-preview-'));
  process.env.PI_MEMORY_DIR = dir;
  t.after(()=>{if(prev===undefined) delete process.env.PI_MEMORY_DIR; else process.env.PI_MEMORY_DIR=prev;});
  await store.addMemory('/repo',{id:'runner',text:'vitest'});
  let cmd, report;
  memory({on(){}, registerTool(){}, registerCommand(_,c){ cmd=c; }});
  const ctx = {cwd:'/repo',ui:{notify(s){report=s;}},sessionManager:{getBranch:()=>['user','assistant','user'].map((role,i)=>({type:'message',message:{role,content:['/memory stats','vitest','давай'][i]}}))}};
  const snapshot = async()=>Promise.all((await readdir(dir,{recursive:true,withFileTypes:true})).filter(f=>f.isFile()).map(async f=>[f.name,await readFile(join(f.parentPath,f.name),'utf8')]));
  const before=await snapshot();
  await cmd.handler('preview',ctx);
  assert.match(report,/1 prompts/);
  assert.doesNotMatch(report,/runner/);
  await cmd.handler('preview vitest',ctx);
  assert.match(report,/project\/runner/);
  assert.deepEqual(await snapshot(),before);
});

test('shared preview compares a linked worktree without redirecting local memory', async t => {
  const { execFileSync } = await import('node:child_process');
  const { mkdir, writeFile } = await import('node:fs/promises');
  const root = await mkdtemp(join(tmpdir(),'pi-linked-'));
  const primary = join(root,'main tree'), linked = join(root,'linked');
  execFileSync('git',['init','-q',primary]);
  // Minimal Git administrative fixture: no checkout or changes to the caller repository.
  const admin = join(primary,'.git','worktrees','linked');
  await mkdir(admin,{recursive:true}); await mkdir(linked);
  await writeFile(join(linked,'.git'),`gitdir: ${admin}\n`);
  await writeFile(join(admin,'commondir'),'../..\n');
  await writeFile(join(admin,'gitdir'),join(linked,'.git')+'\n');
  await writeFile(join(admin,'HEAD'),'ref: refs/heads/linked\n');
  const old = process.env.PI_MEMORY_DIR;
  process.env.PI_MEMORY_DIR = join(root,'memory');
  t.after(()=>{if(old===undefined) delete process.env.PI_MEMORY_DIR; else process.env.PI_MEMORY_DIR=old;});
  await store.addMemory(primary,{text:'Run vitest',id:'primary-test'});
  let cmd, report;
  memory({on(){}, registerTool(){}, registerCommand(_,c){ cmd=c; }});
  const ctx={cwd:linked,ui:{notify(text){report=text;}}};
  await cmd.handler('preview --shared vitest',ctx);
  assert.match(report,/Primary worktree[^]*project\/primary-test/);
  await cmd.handler('preview vitest',ctx);
  assert.doesNotMatch(report,/primary-test/);
  assert.deepEqual(await store.loadAll(linked),[]);
});
