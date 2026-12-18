import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { getAgentDir } from '@earendil-works/pi-coding-agent';

// Only the user-installed binary. Never resolve a program or config from the project.
export const siftPath = () => join(getAgentDir(), 'bin', 'sift');

function run(args:string[], input:string, signal?:AbortSignal) {
  return new Promise<Buffer | undefined>(resolve => {
    const child = execFile(siftPath(), args, {
      cwd:getAgentDir(), env:{}, encoding:'buffer', timeout:1500, killSignal:'SIGKILL',
      maxBuffer:512 * 1024, signal,
    }, (error, stdout) => resolve(error ? undefined : stdout));
    // The program may exit without reading stdin (missing or incompatible binary).
    child.stdin?.on('error', () => resolve(undefined));
    child.stdin?.end(input);
  });
}

export async function siftPreview(command:unknown, text:string, signal?:AbortSignal) {
  if (typeof command !== 'string' || !/^(?:cat (?:-- )?[\w./-]+\.(?:json|ya?ml|diff|patch)|git diff(?: --(?:cached|staged))?)$/.test(command) ||
      text.length < 4096 || text.length > 128 * 1024 || /[\x00-\x08\x0b-\x1f]/.test(text) || signal?.aborted) return;
  try {
    const request = JSON.stringify({version:1,text,complete:true,is_error:false,tokenizer:'o200k_base'});
    const response = await run(['compact','--protocol=json-v1'],request+'\n',signal);
    if (!response || signal?.aborted) return;
    const {version,encoding,text:output,input_tokens:before,output_tokens:after} = JSON.parse(response.toString());
    if (version !== 1 || typeof encoding !== 'string' || !/^(?:text|json)(?:-[a-z]+)?-v1$/.test(encoding) ||
        typeof output !== 'string' || !output || /[\x00-\x08\x0b-\x1f]/.test(output) ||
        !Number.isSafeInteger(before) || !Number.isSafeInteger(after) || after < 1 ||
        before - after < 256 || after > before * 0.8 || Buffer.byteLength(output)+128 >= Buffer.byteLength(text)) return;
    const restored = await run(['restore','--encoding',encoding],output,signal);
    if (!signal?.aborted && restored?.equals(Buffer.from(text))) return {output, before, after};
  } catch { /* Optional local helper: keep the original on any failure. */ }
}
