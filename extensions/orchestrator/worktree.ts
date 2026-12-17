import { isUtf8 } from 'node:buffer';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const limit = 64 * 1024;
const source = /^(?:Makefile|Dockerfile|CMakeLists\.txt|[\w.-]+\.(?:[cm]?[jt]sx?|pyi?|go|rs|rb|php|java|kt|scala|swift|c|cc|cpp|h|hpp|cs|lua|sh|bash|zsh|sql|proto|html|css|scss|vue|svelte|mdx?|rst|txt|json|ya?ml|toml))$/i;
const sensitive = /secret|credential|password|passwd|private|token|keychain|keystore|kubeconfig|netrc|npmrc|api[_-]?key|(?:^|[._/-])(?:env|ssh|aws|gcloud|gnupg|auth|keys?|id_rsa|id_dsa|id_ecdsa|id_ed25519|pem|pfx|p12|certs?|vault|cookies?|shadow|tfstate|node_modules)(?:[._/-]|$)/i;
const secretText = /-----BEGIN [^\r\n]{0,80}PRIVATE KEY-----|(?:password|passwd|api[_-]?key|token|secret|authorization)["']?\s*[:=]\s*["']?[^\s"']{4,}|(?:gh[pousr]_|github_pat_|glpat-|sk-|AKIA|bearer )[a-zA-Z0-9_-]{16,}|:\/\/[^\s/:]+:[^\s/]+@/i;

function checkText(text: string) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > limit || /[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}\p{Cs}]/u.test(text.replaceAll('\r\n','\n')) ||
      secretText.test(text) || text.startsWith('version https://git-lfs.github.com/spec/')) throw new Error('Expected non-sensitive UTF-8 text up to 64 KiB');
}

function pathsFor(write: string[]) {
  if (!Array.isArray(write) || !write.length || write.length > 16) throw new Error('Expected 1–16 worker paths');
  const paths = Array.from({length:write.length}, (_,i) => Object.getOwnPropertyDescriptor(write, i)?.value as string);
  for (const path of paths) {
    if (typeof path !== 'string' || path.length > 512 || sensitive.test(path) || !source.test(basename(path)) ||
        !path.split('/').every(part => /^[a-zA-Z0-9_][\w.-]{0,254}$/.test(part) && !part.endsWith('.') && !Object.hasOwn(Object.prototype,part))) {
      throw new Error('Unsafe worker path');
    }
  }
  const names = paths.map(p => p.toLowerCase());
  if (new Set(names).size !== names.length || names.some(p => names.some(q => q.startsWith(p+'/')))) throw new Error('Overlapping worker paths');
  return paths;
}

// Read Git metadata only. Never invoke status/diff, clean filters, hooks, or remote helpers.
function git(cwd: string, args: string[], signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  return new Promise((ok,fail) => {
    const child = execFile('git', ['--no-lazy-fetch','--no-replace-objects','-c','core.fsmonitor=false',...args], {
      cwd, signal, timeout:5000, killSignal:'SIGKILL', maxBuffer:1024*1024, encoding:'utf8',
      env:{PATH:'/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin',LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
        GIT_ALLOW_PROTOCOL:'',GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0'},
    }, (error,stdout) => {
      if (error && !(args[0]==='check-ignore' && error.code===1)) fail(signal.reason ?? new Error('Cannot verify worker worktree'));
      else ok(stdout);
    });
    child.stdin?.end();
  });
}

async function identity(cwd:string, signal:AbortSignal) {
  const out = await git(cwd,['rev-parse','--show-toplevel','--path-format=absolute','--git-common-dir','--verify','HEAD^{commit}'],signal);
  const [root,common,head] = out.split('\n');
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head) || realpathSync(root)!==root) throw new Error('Invalid worker worktree');
  return {root,common:realpathSync(common),head};
}

// Compare exact tree and index entries, including mode; reject conflicts, links and gitlinks.
async function tracked(root:string, head:string, paths:string[], signal:AbortSignal) {
  const parents = new Set<string>();
  for (const path of paths) for (let dir=dirname(path); dir!=='.'; dir=dirname(dir)) parents.add(dir);
  const [tree,index] = await Promise.all([
    git(root,['ls-tree','-z',head,'--',...parents,...paths],signal),
    git(root,['ls-files','--stage','-z','--',...paths],signal),
  ]);
  const blobs = new Map<string,string>();
  for (const entry of tree.split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t'), meta = entry.slice(0,tab), path = entry.slice(tab+1);
    if (parents.has(path) && !meta.startsWith('040000 tree ')) throw new Error('Unsafe worker ancestor');
    if (!paths.includes(path)) continue;
    if (!/^100(?:644|755) blob [0-9a-f]+$/.test(meta)) throw new Error('Unsafe worker tree entry');
    blobs.set(path,meta.replace(' blob ',' ')+' 0');
  }
  const entries = index.split('\0').filter(Boolean);
  if (entries.length !== blobs.size || entries.some(entry => {
    const [meta,path] = entry.split('\t');
    return blobs.get(path)!==meta;
  })) throw new Error('Dirty worker index');
  const missing = paths.filter(p=>!blobs.has(p));
  if (missing.length && await git(root,['check-ignore','--',...missing],signal)) throw new Error('Ignored worker path');
  return blobs;
}

