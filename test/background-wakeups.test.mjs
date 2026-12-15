import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate as tick, setTimeout as delay } from "node:timers/promises";
import { jiti } from "./host.mjs";

const { monitorWakeups, explicitWatch } = await jiti.import("../extensions/background-jobs/wakeups.ts");
const { classifierStats } = await jiti.import("../extensions/lib/classifier-stats.ts");
const { default: background } = await jiti.import("../extensions/background-jobs/index.ts");
const avoided = () => classifierStats().find(row => row.feature === "background")?.avoidedWakeups ?? 0;
const answer = (choice, confidence = 0.99) => ({ stopReason: "stop", answers: {
  wakeup: { type: "choice", choice, confidence, probabilities: { [choice]: confidence } },
} });

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "private-monitor-"));
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = cwd;
  t.after(() => {
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    rmSync(cwd, { force: true, recursive: true });
  });
  const configure = mode => writeFileSync(join(cwd, "classifier.json"), JSON.stringify({ order: ["demo"],
    features: { background: { mode, timeoutMs: 250, threshold: 0.9 } } }));
  const requests = [], sent = [], progress = [];
  const registry = {
    getModelsOfType: () => [{ provider: "demo", id: "typesafe/jev-test" }],
    getProviderAuthStatus: () => ({ configured: true }),
    async classify(_model, request, { signal }) {
      requests.push({ request, signal });
      return registry.respond();
    },
    respond: () => answer("ignore"),
  };
  const ctx = { cwd, modelRegistry: registry, sessionManager: { getSessionId: () => "private-session" },
    isProjectTrusted: () => false, ui: { notify() {} } };
  const previews = [];
  const filter = monitorWakeups((lines, dropped) => sent.push({ lines, dropped }), () => progress.push(true), choice => previews.push(choice));
  return { ctx, configure, registry, requests, sent, progress, previews, filter, push: (lines, dropped = 0) => filter.push(ctx, lines, dropped) };
}

test("explicit off; shadow delivers synchronously and sends counts only", async t => {
  const f = fixture(t), before = avoided();
  f.configure("off");
  const lines = ["progress: 37%", "heartbeat", "keep-alive"];
  f.push(lines);
  assert.equal(f.requests.length, 0);
  f.configure("shadow");
  f.push(lines);
  assert.deepEqual(f.sent, [0, 0].map(dropped => ({ lines, dropped })));
  await tick();
  const { request } = f.requests[0];
  assert.deepEqual(request.state, { progress: 1, heartbeats: 2 });
  assert.deepEqual(Object.keys(request.questions.wakeup.criteria), ["ignore", "progress", "collect", "attention"]);
  assert.doesNotMatch(JSON.stringify(request), /37%|keep-alive|private-/);
  assert.deepEqual(f.previews, ["ignore"]);
  assert.equal(avoided(), before);
});

test("only confident non-attention choices avoid wakeups; counts drain once", async t => {
  const f = fixture(t), before = avoided();
  f.configure("on");
  for (const choice of ["ignore", "progress", "collect", "attention"]) {
    f.registry.respond = () => answer(choice);
    f.push(["11%", "still running"]);
    await tick();
  }
  assert.equal(f.sent.length, 1);
  assert.equal(f.progress.length, 1);
  assert.match(f.filter.takeSummary(), /2 earlier routine monitor lines/);
  assert.equal(f.filter.takeSummary(), "");
  assert.equal(avoided() - before, 3);
});

test("no classification for mixed, unknown, truncated, terminal, failure or input batches", t => {
  const f = fixture(t);
  f.configure("on");
  for (const line of ["error", "failed", "Password:", "Confirm?", "unexpected", "progress: 100%", "100%", "heartbeat…", "37% ERROR", "waiting for input", "ready"]) {
    f.push(["heartbeat", line]);
    assert.deepEqual(f.sent.at(-1).lines, ["heartbeat", line]);
  }
  f.push(["heartbeat"], 4);
  assert.equal(f.sent.at(-1).dropped, 4);
  assert.equal(f.requests.length, 0);
  assert.equal(explicitWatch("tail -f file | grep --line-buffered heartbeat", "feed"), true);
  assert.equal(explicitWatch("tail -f file", "each heartbeat"), true);
});

test("errors, malformed or uncertain choices and disabling mid-request fail open", async t => {
  const f = fixture(t);
  const replies = [() => { throw Error("offline"); }, () => answer("other"), () => answer("ignore", 0.88),
    () => answer("progress", NaN), () => answer("collect", 2), () => ({ stopReason: "stop", answers: {} })];
  f.configure("on");
  for (const reply of replies) {
    f.registry.respond = reply;
    f.push(["heartbeat"]);
    await tick();
  }
  f.registry.respond = () => answer("ignore");
  f.push(["heartbeat"]);
  f.configure("off");
  await tick();
  assert.equal(f.sent.length, replies.length + 1);
});

