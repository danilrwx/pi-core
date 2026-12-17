# pi-core

[![pi-core — Keep the signal. Example: 100 passing tests condensed to the first result, an omission count, the last result and the summary.](docs/pi-core.svg)](docs/reference.md#output-filtering)

**Keep working while the tests run. Pick up tomorrow without explaining the project again.**

`pi-core` brings task orchestration, background jobs, code navigation, project memory and reversible edits to the [Pi coding agent](https://github.com/earendil-works/pi). One install, right in your terminal.

[Install](#install) · [Try it](#try-it) · [Commands](docs/reference.md#commands) · [Privacy](#what-leaves-your-machine) · [Managed plans](flow/README.md)

## Install

```sh
pi install git:github.com/danilrwx/pi-core.git
```

Run `/reload` in Pi. Open `/context` to see the tools and skills available in your session.

Requires Pi **1.10.0+** and Node.js **22.19+**. Background jobs need Unix. Install language servers and `golangci-lint` only if you use them. No other extension package is required.

> **Using a configured Jev provider?** Eligible checks can make billable requests automatically, including previews. Run `/jev status` to see which features can use it. [Review the defaults](docs/reference.md#jev-routing).

## Choose how Pi works

Press **Tab** in an empty, idle editor to cycle modes. The footer shows the active mode. With text in the editor, Tab still completes commands and paths. You can also use `/agents mode`.

| Mode | Who does the work? |
|---|---|
| `agent` | The chat model works alone, with direct edits and shell access if enabled. No delegation. |
| `orchestrator` (interactive default) | The chat model answers simple questions and delegates implementation. It cannot edit files or run shell commands directly. |
| `planner` | The chat model reads, asks questions and drafts a plan without starting agents, running tests or editing project files. |

## Try it

Suppose a parser test fails only on the second run. Switch to `agent` for this background job example:

> Run the parser suite twice as a background job. While it runs, use `index` to map the parser and find where it stores state. Don't edit anything yet.

Open `/jobs` to see what's running. Pi reports completion without you asking for updates. If you have a side question, ask it without adding a detour to the main conversation:

```text
/btw Which state could survive between two tests in the same process?
```

Once you've found the cause, save a rule for the next time you touch this code:

```text
/memory rule When changing the parser => Test two parses in the same process
```

## What changes in a long session

| When you need to… | Use | What you get |
|---|---|---|
| Understand a large file | `index` · `lsp` | Declarations and line ranges first, then definitions, references and diagnostics. |
| Keep working during a build | `background_job` · `monitor` · `/jobs` | Completion messages, private logs and a way to stop the job. |
| Find the useful part of a log | `/output` · `/output show` | Condensed runs of routine output with a link back to the original. |
| Catch an edit made elsewhere | `/guards` | A stale-read check before Pi edits a file it read earlier. |
| Back out a change | `/checkpoints list` · `/rewind` | Restore tracked file edits, with the option to rewind the conversation too. |
| Recover an earlier decision | `/resume` · `/memory search` | Reopen a previous session or search your Markdown notes. |
| See where the budget went | `/usage` | Five time ranges, Jev activity, cache history, context and agent costs. Try `/usage today` or `/usage agents`. |

[All 13 bundled extensions](docs/reference.md#what-is-inside) · [Bundled skills](skills/)

## Fewer log lines, with a way back

The banner shows a synthetic `node --test` run through the [output formatter](extensions/output/compact.ts). With filtering active and the category approved, **100 passing test lines become three**: the first result, an omission count and the last result. The summary stays visible. Failed commands bypass this filter.

Need the full log? Use the `/output show <id>` command shown with the result. Pi keeps the last 12 originals in memory for up to 30 minutes. Try `/output shadow` to preview suggestions without changing the output.

## What leaves your machine

- **Jev is a classifier, not your chat model.** For shell filtering, it sees counts and fixed questions, not commands or log text. If classification fails, Pi keeps the original result.
- **Memory and skills use Jev automatically.** Its provider can differ from your chat provider. It can receive queries and note summaries or skill metadata. Use `/jev feature memory off` to disable memory checks. [Data and controls](docs/reference.md#jev-routing)
- **Side questions are model requests.** `/btw` sends your question with the latest main-session request. It runs no tools and doesn't append the exchange to the main history.

## Orchestrator: from a question to a verified change

**Ask for a review in plain language.** For example: “Review MR 969 for correctness and missing tests.” The chat model can use `delegate` to collect a local commit diff or, after confirmation, a GitLab MR in the current project. Agents share a change map instead of inserting the patch into the parent prompt. Agents can search the full saved diff and read selected files at a local commit without shell access. A blocked check does not cancel independent checks. No plan file or extra planner call is needed. The model decides when to delegate; a checklist alone does not start agents.

Review agents are read-only. Delegation can use additional model calls. Choose a session preset with `/agents` (default: `gpt` with a ChatGPT subscription). Snapshot agents see the shared context, selected snapshots, scoped sources and dependency reports. They cannot rerun commands. Simple questions and explicit `task` calls stay on their usual path.

**Delegate a change.** Ask Pi to fix a bug and have a tester run the regression suite. In a trusted project the orchestrator starts native agents without a batch prompt. Native workers and testers can edit files directly, use Bash and CodeMode, and run background jobs. Reviewers and explorers can read live files. Missing decisions go back to your chat.

**Continue with the same agent.** Ask the orchestrator to send feedback to the original worker. The worker keeps its Pi history and model. Use a fresh reviewer for independent checks. `/agents sessions` lists current agents. `/tasks` shows assignments and `/usage agents` shows recorded usage. Local workers can run concurrently in different registered Git worktrees.

**Trust matters.** Native execution runs as your user, not in a sandbox. Publication and infrastructure scopes are instructions, not OS permissions. Edits can survive failure or cancellation. For untrusted code, request a snapshot review instead. [Access and limits](docs/reference.md#agent-modes)

**Check the evidence.** The orchestrator checks quoted new-side lines against the diff, groups duplicate reports, and flags disputes and unreviewed files. The parent still checks the reasoning. Compare real session exports with the [offline review benchmark](benchmarks/review/README.md).

**Use one model for this session.** Run `/agents model`, choose a provider and model, and confirm. This applies to `delegate` and new plans without changing the chat model or saving a preset. Explicit plan settings take priority.

**Save a model preset.** Run `/agents new` and pick 1–5 models from lightest to strongest. For multiple models, preview the difficulty thresholds. Mix providers if you want to send routine work to one provider and reserve a subscription for harder tasks. Only the selected agents receive their task data. Use `/agents` to switch, edit or delete a preset. `/agents settings` sets the concurrency limit (1–5 agents for chat, up to 3 for managed plans). Saved ladders persist; selection is per session.

**For changes that need a formal acceptance contract**, use `orchestrate` with a [prepared plan](flow/README.md). Both paths pick models by difficulty without switching your chat model.

Split work by **what you can verify independently**, not by file. Keep a fix and its regression test in one plan. Give an unresolved question its own research plan. For larger stages, a planner splits the work into up to eight tasks. **Up to three agents run at once.** A dependent task sees the findings and staged edits it needs before it starts. There is no background queue.

In a prepared plan, each agent can read and search the approved snapshot. Only workers on an approved change can stage replacements, and each path has one owner. Prepared plans do not give children a shell. [When parallel work starts and how to disable it](flow/README.md#параллельная-работа)

**Follow the work above the editor.** The todo panel shows active agents, dependencies, elapsed time and costs as sessions finish. Press `Alt+T` to collapse it or use `/todos` for details. Select an agent with ↑/↓ and press Enter to inspect recent tools, read files, tokens and results. Press `x` and confirm with `y` to stop that chat agent. Your own checklist stays separate.

**Did delegation cost less?** Open `/usage agents` for each agent’s model, calls, tokens, cache and time. Pi compares the same tokens at the agent’s and parent’s rates. It shows a premium when delegation costs more, and no dollar comparison for subscriptions. This is a rate comparison, not a second run of the task.

Try a read-only investigation on Linux with `flock`. From an installed local checkout of pi-core, run:

```bash
export FLOW_HOME="$(mktemp -d)"
cp flow/data/research.json "$FLOW_HOME/"
pi
```

The temporary directory keeps this example separate from your plans. By default, Pi reads plans from `~/.pi/agent/flow/`. In Pi, choose `/agents current` to use your current model, or keep the default `gpt` subscription ladder. Then ask:

> Call `orchestrate` with `{"plan":"research"}`. What does `wt` do at the repository root? Cite both files and flag anything they don't establish.

The [sample plan](flow/data/research.json) contains just two files. You can compare the answer against the function and its test notes without granting write access.

For a change, prepare a separate plan. Open blocking questions prevent writes. Jev can suggest a difficulty for ambiguous tasks, but it cannot approve edits. **A worker finishing is not acceptance:** each required check needs current evidence for that attempt. [Walk through the write and review steps (Russian)](flow/README.md#запуск)

## Know the limits

Checkpoints cover Pi's `edit` and `write` operations, not changes made by shell commands, MCP tools or other editors. Background jobs end when Pi exits. Extensions run with your user privileges. Keep using Git for durable history.

---

[Local development](docs/reference.md#local-checkout) · [Testing](docs/reference.md#testing) · [Configuration](docs/reference.md#environment) · [Third-party code and licenses](THIRD_PARTY.md)