const stat = (path:string) => lstatSync(path,{throwIfNoEntry:false,bigint:true});
function inspect(path:string) {
  const info = stat(path);
  if (!info) return;
  if (!info.isFile() || info.nlink!==1n || info.size>limit || (info.mode & 0o7000n)) throw new Error('Unsafe worker file');
  const fd = openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd,{bigint:true});
    const bytes = Buffer.alloc(Number(info.size));
    if (file.dev!==info.dev || file.ino!==info.ino || file.ctimeNs!==info.ctimeNs ||
        readSync(fd,bytes,0,bytes.length,0)!==bytes.length || fstatSync(fd,{bigint:true}).ctimeNs!==info.ctimeNs || !isUtf8(bytes)) {
      throw new Error('Changed or non-text worker file');
    }
    const text = bytes.toString();
    checkText(text);
    return {text,mode:Number(info.mode & 0o777n),stamp:`${info.dev}:${info.ino}:${info.mtimeNs}:${info.mode}`};
  } finally { closeSync(fd); }
}

type Original = ReturnType<typeof inspect>;

// Keep parent descriptors alive through publication and rollback. On Linux, resolve
// each child relative to its pinned parent even if another process swaps a directory.
function directories(root:string) {
  const handles:number[] = [];
  const made:string[] = [];
  const pinned = new Map<string,string>();
  function directory(dir:string, create:boolean):string|undefined {
    if (pinned.has(dir)) return pinned.get(dir);
    let path = root;
    if (dir!=='.') {
      const parent = directory(dirname(dir),create);
      if (!parent) return;
      path = join(parent,basename(dir));
      if (!stat(path)) {
        if (!create) return;
        mkdirSync(path,{mode:0o755});
        made.push(path);
      }
    }
    const fd = openSync(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
    handles.push(fd);
    const anchor = process.platform==='linux' ? `/proc/self/fd/${fd}` : join(root,dir);
    if (realpathSync.native(anchor)!==join(root,dir) || (dir!=='.' && stat(join(anchor,'.git')))) throw new Error('Unsafe or nested worker directory');
    pinned.set(dir,anchor);
    return anchor;
  }
  return {
    target(path:string, create=false) {
      const parent = directory(dirname(path),create);
      return parent && join(parent,basename(path));
    },
    close() {
      for (const dir of made.reverse()) {
        try { rmdirSync(dir); } catch { /* Never remove a nonempty directory. */ }
      }
      for (const fd of handles) closeSync(fd);
    },
  };
}

function checkOriginal(file:Original, expected:Original) {
  if (file?.stamp!==expected?.stamp || file?.text!==expected?.text) throw new Error('Worker target changed');
}

type Edit = { path:string; target:string; temp:string; original:Original; saved:boolean; published:boolean; stamp?:bigint };

function publish(root:string, changes:Map<string,string>, originals:Map<string,Original>, signal:AbortSignal) {
  const dirs = directories(root);
  const edits:Edit[] = [];
  try {
    for (const [path,text] of changes) {
      signal.throwIfAborted();
      const target = dirs.target(path,true)!;
      const original = originals.get(path);
      checkOriginal(inspect(target),original);
      const temp = mkdtempSync(join(dirname(target),'.pi-worker-'));
      edits.push({path,target,temp,original,saved:false,published:false});
      const staged = join(temp,'new');
      writeFileSync(staged,text,{flag:'wx',mode:0o644});
      if (original) chmodSync(staged,original.mode);
      edits.at(-1)!.stamp = stat(staged)!.mtimeNs;
    }
    // No awaits between final validation and publication. Never overwrite a
    // competing create. Verify the actual inode moved aside, not just its name.
    for (const edit of edits) {
      signal.throwIfAborted();
      const {target,temp,original,path} = edit;
      if (realpathSync.native(dirname(target))!==dirname(join(root,path))) throw new Error('Worker directory changed');
      if (original) {
        checkOriginal(inspect(target),original);
        const backup = join(temp,'old');
        renameSync(target,backup);
        edit.saved = true;
        checkOriginal(inspect(backup),original);
      }
      linkSync(join(temp,'new'),target);
      edit.published = true;
    }
    signal.throwIfAborted();
    for (const edit of edits) {
      const installed = stat(edit.target);
      if (installed?.ino!==stat(join(edit.temp,'new'))?.ino || installed?.mtimeNs!==edit.stamp) throw new Error('Worker target changed');
      if (edit.saved) checkOriginal(inspect(join(edit.temp,'old')),edit.original);
    }
    return [...changes.keys()];
  } catch (error) {
    let conflict = false;
    for (const edit of edits.reverse()) {
      const {target,temp} = edit;
      try {
        if (edit.published) {
          const installed = stat(target);
          if (installed?.ino!==stat(join(temp,'new'))?.ino || installed?.mtimeNs!==edit.stamp) throw new Error('Worker target replaced');
          unlinkSync(target);
        }
        if (edit.saved) linkSync(join(temp,'old'),target);
      } catch {
        // A concurrent replacement wins. Retain the backup for manual recovery.
        edit.saved = false;
        conflict = true;
      }
    }
    if (conflict) throw new Error('Concurrent worktree change during rollback; inspect .pi-worker-* backups');
    throw error;
  } finally {
    for (const {temp,saved} of edits) {
      try { unlinkSync(join(temp,'new')); } catch { /* Incomplete staging. */ }
      if (saved) try { unlinkSync(join(temp,'old')); } catch { /* Keep recovery copy. */ }
      try { rmdirSync(temp); } catch { /* Keep recovery copy. */ }
    }
    dirs.close();
  }
}

export async function registeredWorktree(cwd:string, worktree:string|undefined, signal:AbortSignal) {
  signal.throwIfAborted();
  const base = await identity(cwd,signal);
  const root = worktree===undefined ? base.root : resolve(cwd,worktree);
  if (worktree==='' || /[\p{Cc}\p{Cs}]/u.test(root)) throw new Error('Invalid worker worktree');
  async function registered(stop:AbortSignal) {
    const list = await git(base.root,['worktree','list','--porcelain','-z'],stop);
    const entry = list.split('\0\0').find(record=>record.startsWith(`worktree ${root}\0`));
    const head = entry?.split('\0')[1]?.match(/^HEAD ([a-f0-9]{40}|[a-f0-9]{64})$/)?.[1];
    if (!head || realpathSync(root)!==root) throw new Error('Expected a registered worktree of this repository');
    return head;
  }
  const head = await registered(signal);
  const initial = stat(root)!;

  async function verifyIdentity(stop:AbortSignal) {
    const current = await identity(root,stop);
    stop.throwIfAborted();
    const now = stat(root);
    if (current.root!==root || current.common!==base.common || current.head!==head || now?.dev!==initial.dev || now.ino!==initial.ino) {
      throw new Error('Worker worktree or HEAD changed');
    }
  }
  await verifyIdentity(signal);
  return {root,head,async verify(stop:AbortSignal) {
    if (await registered(stop)!==head) throw new Error('Worker HEAD changed');
    await verifyIdentity(stop);
  }};
}

export async function workerScope(cwd:string, worktree:string|undefined, write:string[], signal:AbortSignal) {
  signal.throwIfAborted();
  const paths = pathsFor(write);
  const {root,head,verify} = await registeredWorktree(cwd,worktree,signal);

  async function snapshot(stop:AbortSignal) {
    const blobs = await tracked(root,head,paths,stop);
    await verify(stop);
    const dirs = directories(root);
    const result = new Map<string,Original>();
    try {
      for (const path of paths) {
        const target = dirs.target(path);
        const file = target ? inspect(target) : undefined;
        const expected = blobs.get(path);
        if (file) {
          const oid = createHash(head.length===40?'sha1':'sha256').update(`blob ${Buffer.byteLength(file.text)}\0`).update(file.text).digest('hex');
          const mode = file.mode & 0o100 ? '100755' : '100644';
          if (`${mode} ${oid} 0`!==expected) throw new Error('Dirty or untracked worker target');
        } else if (expected) throw new Error('Deleted worker target');
        result.set(path,file);
      }
      return result;
    } finally { dirs.close(); }
  }

  const originals = await snapshot(signal);
  const files:Record<string,string> = {};
  for (const [path,file] of originals) if (file) files[path] = file.text;
  return {root,head,files,async apply(changes:Map<string,string>, stop:AbortSignal):Promise<string[]> {
    stop.throwIfAborted();
    const updates = new Map<string,string>();
    for (const [path,text] of changes) {
      if (!originals.has(path)) throw new Error('Outside worker write scope');
      checkText(text);
      if (originals.get(path)?.text!==text) updates.set(path,text);
    }
    const current = await snapshot(stop);
    for (const [path,file] of originals) checkOriginal(current.get(path),file);
    return publish(root,updates,originals,stop);
  }};
}
