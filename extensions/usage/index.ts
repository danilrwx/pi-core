import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { completeArgs } from "../lib/complete.ts";
import cacheGuard from "./cache.ts";
import contextExtension from "./context.ts";
import cacheWarming from "./warming.ts";
import type { Tab } from "./view.ts";

const views = {
  cache: "Cache history", context: "Context breakdown", jev: "Jev calls",
  session: "Current session", today: "Since midnight", week: "Since Monday", month: "Since the 1st", all: "All time",
};

export default function usage(pi: ExtensionAPI): void {
  const cache = cacheGuard(pi);
  contextExtension(pi);
  const warming = cacheWarming(pi);
  const open = async (ctx: ExtensionCommandContext, tab: Tab) => {
    const { showUsage } = await import('./view.ts');
    return showUsage(pi, ctx, tab, () => cache.report(ctx));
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
    getArgumentCompletions: prefix => completeArgs(prefix, Object.keys(views), {}, views),
    handler: async (args, ctx) => {
      const view = args.trim();
      if (!view) return open(ctx, "session");
      if (!Object.hasOwn(views, view)) return ctx.ui.notify("Usage: /usage [" + Object.keys(views).join("|") + "]", "warning");
      const key = view as keyof typeof views;
      return open(ctx, key === "today" ? "day" : key);
    },
  });
}
