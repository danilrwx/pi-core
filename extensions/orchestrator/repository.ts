import { execFile } from 'node:child_process';
import { isUtf8 } from 'node:buffer';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

const MAX_FILE = 128 * 1024;
const MAX_RESULT = 8192;
const MAX_BATCH = 1024 * 1024;
const source = /(?:^|\/)(?:Makefile|Dockerfile|CMakeLists\.txt|[\w.-]+\.(?:[cm]?[jt]sx?|pyi?|go|rs|rb|php|java|kt|scala|swift|c|cc|cpp|h|hpp|cs|lua|sh|bash|zsh|sql|proto|html|css|scss|vue|svelte|mdx?|rst|txt|json|ya?ml|toml))$/i;
const sensitive = /secret|credential|password|passwd|private|token|keychain|keystore|kubeconfig|netrc|npmrc|api[_-]?key|(?:^|[._/-])(?:env|ssh|aws|gcloud|gnupg|auth|keys?|id_rsa|id_dsa|id_ecdsa|id_ed25519|pem|pfx|p12|certs?|vault|cookies?|shadow|tfstate)(?:[._/-]|$)/i;
const secretText = /-----BEGIN [^\r\n]{0,80}PRIVATE KEY-----|(?:password|passwd|api[_-]?key|token|secret|authorization)["']?\s*[:=]\s*["']?[^\s"']{4,}|(?:gh[pousr]_|github_pat_|glpat-|sk-|AKIA|bearer )[a-zA-Z0-9_-]{16,}|:\/\/[^\s/:]+:[^\s/]+@/i;

function safePath(path: unknown): path is string {
  return typeof path === 'string' && path.length <= 512 && !sensitive.test(path) &&
    path.split('/').every(part => /^[a-zA-Z0-9_][\w.-]*$/.test(part));
}

// No shell, inherited repository overrides, user config, replace refs, filters or promisor fetches.
function git(cwd: string, args: string[], input = '', signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['--no-lazy-fetch', '--no-replace-objects', '--literal-pathspecs', ...args], {
      cwd, signal, encoding: 'buffer', timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 2 * MAX_BATCH,
      env: { PATH: '/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    }, (error, stdout) => {
      if (error) reject(signal?.reason ?? new Error('Committed repository data unavailable or scope too large'));
      else resolve(stdout);
    });
    child.stdin?.on('error', () => {}).end(input);
  });
}

type File = { path: string; oid: string; size: number };
function field(args: unknown, key: string): unknown {
  if (!args || typeof args !== 'object') throw new Error('Expected repository arguments');
  return Object.getOwnPropertyDescriptor(args, key)?.value;
}
function integer(args: unknown, key: string, min: number, max: number, fallback: number) {
  const n = field(args, key);
  if (n === undefined) return fallback;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) throw new Error('Invalid repository range');
  return n;
}
function result(lines: string[], footer = '') {
  let text = '';
  for (const line of lines) {
    if (Buffer.byteLength(text) + Buffer.byteLength(line) + 1 > MAX_RESULT - 80) {
      text += '[truncated]\n';
      break;
    }
    text += line + '\n';
  }
  return { content: [{ type: 'text' as const, text: (text + footer).trimEnd() }], details: {} };
}

export async function repositoryTools(cwd: string, paths: string[], revision?: string): Promise<ToolDefinition[]> {
  return (await repositoryScope(cwd,paths,revision)).tools;
}

