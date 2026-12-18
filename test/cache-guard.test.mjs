import assert from "node:assert/strict";
import test from "node:test";
import { jiti } from "./host.mjs";

const { formatCacheReport, pct, formatTokens } = await jiti.import("../extensions/usage/cache.ts");

test("cache report formats hit history and cold turns", () => {
  const turns = [
    { index: 1, input: 500, output: 20, cacheRead: 3500, cacheWrite: 0, prompt: 4000, hit: 0.875, cost: 0.002, cold: false, aborted: false, at: 1 },
    { index: 2, input: 3000, output: 30, cacheRead: 100, cacheWrite: 0, prompt: 3100, hit: 0.032, cost: 0.01, cold: true, aborted: false, at: 2 },
  ];
  const text = formatCacheReport(turns);
  assert.match(text, /2 turns/);
  assert.match(text, /COLD/);
  assert.equal(pct(0.678), "68%");
  assert.equal(formatTokens(1_500_000), "1.5M");
});

const { default: usageExtension } = await jiti.import("../extensions/usage/index.ts");
const { inspectPrefix } = await jiti.import("../extensions/usage/prefix.ts");

function fixture() {
  const handlers = {}, commands = {}, notices = [];
  usageExtension({
    on(name, fn) { (handlers[name] ??= []).push(fn); },
    registerCommand(name, command) { commands[name] = command.handler; },
  });
  let id = "first";
  const ctx = { hasUI: false, sessionManager: { getSessionId: () => id },
    ui: { notify(text, level) { notices.push({ text, level }); } } };
  function emit(name, event = {}) {
    for (const fn of handlers[name]) assert.equal(fn(event, ctx), undefined);
  }
  function end(usage, patch = {}) {
    emit("turn_end", { message: { role: "assistant", provider: "PRIVATE-provider", model: "PRIVATE-model", usage, ...patch } });
  }
  return { emit, end, notices, select(value) { id = value; },
    request(payload) { emit("before_provider_request", { payload }); },
    async report(name = "cache") {
      await commands[name](name === "usage" ? "cache" : "", ctx);
      return notices.at(-1).text;
    },
    clear: () => commands.cache("clear", ctx),
  };
}
const warm = { input: 400, cacheRead: 4500, cacheWrite: 100, output: 20 };
const cold = { input: 5000, cacheRead: 0, cacheWrite: 0, output: 30 };

test("both cache views distinguish measured drops from possible changes and do not expose payloads", async () => {
  const h = fixture();
  const payload = Object.freeze({ system: "PRIVATE-system", messages: Object.freeze([{ role: "user", content: "PRIVATE-message" }]),
    tools: [{ name: "PRIVATE-tool", parameters: { type: "string" } }], prompt_cache_key: "PRIVATE-key", temperature: 0 });
  const copy = structuredClone(payload);
  h.request(payload);
  h.end(warm);
  h.request({ ...payload, system: "PRIVATE-updated", tools: [{ ...payload.tools[0], parameters: { type: "number" } }], temperature: 1 });
  h.end(cold, { model: "PRIVATE-other" });
  assert.deepEqual(payload, copy);
  assert.equal(h.notices.length, 1);
  assert.match(h.notices[0].text, /dropped to 0% .*90%.*Cause unknown/);
  const text = await h.report();
  assert.equal(await h.report("usage"), text);
  assert.match(text, /45% cached \(measured\).*1 cold/);
  assert.ok(text.includes("Input tokens (2/2 turns): new 5400 · cache read 4500 · cache write 100"));
  assert.match(text, /Changed: prefix, tools, settings, model/);
  assert.match(text, /possible causes only.*expiry is unknown/);
  assert.doesNotMatch(JSON.stringify([h.notices, inspectPrefix(payload)]), /PRIVATE/);
});

