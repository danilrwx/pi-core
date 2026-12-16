import assert from "node:assert/strict";
import test from "node:test";
import { jiti } from "./host.mjs";

const { estimateTools } = await jiti.import("../extensions/usage/context.ts");
const { default: context } = await jiti.import("../extensions/usage/index.ts");

test("tool estimates count serialized active schemas without metadata or inactive tools", () => {
  const active = { name: "read", description: "Get file", parameters: { type: "string", enum: ["a", "b"] } };
  const tools = [{ ...active, sourceInfo: { path: "ignored" } }, { ...active, name: "other" }];
  const expected = Math.ceil(JSON.stringify(active).length / 4);
  assert.deepEqual(estimateTools(["read"], tools), { tokens: expected, schemas: 1 });
  const circular = {};
  circular.self = circular;
  const fallback = estimateTools(["read", "missing"], [{ ...active, parameters: circular }]);
  assert.equal(fallback.schemas, 0);
  assert.ok(fallback.tokens > 0);
});

test("context keeps host totals, including unknown after compaction, separate from estimates", async () => {
  let command, text;
  context({
    on() {}, registerCommand(name, spec) { if (name === "context") command = spec; },
    getCommands: () => [], getActiveTools: () => ["example", "missing"],
    getAllTools: () => [{ name: "example", parameters: { type: "object" } }],
    sendMessage(message, options) { text = message.content; assert.equal(options.triggerTurn, false); },
  });
  const ctx = {
    cwd: process.cwd(), hasUI: false, getSystemPrompt: () => "context",
    getContextUsage: () => ({ tokens: 100, contextWindow: 500 }),
    sessionManager: { getSessionId: () => "session", getBranch: () => [
      { type: "message", message: { role: "assistant", usage: { inputTokens: 10, outputTokens: 3 } } },
    ] },
  };
  await command.handler("", ctx);
  assert.match(text, /Window: ~100 \/ 500 .*20\.0% used/);
  assert.match(text, /2 active, 1 with schema, 1 name\/description only/);
  assert.match(text, /Session: 13 tokens · unknown/);
  await command.handler("", { ...ctx, getContextUsage: () => ({ tokens: null, contextWindow: 500 }) });
  assert.match(text, /Window: \(unknown\)/);
  assert.match(text, /Tools: ~/);
});
