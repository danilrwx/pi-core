import assert from "node:assert/strict";
import test from "node:test";
import { jiti } from "./host.mjs";

const { frameLines } = await jiti.import("../extensions/lib/frame.ts");
const { visibleWidth } = await jiti.import("@earendil-works/pi-tui");
const theme = { fg: (_token, text) => text, bold: (text) => text };

test("the frame is rectangular, titled and separates the footer", () => {
  const lines = frameLines({
    theme, title: "review 2/5 · HEAD", width: 60,
    body: ["first line", "второй line with кириллицей", ""],
    footer: ["hints go here"],
  });
  assert.ok(lines[0].startsWith("╭─ review 2/5 · HEAD ─"));
  assert.ok(lines.at(-1).startsWith("╰") && lines.at(-1).endsWith("╯"));
  for (const line of lines) assert.equal(visibleWidth(line), 60, `line is not 60 wide: ${line}`);
  assert.equal(lines.filter((line) => line.startsWith("├")).length, 1, "footer is separated once");
  assert.match(lines.join("\n"), /второй line with кириллицей/);
});

test("a long body is truncated to the frame, a long title too", () => {
  const lines = frameLines({ theme, title: "x".repeat(200), width: 40, body: ["y".repeat(200)] });
  for (const line of lines) assert.equal(visibleWidth(line), 40);
  assert.match(lines[0], /…/, "the title is cut with an ellipsis");
  assert.match(lines[1], /…/, "the body line is cut with an ellipsis");
});
