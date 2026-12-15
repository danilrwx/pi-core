import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ClassifierContext, ClassifierModel, ClassifierResult } from '@earendil-works/pi-ai';
import type { LocalOptions } from './classifier-config.ts';
import { localPaths } from './local-install.ts';

export function localModelPath(options: LocalOptions) {
  return join(dirname(localPaths().model), options.model.replace(/\.gguf$/i, '') + '.gguf');
}
export function readyOnDisk(options: LocalOptions) {
  try { return [localPaths().binary, localModelPath(options)].every(path => statSync(path).isFile()); }
  catch { return false; }
}
export function localModel(options: LocalOptions): ClassifierModel<'typesafe-system-one'> {
  return {type:'classifier', api:'typesafe-system-one', provider:'local', id:options.model, name:options.model,
    contextWindow:options.context, input:['text'], baseUrl:'http://localhost/v1',
    cost:{input:0, output:0, cacheRead:0, cacheWrite:0}};
}

// Only a private Unix socket. Never forward provider credentials or follow redirects.
function send(socketPath: string, signal: AbortSignal, body?: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = request({socketPath, signal, agent:false, path:body ? '/v1/systemone' : '/health',
      method:body ? 'POST' : 'GET', headers:{'content-type':'application/json', 'content-length':Buffer.byteLength(body ?? '')}}, res => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('error', reject);
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 1024 * 1024) res.destroy(new Error('Oversized classifier response'));
        else chunks.push(chunk);
      });
      res.on('end', () => resolve(new Response(Buffer.concat(chunks).toString('utf8'), {status:res.statusCode})));
    });
    req.on('error', reject);
    req.end(body);
  });
}

interface Server {
  child: ChildProcess;
  socket: string;
  signature: string;
  ready: Promise<void>;
  closed: Promise<void>;
  timer?: NodeJS.Timeout;
  users: number;
}
// Pi loads each extension separately. Share a single worker between memory and orchestrator.
const slot = Symbol.for('pi-core.local-classifier.v1');
const runtime = ((globalThis as Record<symbol, unknown>)[slot] ??= {}) as {server?: Server};
export const localPid = () => runtime.server?.child.pid;

export async function stopLocal(server = runtime.server) {
  if (!server) return;
  if (runtime.server === server) delete runtime.server;
  clearTimeout(server.timer);
  server.child.kill('SIGTERM');
  const force = setTimeout(() => server.child.kill('SIGKILL'), 1500);
  try { await server.closed; } finally { clearTimeout(force); }
}

function launch(options: LocalOptions, signature: string): Server {
  if (!readyOnDisk(options)) throw new Error('Missing local classifier');
  const {binary} = localPaths();
  const dir = mkdtempSync('/tmp/pi-judge-');
  const socket = join(dir, 'api.sock');
  const threads = String(options.threads), context = String(options.context);
  const child = spawn(binary, ['--offline','--no-webui','--host',socket,'-m',localModelPath(options),'-a',options.model,
    '-ngl','0','-t',threads,'-tb',threads,'-np','1','--threads-http','2','--load-mode','none',
    '-c',context,'-b',context,'-ub',context,'--cache-ram','0'],
    {cwd:dir, stdio:'ignore',env:{HOME:dir,PATH:'/usr/bin:/bin',LD_LIBRARY_PATH:dirname(binary)}});
  child.unref();
  const onExit = () => { child.kill('SIGKILL'); rmSync(dir,{recursive:true,force:true}); };
  process.once('exit', onExit);
  const closed = new Promise<void>(resolve => child.once('close', () => {
    process.off('exit', onExit);
    if (runtime.server?.child === child) delete runtime.server;
    rmSync(dir,{recursive:true,force:true});
    resolve();
  }));
  let failed = false;
  child.on('error', () => { failed = true; });
  const ready = (async () => {
    const timeout = AbortSignal.timeout(4000);
    while (!failed && child.exitCode === null && child.signalCode === null && !timeout.aborted) {
      if (await send(socket,timeout).then(r => r.ok, () => false)) return;
      await sleep(30);
    }
    throw new Error('Local classifier did not start');
  })();
  return runtime.server = {child, socket, signature, ready, closed, users:0};
}

export async function classifyLocal(options: LocalOptions, input: ClassifierContext, signal: AbortSignal): Promise<ClassifierResult> {
  signal.throwIfAborted();
  const signature = JSON.stringify(options);
  const old = runtime.server;
  if (old && old.signature !== signature) {
    if (old.users) throw new Error('Classifier settings changed during an active request');
    await stopLocal(old);
    return classifyLocal(options, input, signal);
  }
  const server = runtime.server ?? launch(options, signature);
  clearTimeout(server.timer);
  server.users++;
  try {
    try { await server.ready; } catch (error) { await stopLocal(server); throw error; }
    signal.throwIfAborted();
    // Use Pi's System One codec without invoking a registry auth flow.
    const {builtinProviders} = await import('@earendil-works/pi-ai/providers/all');
    const codec = builtinProviders().find(p => p.id === 'typesafe')?.classify;
    if (!codec) throw new Error('Pi System One adapter unavailable');
    return await codec(localModel(options), input, {signal, maxRetries:0, apiKey:'local', fetch: (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('Invalid local request');
      return send(server.socket, signal, init.body);
    }});
  } finally {
    if (--server.users === 0 && runtime.server === server) {
      server.timer = setTimeout(() => void stopLocal(server), options.idleTimeout * 1000);
      server.timer.unref();
    }
  }
}
