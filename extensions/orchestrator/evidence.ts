import { isUtf8 } from 'node:buffer';
import { execFile } from 'node:child_process';
import { delimiter, isAbsolute } from 'node:path';

const MAX_PATCH = 4 * 1024 * 1024;
const MAX_VIEW = 512 * 1024;
const gitFlags = ['--no-lazy-fetch', '--no-replace-objects', '--no-pager'];

type Source = { mr?: number; base?: string; head?: string };
type Evidence = { files: Record<string, string>; revision?: string };

function commit(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value)) throw new Error('Expected a full commit ID');
  return value.toLowerCase();
}

// Keep Git overrides, credentials, project selectors, pagers and shell startup hooks out of the child environment.
// glab resolves the current repository and uses its own existing login, never a caller-supplied host or token.
function run(cwd: string, signal: AbortSignal, bin: 'glab' | 'git', args: string[], maxBuffer: number, input = ''): Promise<string> {
  signal.throwIfAborted();
  const env: NodeJS.ProcessEnv = {
    PATH: '/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin', LC_ALL: 'C', NO_COLOR: '1',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1',
  };
  if (bin === 'glab') {
    env.PATH = process.env.PATH?.split(delimiter).filter(isAbsolute).join(delimiter) || env.PATH;
    env.HOME = process.env.HOME;
    env.XDG_CONFIG_HOME = process.env.XDG_CONFIG_HOME;
    env.GLAB_CONFIG_DIR = process.env.GLAB_CONFIG_DIR;
    env.GLAB_CHECK_UPDATE = 'false';
    env.GLAB_PROMPT_DISABLED = '1';
  }
  return new Promise((resolve, reject) => {
    const child = execFile(bin, args, { cwd, env, signal, encoding: 'buffer', maxBuffer, timeout: 15_000, killSignal: 'SIGKILL' }, (error, bytes) => {
      // Neither stderr nor the child_process error (which includes output) is safe for the model.
      if (signal.aborted) return reject(new Error('Evidence collection cancelled or timed out'));
      if (error || !isUtf8(bytes)) return reject(new Error(`${bin} evidence unavailable, invalid or too large`));
      resolve(bytes.toString('utf8'));
    });
    child.stdin?.on('error', () => {}).end(input);
  });
}

function headOf(json: string, iid: number) {
  try {
    const mr = JSON.parse(json);
    if (mr.iid !== iid) throw new Error();
    const sha = commit(mr.diff_refs?.head_sha ?? mr.sha);
    if (mr.sha != null && commit(mr.sha) !== sha) throw new Error();
    const metadata:Record<string,string|number>={iid,sha};
    for (const key of ['title','description']) {
      const value=mr[key];
      if (typeof value!=='string' || !value) continue;
      if (value.length>8192) {metadata[key]='[omitted: too long]';continue;}
      try {
        validateContent(value);
        metadata[key]=value;
      } catch { metadata[key]='[omitted: unsafe content]'; }
    }
    return {sha,metadata};
  } catch { throw new Error('Invalid MR identity or head SHA'); }
}

// Reject rather than silently truncating or rewriting the evidence used for review.
function patch(raw: string): string {
  const text = raw.replaceAll('\r\n', '\n');
  if (!/^(?:diff --git [^\n]+\n|--- [^\n]+\n\+\+\+ [^\n]+\n)/.test(text) ||
      /^(?:GIT binary patch|Binary files .* differ)$/m.test(text)) {
    throw new Error('Expected a nonempty text diff');
  }
  const sensitivePath = /(?:^|[\s/".])(?:\.env|\.ssh|\.aws|\.netrc|\.npmrc|kubeconfig|credentials?|secrets?|id_rsa|id_ed25519|pem|pfx|p12|key)(?:[\s/."_-]|$)/i;
  for (const header of text.matchAll(/^(?:diff --git |--- |\+\+\+ |rename (?:from|to) |copy (?:from|to) ).+$/gm)) {
    if (sensitivePath.test(header[0])) throw new Error('Potentially sensitive diff path');
  }
  validateContent(text);
  return text;
}

function validateContent(text:string) {
  if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}]/u.test(text)) throw new Error('Invalid diff or metadata');
  if (/-----BEGIN [^\n]{0,80}PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|glpat-|sk-|AKIA|bearer )[\w-]{16,}|:\/\/[^\s/:]+:[^\s/]+@/i.test(text) ||
      /(?:password|passwd|api[_-]?key|token|secret|authorization)["']?[ \t]*[:=][ \t]*["']?[^\s"']{4,}/i.test(text)) {
    throw new Error('Potential credentials in diff');
  }
}

export async function collectEvidence(cwd: string, source: Source, signal: AbortSignal): Promise<Evidence> {
  signal.throwIfAborted();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('Invalid evidence source');
  const keys = Object.keys(source);
  if (keys.length === 1 && keys[0] === 'mr') {
    const iid = source.mr;
    if (typeof iid !== 'number' || !Number.isSafeInteger(iid) || iid < 1) throw new Error('Expected a positive MR number');
    const view = async () => headOf(await run(cwd, deadline, 'glab', ['mr', 'view', String(iid), '--output', 'json'], MAX_VIEW), iid);
    const {sha,metadata} = await view();
    const diff = patch(await run(cwd, deadline, 'glab', ['mr', 'diff', String(iid), '--raw', '--color', 'never'], MAX_PATCH));
    if ((await view()).sha !== sha) throw new Error('MR head changed during evidence collection');
    return { files: { 'diff.patch': diff, 'mr.json': JSON.stringify(metadata) }, revision: sha };
  }
  if (keys.length !== 2 || !keys.includes('base') || !keys.includes('head')) throw new Error('Supply either mr or base and head');
  const base = commit(source.base), head = commit(source.head);
  const types = await run(cwd, deadline, 'git', [...gitFlags, 'cat-file', '--batch-check=%(objectname) %(objecttype)'], 1024, `${base}\n${head}\n`);
  if (types !== `${base} commit\n${head} commit\n`) throw new Error('Both revisions must be full local commit IDs');
  const diff = await run(cwd, deadline, 'git', [...gitFlags, 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames',
    '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/', `${base}..${head}`, '--'], MAX_PATCH);
  return { files: { 'diff.patch': patch(diff) }, revision: head };
}
