import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { completeArgs } from "../lib/complete.ts";
import cacheGuard from "./cache.ts";
import contextExtension from "./context.ts";
import cacheWarming from "./warming.ts";
import type { Tab } from "./view.ts";
import type { HistoryPeriod } from "./data.ts";

const views = { session: "Current session", history: "Usage by period", cache: "Cache history", context: "Context breakdown" };
const periods = { today: "Since midnight", week: "Since Monday", month: "Since the 1st", all: "All time" };

export default function usage(pi: ExtensionAPI): void {
  const cache = cacheGuard(pi);
  contextExtension(pi);
  const warming = cacheWarming(pi);
  const open = async (ctx: ExtensionCommandContext, tab: Tab, period?: HistoryPeriod) => {
    const { showUsage } = await import('./view.ts');
    return showUsage(pi, ctx, tab, () => cache.report(ctx), period);
  };
  pi.registerCommand("cache", {
    description: "Cache history and warming",
    getArgumentCompletions: prefix => completeArgs(prefix, ["clear", "warming"], { warming: ["status", "on", "off"] }, {
      clear: "Clear session history", warming: "Manage warming", status: "Show policy", on: "Enable warming", off: "Disable warming",
    }),
    handler: async (args, ctx) => {
      const [action, ...rest] = args.trim().split(/\s+/);
      if (!action) return open(ctx, "cache");
      if (action === "warming") return warming(rest.join(" ") || "status", ctx);
      if (action !== "clear" || rest.length) return ctx.ui.notify("Usage: /cache [clear|warming]", "warning");
      cache.clear(ctx);
      ctx.ui.notify("Cache history cleared.", "info");
    },
  });
  pi.registerCommand("context", {
    description: "Show context breakdown",
    handler: async (_args, ctx) => open(ctx, "context"),
  });
  pi.registerCommand("usage", {
    description: "Token usage and costs",
    getArgumentCompletions: prefix => completeArgs(prefix, Object.keys(views), { history: Object.keys(periods) }, { ...views, ...periods }),
    handler: async (args, ctx) => {
      const view = args.trim() || "session";
      if (Object.hasOwn(views, view)) return open(ctx, view as Tab);
      // Preserve direct period shortcuts without listing them as extra tabs.
      const period = view.replace(/^history\s+/, "");
      if (Object.hasOwn(periods, period)) return open(ctx, "history", period === "today" ? "day" : period as HistoryPeriod);
      ctx.ui.notify("Usage: /usage [session|history [today|week|month|all]|cache|context]", "warning");
    },
  });
}
