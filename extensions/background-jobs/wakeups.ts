import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { classify } from "../lib/classifier.ts";
import { featureConfig, policyKey, preview as isPreview } from "../lib/classifier-config.ts";
import { applied, measured, observed } from "../lib/classifier-stats.ts";
import { routineChoice } from "../lib/routine-rules.ts";

// A command that already selects events is a watch, not a stream of routine updates.
// This check is local only: never send commands, descriptions, paths or stdout to Jev.
export function explicitWatch(command: string, description: string): boolean {
  return /\||\b(?:[efrz]?grep|rg|awk|sed|jq|watch|inotifywait|fswatch|filter|match|until)\b/i.test(command) ||
    /\b(?:each|every|all|notify|alert|whenever|match|pattern|explicit)\b/i.test(description);
}

const questions = {
  wakeup: {
    type: "choice" as const,
    instructions: "How should this routine monitor batch be reported? Only counts are available. When uncertain choose attention.",
    criteria: {
      ignore: "Redundant keepalive, leave in the log only.",
      progress: "Routine progress, update the status without starting a turn.",
      collect: "Accumulate the count for the next event or end message.",
      attention: "Deliver the original batch immediately.",
    },
  },
};

// Positive allowlist, not a list of known errors. Mixed, truncated, terminal and
// unfamiliar output (including prompts in any language) always wakes the model.
function counts(lines: string[], dropped: number) {
  if (dropped || !lines.length) return;
  let heartbeats = 0, progress = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^(?:heartbeat|keep[ -]?alive|still running)$/i.test(line)) heartbeats++;
    else if (/^(?:progress[: ]+)?\d{1,2}(?:\.\d+)?%$/i.test(line)) progress++;
    else return;
  }
  return { heartbeats, progress };
}

/** One outstanding decision per monitor. A newer batch or the end always wins
 * over a slow classifier: first deliver the undecided batch, then proceed. */
export function monitorWakeups(
  send: (lines: string[], dropped: number) => void,
  progress: () => void,
  preview: (choice: string) => void,
) {
  let pending: (() => void) | undefined;
  let collected = 0;

  function push(ctx: ExtensionContext | undefined, lines: string[], dropped: number) {
    pending?.();
    const state = ctx && counts(lines, dropped);
    if (!ctx || !state) return send(lines, dropped);
    const config = featureConfig("background");
    if (config.mode === "off") return send(lines, dropped);
    const shadow = isPreview("background", config.mode);
    if (shadow) send(lines, dropped);

    const apply = (choice: string) => {
      if (choice === "progress") progress();
      else if (choice === "collect") collected += lines.length;
      else if (choice !== "ignore") return send(lines, dropped);
      applied("background", { avoidedWakeups: 1 });
    };
    if (config.order[0] === "local") {
      const start = performance.now();
      const choice = routineChoice(state);
      measured("background", "rules/local", performance.now() - start, true, 0);
      if (!shadow) return apply(choice);
      observed("background", policyKey("background"));
      return preview(choice);
    }

    const controller = new AbortController();
    const finish = (choice = "attention") => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      pending = undefined;
      controller.abort();
      if (!shadow) apply(choice);
    };
    pending = () => finish();
    // Do not rely on a provider observing cancellation or settling its promise.
    const timer = setTimeout(pending, config.timeoutMs);
    void classify(ctx, { state, questions }, controller.signal, "background").then(({ result }) => {
      if (controller.signal.aborted) return;
      const answer = result.answers?.wakeup;
      const current = featureConfig("background");
      if (current.mode !== config.mode || answer?.type !== "choice" || typeof answer.choice !== "string" ||
          !Object.hasOwn(questions.wakeup.criteria, answer.choice) || !Number.isFinite(answer.confidence) ||
          answer.confidence < Math.max(config.threshold, current.threshold) || answer.confidence > 1) return finish();
      if (shadow) preview(answer.choice);
      finish(answer.choice);
    }).catch(() => finish());
  }

  return {
    push,
    flush: () => pending?.(),
    takeSummary() {
      if (!collected) return "";
      const note = `${collected} earlier routine monitor line${collected === 1 ? "" : "s"} collected in the log.\n`;
      collected = 0;
      return note;
    },
  };
}