test("append-only requests, retries and metadata are not prefix breaks; rewrites and truncations are", async () => {
  const h = fixture();
  const a = { instructions: "base", input: [{ role: "user", content: "one" }], metadata: { trace: 1 } };
  const b = { ...a, input: [...a.input, { role: "assistant", content: "two" }], metadata: { trace: 2 } };
  h.request(a); h.end(warm);
  h.request({ ...a, instructions: "transient" }); h.request(b); h.end(cold);
  assert.match(h.notices[0].text, /No observed prefix or settings changes/);
  assert.doesNotMatch(await h.report(), /Changed:/);
  h.request({ ...b, input: [a.input[0], { role: "assistant", content: "changed" }] }); h.end(warm);
  h.request(a); h.end(warm);
  assert.equal((await h.report()).match(/Changed: prefix/g)?.length, 2);
  assert.deepEqual(inspectPrefix({ contents: [], model: "b" }, inspectPrefix({ contents: [], model: "a" }).current).changes, ["model"]);
});

test("absent or invalid cache counters are unknown, not zero or cold; bad shapes do not break dispatch", async () => {
  const h = fixture();
  const cyclic = { messages: [] };
  cyclic.messages.push(cyclic);
  h.request(cyclic); h.end(undefined);
  for (const usage of [{ input: 9000 }, { input: 500, cacheRead: 4500 }, { ...cold, cacheRead: NaN }, { ...cold, cacheWrite: -1 }, { ...cold, input: 0 }]) {
    h.request({ unexpected: "PRIVATE" }); h.end(usage);
  }
  const text = await h.report();
  assert.match(text, /cache hit unknown/);
  assert.match(text, /Prefix comparison unavailable/);
  assert.doesNotMatch(text, /%|NaN|COLD|PRIVATE/);
  h.end(warm); h.end(undefined);
  assert.match(await h.report(), /90% cached/);
  assert.ok((await h.report()).includes("Input tokens (2/8 turns): new 400 · cache read 4500 · cache write 100"));
  h.end(cold); h.end(warm); h.end(cold, { stopReason: "aborted" });
  assert.equal(h.notices.filter(n => n.level === "warning").length, 0);
});

test("session boundaries, clear and turn start discard stale comparisons; compaction is not proof of expiry", async () => {
  const h = fixture();
  h.request({ messages: [1] }); h.end(warm);
  h.select("other"); h.request({ messages: [2] }); h.end(cold);
  assert.doesNotMatch(await h.report(), /Changed:|COLD/);
  h.select("first");
  h.emit("session_before_compact"); h.emit("session_compact", { compactionEntry: { tokensBefore: 5000 } });
  assert.match(h.notices.at(-1).text, /5\.0k tokens before/);
  h.request({ messages: [3] }); h.end(warm);
  assert.match(await h.report(), /Changed: prefix, compaction/);
  assert.doesNotMatch(JSON.stringify(h.notices), /will reset|starts over/);
  h.request({ messages: [4] }); h.emit("turn_start"); h.end(warm);
  assert.match(await h.report(), /Prefix comparison unavailable/);
  await h.clear();
  assert.match(await h.report(), /No turns/);
  h.request({ messages: [5] }); h.end(cold);
  assert.doesNotMatch(await h.report(), /Changed:|COLD/);
  h.emit("session_shutdown");
  assert.match(await h.report(), /No turns/);
});

test('post-compaction comparisons isolate embedded instructions and tools, ignoring failed attempts', async () => {
  const h = fixture();
  const tools = {role:'developer', type:'additional_tools', tools:[{name:'PRIVATE'}]};
  const system = {role:'system', content:'PRIVATE-system'};
  const req = (msg, header=system, declarations=tools) => h.request({input:[header,declarations,{role:'user',content:msg}]});
  req('old'); h.end(warm);
  h.emit('session_compact');
  req('retry', {role:'system',content:'other'}); h.end(cold,{stopReason:'error'});
  req('summary'); h.end(cold);
  for (let i=0;i<12;i++) { req('summary'); h.end(warm); }
  const report = await h.report();
  assert.match(report,/After compaction · turn 3 · system same · tools same · settings same · model same · history rewritten · hit 0%/);
  assert.doesNotMatch(report,/PRIVATE/);
  h.emit('session_compact');
  req('summary 2',{role:'system',content:'changed'}, {...tools,tools:[]}); h.end(undefined);
  assert.match(await h.report(),/system changed · tools changed .*hit unknown/);
});
