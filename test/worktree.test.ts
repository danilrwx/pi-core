import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { workerScope } from '../extensions/orchestrator/worktree.ts';

const signal = new AbortController().signal;
function fixture(t:TestContext) {
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'pi worker-')));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const root = join(base,'project');
  fs.mkdirSync(root);
  const git = (...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8',env:{
    PATH:'/usr/bin:/bin',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
    GIT_AUTHOR_NAME:'Test',GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_NAME:'Test',GIT_COMMITTER_EMAIL:'test@example.invalid',
  }}).trim();
  const write = (path:string, value:string|Buffer)=>fs.writeFileSync(join(root,path),value);
  const read = (path:string)=>fs.readFileSync(join(root,path),'utf8');
  const scope = (...paths:string[])=>workerScope(root,undefined,paths,signal);
  git('init','-q');
  fs.mkdirSync(join(root,'src'));
  write('src/a.ts','export const a = 1;\r\n');
  write('src/b.ts','original\n');
  write('run.sh','echo hello\n');
  fs.chmodSync(join(root,'run.sh'),0o755);
  write('.gitignore','ignored/\n');
  git('add','.');
  git('commit','-qm','temporary fixture');
  return {base,root,write,read,git,scope};
}

test('exact root-relative snapshots from subdirectories, creating parents and preserving executable mode', async t=>{
  const {root,git,read,write} = fixture(t);
  write('src/b.ts','unrelated dirty data');
  const names = ['src/a.ts','src/new.ts','lib/nested/new.ts','lib/nested/empty.md','run.sh'];
  const scope = await workerScope(join(root,'src'),undefined,names,signal);
  assert.equal(scope.root,root);
  assert.equal(scope.head,git('rev-parse','HEAD'));
  assert.deepEqual(scope.files,{'src/a.ts':'export const a = 1;\r\n','run.sh':'echo hello\n'});
  names.push('extra.ts');
  Object.assign(scope.files,{'extra.ts':'fake'});
  await assert.rejects(scope.apply(new Map([['extra.ts','x']]),signal));
  const changes = new Map([['src/a.ts',read('src/a.ts')],['lib/nested/new.ts','π'],['lib/nested/empty.md',''],['run.sh','echo yes\n']]);
  const pending = scope.apply(changes,signal);
  changes.set('extra.ts','not allowed');
  assert.deepEqual(await pending,['lib/nested/new.ts','lib/nested/empty.md','run.sh']);
  assert.equal(read('lib/nested/new.ts'),'π');
  assert.equal(read('lib/nested/empty.md'),'');
  assert.equal(read('run.sh'),'echo yes\n');
  assert.equal(fs.statSync(join(root,'run.sh')).mode & 0o777,0o755);
  assert.equal(read('src/b.ts'),'unrelated dirty data');
  assert.equal(git('diff','--cached','--name-only'),'');
  for(const path of ['extra.ts','src/new.ts']) assert.ok(!fs.existsSync(join(root,path)));
  assert.ok(!fs.readdirSync(root).some(name=>name.startsWith('.pi-worker-')));
});

test('only registered roots of the same repository are eligible, including linked worktrees',async t=>{
  const {base,root,git,read} = fixture(t);
  const linked = join(base,'linked');
  git('worktree','add','-q','--detach',linked);
  const scope = await workerScope(root,'../linked',['src/b.ts'],signal);
  assert.equal(scope.root,linked);
  await scope.apply(new Map([['src/b.ts','linked only']]),signal);
  assert.equal(read('src/b.ts'),'original\n');
  assert.equal(fs.readFileSync(join(linked,'src/b.ts'),'utf8'),'linked only');
  assert.equal((await workerScope(linked,root,['src/b.ts'],signal)).root,root);
  const other = fixture(t);
  fs.symlinkSync(linked,join(base,'alias'));
  for (const dir of [other.root,join(linked,'src'),join(base,'alias'),base,'',join(base,'missing')]) {
    await assert.rejects(workerScope(root,dir,['src/b.ts'],signal),dir);
  }
  await assert.rejects(workerScope(base,undefined,['src/b.ts'],signal));
});

