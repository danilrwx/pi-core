import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { jiti } from "./host.mjs";

const logs = await jiti.import("../extensions/background-jobs/private-log.ts");
const core = await jiti.import("../extensions/background-jobs/core.ts");
const background = await jiti.import("../extensions/background-jobs/index.ts");

async function until(fn) {
  for (let i = 0; i < 100; i++) { if (await fn()) return; await delay(30); }
  assert.fail("Timed out waiting for event");
}

function fakePi() {
  const tools = new Map(), commands = new Map(), handlers = new Map(), messages = [];
  const pi = {
    registerTool(tool) { tools.set(tool.name, tool); },
    registerCommand(name, value) { commands.set(name, value); },
    on(name, fn) { const list = handlers.get(name) ?? []; list.push(fn); handlers.set(name, list); },
    sendMessage(message, options) { messages.push({ ...message, options }); },
  };
  return { pi, tools, commands, messages,
    async emit(name, event, ctx) { for (const fn of handlers.get(name) ?? []) await fn(event, ctx); },
  };
}

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-core-integration-"));
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(cwd, "agent");
  const f = fakePi();
  background.default(f.pi);
  const ctx = { cwd, mode: "print", hasUI: false, isProjectTrusted: () => false,
    sessionManager: { getSessionId: () => "fixture" }, ui: { notify() {}, setStatus() {} } };
  await f.emit("session_start", {}, ctx);
  t.after(async () => {
    await f.emit("session_shutdown", { reason: "quit" }, ctx);
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
  });
  const call = (name, args) => f.tools.get(name).execute("test-call", args, undefined, undefined, ctx);
  return { ...f, cwd, ctx, call };
}

test("only background_job and /jobs register; unsafe shell input is rejected before spawning", async t => {
  const f = await fixture(t);
  assert.deepEqual([...f.tools.keys()], ["background_job"]);
  assert.deepEqual([...f.commands.keys()], ["jobs"]);
  await assert.rejects(f.call("background_job", { action: "start", name: "denied",
    command: 'touch denied && echo "$HOME"' }), /Dangerous background command/);
  await assert.rejects(stat(join(f.cwd, "denied")), /ENOENT/);
});

test("background jobs keep private logs and work after reload", async t => {
  const f = await fixture(t);
  const result = await f.call("background_job", { action: "start", name: "permitted", command: "printf 'hello\\n'" });
  const job = result.details;
  await until(() => f.messages.some((message) => message.details.kind === "exit"));
  assert.equal((await stat(job.log)).mode & 0o777, 0o600);
  assert.equal((await stat(dirname(job.log))).mode & 0o777, 0o700);
  assert.match(f.messages.at(-1).content, /Untrusted external output/);
  assert.equal(f.messages.length, 1);
  assert.equal(f.messages[0].details.toolCallId, "test-call");
  assert.deepEqual(f.messages[0].options, { triggerTurn: true, deliverAs: "steer" });
  const running = await f.call("background_job", { action: "start", name: "reloaded", command: "sleep 0.3; echo last-line; exit 7" });
  await f.emit("session_shutdown", { reason: "reload" }, f.ctx);
  const next = fakePi();
  background.default(next.pi);
  await next.emit("session_start", {}, f.ctx);
  await until(() => next.messages.length > 0);
  assert.equal(f.messages.length, 1);
  assert.equal(next.messages.length, 1);
  assert.equal(next.messages[0].details.kind, "exit");
  assert.equal(next.messages[0].details.end.code, 7);
  assert.match(next.messages[0].content, /\| last-line/);
  const tool = next.tools.get("background_job");
  const status = await tool.execute("status-call", { action: "status", name: "reloaded" }, undefined, undefined, f.ctx);
  assert.equal(status.details.pid, running.details.pid);
  assert.equal(status.details.end.code, 7);
  await tool.execute("start-call", { action: "start", name: "stop-me", command: "sleep 30" }, undefined, undefined, f.ctx);
  const stopped = await tool.execute("stop-call", { action: "stop", name: "stop-me" }, undefined, undefined, f.ctx);
  assert.equal(stopped.details.gone, true);
  assert.equal(next.messages.length, 1);
});

test("private log cap is shared across writes, and excess output keeps draining", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-core-log-"));
  const path = join(cwd, "bounded.log");
  logs.appendPrivateLog(path, "x".repeat(80), 128);
  logs.appendPrivateLog(path, "y".repeat(1000), 128);
  logs.appendPrivateLog(path, "z".repeat(1000), 128);
  assert.equal((await stat(path)).size, 128);
  assert.match(await readFile(path, "utf8"), /log size limit/);
  // Jobs are unref'd; keep the test process alive until its exit callback is dispatched.
  const keep = setTimeout(() => {}, 10_000);
  t.after(() => clearTimeout(keep));
  let finish;
  const ended = new Promise((resolve) => { finish = resolve; });
  const job = await core.startJob({ cwd, registryRoot: join(cwd, "reg"), name: "loud",
    command: `node -e 'process.stdout.write("x".repeat(10*1024*1024)); process.stderr.write("y".repeat(1024*1024))'`, onEnd: finish });
  t.after(() => core.killGroup(job.pgid, "SIGKILL"));
  const end = await ended;
  assert.equal(end.code, 0);
  assert.equal((await stat(job.log)).size, logs.MAX_LOG_BYTES);
});
