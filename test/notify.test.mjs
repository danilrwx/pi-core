import assert from "node:assert/strict";
import test from "node:test";
import { jiti } from "./host.mjs";

const { notificationPayload } = await jiti.import("../extensions/notify/index.ts");

test("notify builds Kitty OSC 99 and generic OSC 777 payloads without control injection", () => {
  const kitty = notificationPayload("pi", "Ready\nfor input", { KITTY_WINDOW_ID: "1" });
  assert.ok(kitty.startsWith("\x1b]99;"));
  assert.ok(kitty.includes("Ready for input"));
  assert.ok(!kitty.includes("Ready\n"));
  const other = notificationPayload("pi;bad", "Done\x07", {});
  assert.equal(other, "\x1b]777;notify;pi bad;Done\x07");
});

test("only enabled terminal notifications fire when the agent settles", async () => {
  const { default: notify } = await jiti.import("../extensions/notify/index.ts");
  let command;
  const handlers = new Map();
  notify({ on(name, fn) { handlers.set(name, fn); }, registerCommand(name, spec) { command = spec; } });
  const previousTTY = process.stdout.isTTY;
  let written = "";
  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
  const originalWrite = process.stdout.write;
  process.stdout.write = (chunk) => { written += String(chunk); return true; };
  try {
    const ctx = { ui: { notify() {} } };
    await command.handler("off", ctx);
    handlers.get("agent_settled")();
    assert.equal(written, "");
    await command.handler("on", ctx);
    handlers.get("agent_settled")();
    assert.equal(written, notificationPayload("pi", "Ready for input"));
  } finally {
    process.stdout.write = originalWrite;
    Object.defineProperty(process.stdout, "isTTY", { value: previousTTY, configurable: true });
  }
});
