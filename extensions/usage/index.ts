import cacheGuard from "./cache.ts";
import contextExtension from "./context.ts";
import cacheWarming from "./warming.ts";
import { classifierStats } from "../lib/classifier-stats.ts";
import type { ExtensionAPI, ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { frameLines } from "../lib/frame.ts";
import {
  USAGE_PERIODS, cacheRate, collectUsage, formatCost, formatMoney, formatTokens,
  type ModelPrice, type Summary, type UsageData, type UsagePeriod,
} from "./data.ts";

interface ThemeLike { fg(token: string, text: string): string; bold(text: string): string; bg?(token: string, text: string): string }

function padRight(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
}
function padLeft(text: string, width: number): string {
  return " ".repeat(Math.max(0, width - visibleWidth(text))) + text;
}
function bar(theme: ThemeLike, ratio: number, width = 12): string {
  const filled = Math.max(0, Math.min(width, Math.round((Number.isFinite(ratio) ? ratio : 0) * width)));
  return theme.fg("success", "█".repeat(filled)) + theme.fg("dim", "░".repeat(width - filled));
}

export function summaryFor(data: UsageData, period: UsagePeriod): Summary {
  switch (period) {
    case "session": return data.current;
    case "day": return data.today;
    case "week": return data.week;
    case "month": return data.month;
    default: return data.all;
  }
}

const tabs = [...USAGE_PERIODS, { key: "classifiers", label: "classifiers" }] as const;
type Tab = typeof tabs[number]["key"];

export function renderTabs(active: Tab, width: number, theme: ThemeLike): string {
  const parts = tabs.map((period) => {
    const text = ` ${period.label} `;
    if (period.key === active) return theme.bg ? theme.bg("selectedBg", theme.fg("text", text)) : theme.bold(text);
    return theme.fg("muted", text);
  });
  return truncateToWidth(parts.join(width < 64 ? "" : " "), width, "…");
}

interface Column {
  title: string;
  width: number;
  right: boolean;
  value(summary: Summary, model: Summary["models"][number]): string;
}

const COLUMNS: Column[] = [
  { title: "cost", width: 9, right: true, value: (_summary, model) => formatCost(model) },
  { title: "tokens", width: 7, right: true, value: (_summary, model) => formatTokens(model.input + model.output + model.cacheRead + model.cacheWrite) },
  { title: "in", width: 7, right: true, value: (_summary, model) => formatTokens(model.input) },
  { title: "out", width: 6, right: true, value: (_summary, model) => formatTokens(model.output) },
  { title: "cached", width: 7, right: true, value: (_summary, model) => formatTokens(model.cacheRead) },
  { title: "hit", width: 4, right: true, value: (_summary, model) => `${Math.round(cacheRate(model) * 100)}%` },
  { title: "msgs", width: 6, right: true, value: (_summary, model) => String(model.messages) },
];

/** The per-model table, dropping the least important columns on a narrow panel. */
export function renderModelTable(summary: Summary, width: number, theme: ThemeLike): string[] {
  // Two columns of prefix, two of gap before each numeric column.
  const nameWidth = (columns: Column[]) => width - 2 - columns.reduce((sum, column) => sum + column.width + 2, 0);

  let columns = [...COLUMNS];
  let name = nameWidth(columns);
  while (columns.length > 2 && name < 18) {
    columns = columns.slice(0, -1);
    name = nameWidth(columns);
  }
  name = Math.max(10, name);

  const header = `  ${padRight(theme.fg("dim", "model"), name)}${columns.map((column) => padLeft(theme.fg("dim", column.title), column.width + 2)).join("")}`;
  const lines = [header];
  if (!summary.models.length) {
    lines.push(theme.fg("dim", "  no recorded model usage in this period"));
    return lines;
  }
  summary.models.slice(0, 8).forEach((model, index) => {
    const label = `${model.provider}/${model.model}`;
    const shade = index % 2 === 1 ? "muted" : "text";
    lines.push(`  ${padRight(theme.fg(shade, truncateToWidth(label, name, "…")), name)}${columns.map((column) => padLeft(theme.fg(shade, column.value(summary, model)), column.width + 2)).join("")}`);
  });
  if (summary.models.length > 8) lines.push(theme.fg("dim", `  … ${summary.models.length - 8} more models`));
  return lines;
}

export function renderPrices(prices: ModelPrice[], width: number): string[] {
  if (!prices.length) return [];
  const rate = (n?: number) => n !== undefined && Number.isFinite(n) && n > 0 ? "$" + n : "unknown";
  const lines = ["Current rates · USD per 1M tokens"];
  for (const { provider, model, rates } of prices) {
    lines.push(`  ${provider}/${model}`,
      `    in ${rate(rates?.input)} · out ${rate(rates?.output)} · cache read ${rate(rates?.cacheRead)} · write ${rate(rates?.cacheWrite)}`);
  }
  return lines.flatMap(line => wrapTextWithAnsi(line, width));
}

export function renderClassifiers(rows: ReturnType<typeof classifierStats>, width: number): string[] {
  const lines = ["Classifiers · this process only"];
  if (!rows.length) lines.push("No classifier calls recorded.");
  for (const row of rows) {
    lines.push(`${row.feature} · ${row.model}`,
      `  ${row.calls} calls · ${row.errors} errors · ${row.applied} applied · avg ${row.avgMs} ms`,
      `  ${row.savedChars} chars saved · ${row.avoidedWakeups} wakeups avoided · cost ${formatMoney(row.cost)}`);
  }
  return lines.flatMap(line => wrapTextWithAnsi(line, width));
}

export function renderUsage(data: UsageData, width: number, theme: ThemeLike, active: Tab = "session"): string[] {
  const w = Math.max(40, width);
  if (active === "classifiers") return [renderTabs(active, w, theme), theme.fg("dim", "─".repeat(w)), ...renderClassifiers(classifierStats(), w)];
  const summary = summaryFor(data, active);
  const prompt = summary.input + summary.cacheRead + summary.cacheWrite;
  const lines: string[] = [];

  lines.push(renderTabs(active, w, theme));
  lines.push(theme.fg("dim", "─".repeat(w)));
  lines.push(`${theme.fg("accent", theme.bold(formatCost(summary)))}${theme.fg("dim", `   ${summary.messages} messages · ${formatTokens(prompt + summary.output)} tokens`)}`);
  lines.push([
    theme.fg("muted", "in "), theme.fg("text", formatTokens(summary.input)),
    theme.fg("muted", " · out "), theme.fg("text", formatTokens(summary.output)),
    theme.fg("muted", " · cached "), theme.fg("text", formatTokens(summary.cacheRead)),
    theme.fg("muted", " · write "), theme.fg("text", formatTokens(summary.cacheWrite)),
    theme.fg("muted", " · hit "), theme.fg("accent", `${Math.round(cacheRate(summary) * 100)}%`),
  ].join(""));

  if (active === "session") {
    if (data.context && data.context.contextWindow > 0) {
      const ratio = data.context.tokens / data.context.contextWindow;
      lines.push(`${theme.fg("muted", "context")} ${bar(theme, ratio)} ${padLeft(`${Math.round(ratio * 100)}%`, 4)} ${theme.fg("dim", `${formatTokens(data.context.tokens)} / ${formatTokens(data.context.contextWindow)}`)}`);
    } else {
      lines.push(`${theme.fg("muted", "cache")}   ${bar(theme, cacheRate(summary))} ${padLeft(`${Math.round(cacheRate(summary) * 100)}%`, 4)}`);
    }
  } else {
    const since = {
      day: "since midnight", week: "since Monday", month: "since the 1st", all: "everything on this machine",
    }[active as Exclude<UsagePeriod, "session">];
    lines.push(theme.fg("dim", since));
  }

  if (summary.unknownCosts) lines.push(theme.fg("dim", `Unknown cost for ${summary.unknownCosts} messages`));
  lines.push("");
  lines.push(...renderModelTable(summary, w, theme));
  if (active === "session" && data.prices?.length) lines.push("", ...renderPrices(data.prices, w));
  return lines.map((line) => truncateToWidth(line, w, ""));
}

const plainTheme: ThemeLike = { fg: (_token, text) => text, bold: (text) => text };

/** Text mode (`ctx.hasUI === false`): every period, compact. */
function usageText(data: UsageData): string {
  const sections = USAGE_PERIODS.map((period) => {
    const summary = summaryFor(data, period.key);
    const prompt = summary.input + summary.cacheRead + summary.cacheWrite;
    return `${period.label}: ${formatCost(summary)} · ${summary.messages} messages · ${formatTokens(prompt + summary.output)} tokens · hit ${Math.round(cacheRate(summary) * 100)}%`;
  });
  const table = renderUsage(data, 80, plainTheme, "all").join("\n");
  return ["Usage", ...sections, "", table, "", ...renderPrices(data.prices ?? [], 100), "", ...renderClassifiers(classifierStats(), 100)].join("\n");
}

async function showUsage(pi: ExtensionAPI, ctx: ExtensionCommandContext): Promise<void> {
  const data = await collectUsage(ctx);
  if (!ctx.hasUI) {
    pi.sendMessage({ customType: "usage", content: usageText(data), display: true }, { triggerTurn: false });
    return;
  }
  const open = async (start: UsagePeriod) => ctx.ui.custom<void>((tui, theme, _keys, done) => {
    let index = Math.max(0, tabs.findIndex((period) => period.key === start));
    let width = -1;
    let offset = 0;
    let lines: string[] = [];
    const rows = () => tui.terminal?.rows ?? 40;
    return {
      render(currentWidth: number) {
        if (currentWidth === width) return lines;
        width = currentWidth;
        const period = tabs[index].key;
        const body = renderUsage(data, Math.max(20, currentWidth - 4), theme as unknown as ThemeLike, period);
        const maxBody = Math.max(6, Math.floor(rows() * 0.8) - 5);
        offset = Math.min(offset, Math.max(0, body.length - maxBody));
        lines = frameLines({
          theme: theme as unknown as Theme,
          title: `usage · ${period}`,
          width: currentWidth,
          body: body.slice(offset, offset + maxBody),
          footer: [theme.fg("dim", "←/→ or tab · 1-6 jump · ↑/↓ scroll · Esc close")],
        });
        return lines;
      },
      handleInput(input: string) {
        const step = matchesKey(input, "right") || matchesKey(input, "tab") || input === "l" ? 1
          : matchesKey(input, "left") || matchesKey(input, "shift+tab") || input === "h" ? -1 : 0;
        if (matchesKey(input, "up") || matchesKey(input, "down")) {
          offset = Math.max(0, offset + (matchesKey(input, "up") ? -1 : 1));
          width = -1; tui.requestRender(); return;
        }
        if (step) {
          offset = 0;
          index = (index + step + tabs.length) % tabs.length;
          width = -1;
          tui.requestRender();
          return;
        }
        const digit = /^[1-6]$/.test(input) ? Number(input) - 1 : undefined;
        if (digit !== undefined) { index = digit; offset = 0; width = -1; tui.requestRender(); return; }
        if (matchesKey(input, "escape") || input === "q" || matchesKey(input, "return")) done();
      },
      invalidate() { width = -1; },
    };
  }, { overlay: true, overlayOptions: { width: "80%", maxHeight: "80%", minWidth: 56, anchor: "center" } });

  await open("session");
}

export default function usage(pi: ExtensionAPI): void {
  cacheGuard(pi);
  contextExtension(pi);
  cacheWarming(pi);
  pi.registerCommand("usage", {
    description: "Usage by period, current model rates, cache hits and process classifier stats",
    handler: async (_args, ctx) => showUsage(pi, ctx),
  });
}
