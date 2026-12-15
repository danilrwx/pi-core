import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, createReadStream, lstatSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';

const run = promisify(execFile);
const release = 'b13343';
const archives = {
  arm64: { bytes: 19826512, sha256: 'e3f95cb86e809bf5f31637e5989b47ba3daabbebefba82a44261e4b0c1e893b0' },
  x64: { bytes: 24355968, sha256: '8c50336d723ff7304b92812f064059633a2b0cf70fbad63bba7e0928f296bb15' },
};
const modelName = 'Julia-1-Q8_0.gguf';
const julia = {
  url: `https://huggingface.co/ggml-org/Julia-1-GGUF/resolve/28ada03933a77bd332c197dc86fc2cb24e43b8f9/${modelName}`,
  bytes: 168166400, sha256: 'ff6cbbe856f1810a8b171528ea908d3b43b5742e73f0698689467559078f347d',
};

export function localPaths() {
  const root = join(homedir(), '.local', 'opt', 'pi', 'julia-1');
  return { root, binary: join(root, 'bin', 'llama-server'), model: join(root, 'models', modelName) };
}

function usable(binary: string, model: string): boolean {
  try {
    const weights = lstatSync(model);
    if (!weights.isFile() || weights.size !== julia.bytes || !lstatSync(binary).isFile()) return false;
    accessSync(binary, constants.X_OK);
    accessSync(model, constants.R_OK);
    return true;
  } catch { return false; }
}

export function localInstalled(): boolean {
  const { binary, model } = localPaths();
  return usable(binary, model);
}

// No curlrc, proxy credentials, TAR_OPTIONS, or agent secrets in subprocesses.
const env = { PATH: '/usr/bin:/bin' };
async function download(url: string, file: string, pin: { bytes: number; sha256: string }) {
  try {
    await run('/usr/bin/curl', ['-q', '--fail', '--silent', '--location', '--proto', '=https',
      '--max-redirs', '5', '--max-time', '300', '--max-filesize', String(pin.bytes), '--output', file, url], { env });
  } catch {
    throw new Error(`Download from ${new URL(url).hostname} failed. Check curl and network access.`);
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== pin.sha256) throw new Error(`SHA-256 mismatch for ${new URL(url).pathname.split('/').pop()}.`);
}

export async function ensureLocal(ctx: ExtensionContext): Promise<boolean> {
  if (localInstalled()) return true;
  const { root } = localPaths();
  const arch = process.arch;
  try {
    if (process.platform !== 'linux' || (arch !== 'arm64' && arch !== 'x64')) {
      throw new Error('Automatic installation requires Linux arm64 or x64.');
    }
    if (lstatSync(root, { throwIfNoEntry: false })) {
      throw new Error(`Incomplete installation at ${root}. Move it aside or repair it before retrying.`);
    }
    if (!await ctx.ui.confirm('Install the local classifier?',
      `Download llama.cpp ${release} from GitHub and Julia-1 Q8_0 from Hugging Face (~193 MB) to ${root}?`)) return false;

    const parent = dirname(root);
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const stage = await mkdtemp(join(parent, '.julia-1-'));
    try {
      const archive = join(stage, 'llama.tar.gz');
      const install = join(stage, 'install');
      const weights = join(install, 'models', modelName);
      await mkdir(dirname(weights), { recursive: true, mode: 0o700 });
      await download(`https://github.com/ggml-org/llama.cpp/releases/download/${release}/llama-${release}-bin-ubuntu-${arch}.tar.gz`,
        archive, archives[arch]);
      await download(julia.url, weights, julia);
      await chmod(weights, 0o600);
      // Keep the release's shared libraries and relative symlinks alongside the executable.
      await run('/usr/bin/tar', ['--no-same-owner', '--no-same-permissions', '-xzf', archive, '-C', stage], { env });
      await rename(join(stage, `llama-${release}`), join(install, 'bin'));
      if (!usable(join(install, 'bin', 'llama-server'), weights)) throw new Error('Invalid classifier files.');
      // Publish as one directory; rename cannot replace a nonempty installation.
      if (lstatSync(root, { throwIfNoEntry: false })) {
        if (localInstalled()) return true;
        throw new Error(`Another directory or file appeared at ${root}. Nothing was replaced.`);
      }
      await rename(install, root);
      return true;
    } finally { await rm(stage, { recursive: true, force: true }); }
  } catch (error) {
    ctx.ui.notify(`Local classifier installation failed: ${error instanceof Error ? error.message : 'unknown error'}`, 'error');
    return false;
  }
}