test('rejects unsafe paths, symlink parents and leaves, hardlinks, sensitive and non-text data',async t=>{
  const {root,base,scope,git,write} = fixture(t);
  for (const path of ['','.', '..','src/../b.ts','a//b.ts','./a.ts','src/a.ts/','/a.ts','src\\x.ts','--help.ts',
    'src/*.ts','src/a b.ts','x\ny.ts','src/:(glob).ts','__proto__/x.ts','constructor/x.ts','src/.hidden.ts',
    '.git/config','src/.Git/config.ts','src/.env','credentials.json','src/api-key.txt','src/secrets.yaml','kubeconfig.yaml',
    'id_rsa.txt','cookies.json','auth/data.ts','node_modules/a.js','file.exe','ignored/new.ts','run.sh/nested.ts']) {
    await assert.rejects(scope(path),path);
  }
  await assert.rejects(scope());
  await assert.rejects(scope('src/a.ts','src/a.ts'));
  await assert.rejects(scope('new.ts','new.ts/a.ts'));
  await assert.rejects(scope(...Array.from({length:17},(_,i)=>'n'+i+'.ts')));
  fs.symlinkSync(base,join(root,'link'));
  fs.symlinkSync('src/b.ts',join(root,'alias.ts'));
  write('bad.ts',Buffer.from([0xff]));
  write('nul.ts','a\0b');
  write('huge.ts','π'.repeat(32769));
  write('config.ts','password = "fictional-password"');
  git('add','.');git('commit','-qm','unsafe fixture');
  fs.linkSync(join(root,'src/b.ts'),join(base,'hardlink.ts'));
  fs.mkdirSync(join(root,'nested','.git'),{recursive:true});
  for(const path of ['link/new.ts','alias.ts','bad.ts','nul.ts','huge.ts','config.ts','src/b.ts','nested/new.ts']) {
    await assert.rejects(scope(path),path);
  }
  const safe = await scope('src/a.ts','new/f.ts');
  for (const value of ['token = "fictional-token"','\0','\ud800','π'.repeat(32769)]) {
    await assert.rejects(safe.apply(new Map([['new/f.ts','ok'],['src/a.ts',value]]),signal));
    assert.ok(!fs.existsSync(join(root,'new')));
  }
});

test('protects dirty, untracked, deleted and staged targets even if the working bytes match HEAD',async t=>{
  const {root,scope,git,write,read} = fixture(t);
  const original = read('src/a.ts');
  write('new.ts','untracked');
  write('src/a.ts','changed');
  fs.unlinkSync(join(root,'src/b.ts'));
  for(const path of ['new.ts','src/a.ts','src/b.ts']) await assert.rejects(scope(path));
  git('add','src/a.ts');
  write('src/a.ts',original);
  await assert.rejects(scope('src/a.ts'),/index/);
  git('update-index','--assume-unchanged','run.sh');
  write('run.sh','ignored by git status');
  await assert.rejects(scope('run.sh'));
  assert.equal(read('new.ts'),'untracked');
});

test('preflight rejects every stale target before publishing a sibling or creating parents',async t=>{
  const {root,scope,git,write,read} = fixture(t);
  const edits = new Map([['new/nested/f.ts','create'],['src/b.ts','overwrite']]);
  const first = await scope(...edits.keys());
  write('src/b.ts','editor change');
  await assert.rejects(first.apply(edits,signal));
  assert.equal(read('src/b.ts'),'editor change');
  assert.equal(fs.existsSync(join(root,'new')),false);
  git('add','src/b.ts');
  write('src/b.ts','original\n');
  await assert.rejects(first.apply(edits,signal),/index/);
  assert.equal(fs.existsSync(join(root,'new')),false);
  const next = await scope('src/a.ts','new/nested/f.ts');
  git('commit','-qm','unrelated revision');
  await assert.rejects(next.apply(new Map([['new/nested/f.ts','create']]),signal),/HEAD/);
  assert.equal(fs.existsSync(join(root,'new')),false);
});

