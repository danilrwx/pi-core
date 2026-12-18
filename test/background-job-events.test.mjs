/** Copyright 2026 GhabiX. Apache-2.0. Modified for pi-core paths and quoted exits. */
import { jiti } from "./host.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const background = await jiti.import("../extensions/background-jobs/index.ts");

const job = {
  name: "build",
  command: "npm run build",
  pid: 10,
  pgid: 10,
  log: "/tmp/build.log",
  cwd: "/tmp",
  ownerPid: 1,
  startedAt: "2026-10-09T08:00:00.000Z",
};
const end = (fields) => ({ at: "2026-10-09T08:01:05.000Z", code: 0, signal: null, ...fields });

test("clip keeps the newest lines within both caps and cuts a single long line", () => {
  assert.deepEqual(background.clip(["1", "2", "3"], 2, 100), { text: "2\n3", omitted: 1 });
  assert.deepEqual(background.clip(["aaaa", "bbbb"], 10, 6), { text: "bbbb", omitted: 1 });
  for (const line of ["x".repeat(50), "é".repeat(50), "日本語".repeat(20)]) {
    const long = background.clip([line], 10, 8);
    assert.equal(long.omitted, 0);
    assert.equal(Buffer.byteLength(long.text) <= 8, true);
    assert.equal(long.text.endsWith("…"), true);
    assert.equal(line.startsWith(long.text.slice(0, -1)), true);
  }
});

test("plain removes terminal control sequences", () => {
  assert.equal(background.plain("\x1b[31mred\x1b[0m \x1b]0;title\x07ok\tz"), "red ok\tz");
});

test("an exit message carries the code, log path, and tail", () => {
  const text = background.exitMessage(job, end({ code: 3 }), "one\ntwo\n", false);
  assert.match(text, /code 3/);
  assert.match(text, /1m 5s/);
  assert.match(text, /\/tmp\/build\.log/);
  assert.match(text, /\| one\n\| two$/);
  assert.match(background.exitMessage(job, end({ code: null, signal: "SIGKILL" }), "", false), /SIGKILL/);
  assert.notEqual(background.exitMessage(job, end(), "", true), background.exitMessage(job, end(), "", false));
});