test("a stalled classifier cannot reorder or duplicate urgent messages, end or timeout", async t => {
  const f = fixture(t), late = [];
  f.configure("on");
  f.registry.respond = () => new Promise(resolve => late.push(resolve));
  f.push(["1%"]);
  f.push(["ERROR"]);
  assert.deepEqual(f.sent.map(m => m.lines[0]), ["1%", "ERROR"]);
  f.push(["2%"]);
  await delay(310);
  assert.equal(f.sent.at(-1).lines[0], "2%");
  f.push(["3%"]);
  f.filter.flush();
  assert.ok(f.requests.every(r => r.signal.aborted));
  late.forEach(resolve => resolve(answer("attention")));
  await tick();
  assert.deepEqual(f.sent.map(m => m.lines[0]), ["1%", "ERROR", "2%", "3%"]);
});

test("real monitor preserves logs, explicit watches and nonzero exits; other jobs never classify", { timeout: 8000 }, async t => {
  const f = fixture(t), handlers = {}, tools = {}, messages = [];
  f.configure("on");
  f.registry.respond = () => answer("collect");
  background({
    on(name, fn) { handlers[name] = fn; }, registerTool(tool) { tools[tool.name] = tool; }, registerCommand() {},
    events: { emit(_name, request) { request.result = Promise.resolve(); } },
    sendMessage(message, options) { messages.push({ ...message, options }); },
  });
  await handlers.session_start({}, f.ctx);
  try {
    const call = (name, args) => tools[name].execute("call", args, undefined, undefined, f.ctx);
    const command = "printf 'heartbeat\\n'; sleep 0.6; printf 'ERROR private-tail\\n'; exit 7";
    const { details } = await call("monitor", { command, description: "private-description", name: "private-job" });
    await call("monitor", { command, description: "feed", name: "explicit", notify_all: true });
    await call("monitor", { command: "printf 'heartbeat\\n' | grep heartbeat; sleep 0.6", description: "feed", name: "filtered" });
    await call("background_job", { action: "start", command: "printf 'heartbeat\\n'; exit 8", name: "plain" });
    for (let i = 0; i < 100 && messages.filter(m => m.details.end).length < 4; i++) await delay(40);
    assert.equal(f.requests.length, 1);
    assert.doesNotMatch(JSON.stringify(f.requests[0].request), /private-|printf|sleep/);
    const byName = name => messages.filter(m => m.details.name === name);
    const routine = byName("private-job");
    assert.deepEqual(routine.map(m => m.details.kind), ["event", "end"]);
    assert.match(routine[0].content, /1 earlier routine monitor line/);
    assert.match(routine[0].content, /ERROR private-tail/);
    assert.equal(routine[1].details.end.code, 7);
    assert.match(routine[1].content, /1 event message sent/);
    assert.equal(readFileSync(details.log, "utf8"), "heartbeat\nERROR private-tail\n");
    for (const name of ["explicit", "filtered"]) {
      assert.match(byName(name)[0].content, /\| heartbeat/);
      assert.equal(byName(name).at(-1).details.kind, "end");
    }
    assert.equal(byName("plain")[0].details.end.code, 8);
    assert.ok(messages.every(m => m.options.triggerTurn));
  } finally {
    await handlers.session_shutdown({ reason: "quit" }, f.ctx);
  }
});

test('auto starts in shadow, retries no failed request and applies only on subsequent events', async t => {
  const f = fixture(t);
  writeFileSync(join(f.ctx.cwd,'classifier.json'), JSON.stringify({order:['demo']}));
  f.registry.respond = () => { throw Error('offline'); };
  f.push(['heartbeat']); await tick();
  assert.equal(f.requests.length,1);
  assert.equal(f.sent.length,1);
  f.registry.respond = () => answer('ignore');
  f.push(['heartbeat']); await tick();
  assert.equal(f.sent.length,2);
  assert.deepEqual(f.previews,['ignore']);
  f.push(['heartbeat']); await tick();
  assert.equal(f.sent.length,2);
  f.configure('auto'); // new threshold and timeout require another warm-up
  f.push(['heartbeat']); await tick();
  assert.equal(f.sent.length,3);
  f.push(['build failed']);
  assert.equal(f.sent.length,4);
  assert.equal(f.requests.length,4);
});