export async function repositoryScope(cwd:string, paths:string[], revision?:string) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 16) throw new Error('Expected 1–16 repository paths');
  const grants = Array.from({ length: paths.length }, (_, i) => {
    const path = field(paths, String(i));
    if (!safePath(path)) throw new Error('Unsafe repository path');
    return path;
  });
  const commit = revision === undefined ? (await git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}'])).toString().trim() : revision;
  if (typeof commit !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) ||
      (await git(cwd, ['cat-file', '-t', commit])).toString().trim() !== 'commit') throw new Error('Expected a full local commit ID');
  const tree = await git(cwd, ['ls-tree', '-rzl', '--full-tree', commit, '--', ...grants]);
  const files: File[] = [];
  const includes = (path: string, grant: string) => path === grant || path.startsWith(grant + '/');
  for (const entry of tree.toString().split('\0')) {
    const match = /^100(?:644|755) blob ([a-f0-9]{40}|[a-f0-9]{64}) +(\d+)\t(.+)$/.exec(entry);
    if (!match) continue;
    const [, oid, size, path] = match;
    if (Number(size) > MAX_FILE || !safePath(path) || !source.test(path) || !grants.some(g => includes(path, g))) continue;
    files.push({ path, oid, size: Number(size) });
    if (files.length > 4096) throw new Error('Narrow the repository scope');
  }
  if (grants.some(g => !files.some(f => includes(f.path, g)))) throw new Error('No eligible committed source for a requested path');

  // Model input is never passed to Git. Batch only object IDs from the immutable grant.
  let remaining = 32 * MAX_BATCH;
  let active = 0;
  async function contents(batch: File[], signal?: AbortSignal) {
    signal?.throwIfAborted();
    const size = batch.reduce((sum, f) => sum + f.size + 128, 0);
    if (Math.max(size, 4096) > remaining || active >= 8) throw new Error('Repository read budget reached');
    remaining -= Math.max(size, 4096);
    active++;
    try {
      const raw = await git(cwd, ['cat-file', '--batch'], batch.map(f => f.oid + '\n').join(''), signal);
      let pos = 0;
      return batch.map(file => {
        const end = raw.indexOf(10, pos);
        if (end < 0 || raw.toString('ascii', pos, end) !== `${file.oid} blob ${file.size}`) throw new Error('Unavailable blob');
        const bytes = raw.subarray(end + 1, end + 1 + file.size);
        pos = end + 2 + file.size;
        if (raw[pos - 1] !== 10 || !isUtf8(bytes)) return undefined;
        const text = bytes.toString().replaceAll('\r\n', '\n');
        if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}]/u.test(text) || secretText.test(text) || text.startsWith('version https://git-lfs.github.com/spec/')) return undefined;
        return text;
      });
    } finally { active--; }
  }

  const scope = `Committed source at ${commit} only.`;
  const offset = Type.Optional(Type.Integer({ minimum: 0, maximum: files.length - 1 }));
  const tools: ToolDefinition[] = [{
    name: 'repo_list', label: 'List committed source',
    description: `${scope} List candidate paths from a zero-based file offset. Content checks apply on read.`,
    parameters: Type.Object({ offset }, { additionalProperties: false }),
    async execute(_id, args, signal) {
      signal?.throwIfAborted();
      const start = integer(args, 'offset', 0, files.length - 1, 0);
      const lines: string[] = [];
      let bytes = 0;
      for (const f of files.slice(start, start + 80)) {
        if ((bytes += f.path.length + 1) > MAX_RESULT - 80) break;
        lines.push(f.path);
      }
      const next = start + lines.length;
      return result(lines, next < files.length ? `Next offset: ${next}` : '');
    },
  }, {
    name: 'repo_read', label: 'Read committed source',
    description: `${scope} Exact path, one-based start line, limit 1–200 (default 80). Up to 8 KiB.`,
    parameters: Type.Object({ path: Type.String({ minLength: 1, maxLength: 512 }),
      start: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_FILE + 1 })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })) }, { additionalProperties: false }),
    async execute(_id, args, signal) {
      const path = field(args, 'path');
      const file = files.find(f => f.path === path);
      if (!file) throw new Error('Repository file not available');
      const start = integer(args, 'start', 1, MAX_FILE + 1, 1);
      const limit = integer(args, 'limit', 1, 200, 80);
      const [text] = await contents([file], signal);
      if (text === undefined) throw new Error('Repository file not available');
      const lines = text.split('\n').slice(start - 1, start - 1 + limit);
      return result(lines.length ? lines.map((line, i) => `${start + i}: ${line}`) : ['End of file']);
    },
  }, {
    name: 'repo_search', label: 'Search committed source',
    description: `${scope} Literal case-sensitive search, up to 32 files per page from zero-based file offset. Up to 40 excerpts or 8 KiB.`,
    parameters: Type.Object({ query: Type.String({ minLength: 1, maxLength: 256 }), offset }, { additionalProperties: false }),
    async execute(_id, args, signal) {
      const query = field(args, 'query');
      if (typeof query !== 'string' || !query || query.length > 256 || /[\p{Cc}\p{Cs}]/u.test(query)) throw new Error('Expected a short literal');
      const start = integer(args, 'offset', 0, files.length - 1, 0);
      let next = start, size = 0;
      while (next < files.length && next < start + 32 && (size += files[next].size) <= MAX_BATCH) next++;
      const texts = await contents(files.slice(start, next), signal);
      const hits: string[] = [];
      outer: for (const [i, text] of texts.entries()) {
        if (!text) continue;
        for (const [j, line] of text.split('\n').entries()) {
          const at = line.indexOf(query);
          if (at < 0) continue;
          if (hits.length === 40) { hits.push('[truncated]'); break outer; }
          hits.push(`${files[start + i].path}:${j + 1}:${line.slice(Math.max(0, at - 80), at + query.length + 80)}`);
        }
      }
      return result(hits.length ? hits : ['No matches'], next < files.length ? `Next offset: ${next}` : '');
    },
  }];
  return {tools,commit,paths:files.map(f=>f.path)};
}