test('revalidates symlink swaps and concurrent creates without following or replacing them',async t=>{
  const {root,base,scope,read,write} = fixture(t);
  const s = await scope('new/a.ts','src/b.ts');
  const updates = new Map([['src/b.ts','replace'],['new/a.ts','create']]);
  fs.symlinkSync(base,join(root,'new'));
  await assert.rejects(s.apply(updates,signal));
  assert.equal(fs.existsSync(join(base,'a.ts')),false);
  fs.unlinkSync(join(root,'new'));
  fs.mkdirSync(join(root,'new'));
  write('new/a.ts','editor');
  await assert.rejects(s.apply(updates,signal));
  assert.equal(read('new/a.ts'),'editor');
  assert.equal(read('src/b.ts'),'original\n');
});

test('two simultaneous proposals cannot silently overwrite one another',async t=>{
  const {scope,read} = fixture(t);
  const a = await scope('src/b.ts'), b = await scope('src/b.ts');
  const results = await Promise.allSettled([a.apply(new Map([['src/b.ts','one']]),signal),b.apply(new Map([['src/b.ts','two']]),signal)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(read('src/b.ts'),results[0].status==='fulfilled'?'one':'two');
});

test('a racing create during publication rolls back replacements and newly created files',async t=>{
  const {scope,root,write,read} = fixture(t);
  const updates = new Map([['src/b.ts','replacement'],['fresh/nested/f.ts','first'],['last.ts','last']]);
  const s = await scope(...updates.keys());
  const link = fs.linkSync;
  const mock = t.mock.method(fs,'linkSync',(from:fs.PathLike,to:fs.PathLike)=>{
    if (String(to).endsWith('/last.ts')) write('last.ts','concurrent');
    link(from,to);
  });
  syncBuiltinESMExports();
  try { await assert.rejects(s.apply(updates,signal),/EEXIST/); }
  finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(read('src/b.ts'),'original\n');
  assert.equal(read('last.ts'),'concurrent');
  assert.equal(fs.existsSync(join(root,'fresh')),false);
  assert.deepEqual(fs.readdirSync(join(root,'src')).sort(),['a.ts','b.ts']);
});

test('rollback preserves a concurrent replacement and the original backup on conflict',async t=>{
  const {scope,root,write,read} = fixture(t);
  const updates = new Map([['src/b.ts','replacement'],['last.ts','last']]);
  const s = await scope(...updates.keys());
  const link = fs.linkSync;
  const mock = t.mock.method(fs,'linkSync',(from:fs.PathLike,to:fs.PathLike)=>{
    if (String(to).endsWith('/last.ts')) {
      write('src/incoming.ts','editor version');
      fs.renameSync(join(root,'src/incoming.ts'),join(root,'src/b.ts'));
      throw new Error('injected publication failure');
    }
    link(from,to);
  });
  syncBuiltinESMExports();
  try { await assert.rejects(s.apply(updates,signal),/inspect .pi-worker/); }
  finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(read('src/b.ts'),'editor version');
  const backup = fs.readdirSync(join(root,'src')).find(name=>name.startsWith('.pi-worker-'));
  assert.ok(backup);
  assert.equal(read(join('src',backup,'old')),'original\n');
  assert.ok(!fs.existsSync(join(root,'last.ts')));
});

test('cancellation before and during publication leaves no edits',async t=>{
  const {scope,root,read} = fixture(t);
  const ctrl = new AbortController();
  const stop = new Error('stop');
  const updates = new Map([['src/b.ts','replacement'],['new/f.ts','new']]);
  const s = await scope(...updates.keys());
  await assert.rejects(workerScope(root,undefined,['src/a.ts'],AbortSignal.abort(stop)),stop);
  await assert.rejects(s.apply(updates,AbortSignal.abort(stop)),stop);
  const link = fs.linkSync;
  const mock = t.mock.method(fs,'linkSync',(from:fs.PathLike,to:fs.PathLike)=>{
    link(from,to);
    ctrl.abort(stop);
  });
  syncBuiltinESMExports();
  try { await assert.rejects(s.apply(updates,ctrl.signal),stop); }
  finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(read('src/b.ts'),'original\n');
  assert.equal(fs.existsSync(join(root,'new')),false);
});
