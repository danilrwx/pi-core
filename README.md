# pi-core

[![pi-core — Keep the signal. Example: 100 passing tests condensed to the first result, an omission count, the last result and the summary.](docs/pi-core.svg)](docs/reference.md#output-filtering)

**Keep working while the tests run. Pick up tomorrow without explaining the project again.**

`pi-core` brings task orchestration, background jobs, code navigation, project memory and reversible edits to the [Pi coding agent](https://github.com/earendil-works/pi). One install, right in your terminal.

[Install](#install) · [Try it](#try-it) · [Commands](docs/reference.md#commands) · [Privacy](#what-leaves-your-machine) · [Managed plans](flow/README.md)

## Install

```sh
pi install git:github.com/danilrwx/pi-core.git
```

Run `/reload` in Pi. Open `/usage` and press `8` to see the tools and skills available in your session.

Requires Pi **1.10.0+** and Node.js **22.19+**. Background jobs need Unix. Install language servers and `golangci-lint` only if you use them. No other extension package is required.

> **Using a configured Jev provider?** Eligible checks can make billable requests automatically, including previews. Run `/classifier status` to see which features can use it. [Review the defaults](docs/reference.md#jev-routing).

## Try it

Suppose a parser test fails only on the second run. Start with a prompt like this:

> Run the parser suite twice as a background job. While it runs, use `index` to map the parser and find where it stores state. Don't edit anything yet.

Open `/jobs` to see what's running. Pi reports completion without you asking for updates. If you have a side question, ask it without adding a detour to the main conversation:

```text
/btw Which state could survive between two tests in the same process?
```

Once you've found the cause, save a rule for the next time you touch this code:

```text
/memory rule When changing the parser => Test two parses in the same process
```

Ready for a fresh session? Give it a specific goal:

```text
/handoff Add a regression test for the shared parser state. Keep the public API unchanged.
```

## What changes in a long session

| When you need to… | Use | What you get |
|---|---|---|
| Understand a large file | `index` · `lsp` | Declarations and line ranges first, then definitions, references and diagnostics. |
| Keep working during a build | `background_job` · `monitor` · `/jobs` | Completion messages, private logs and a way to stop the job. |
| Find the useful part of a log | `/output-filter` · `/output-original` | Condensed runs of routine output with a link back to the original. |
| Catch an edit made elsewhere | `/read-watch` | A stale-read check before Pi edits a file it read earlier. |
| Back out a change | `/checkpoint list` · `/rewind` | Restore tracked file edits, with the option to rewind the conversation too. |
| Recover an earlier decision | `session_query` · `/memory search` | Ask about a previous session or search your Markdown notes. |
| See where the budget went | `/usage` | Five time ranges, classifier activity (`6`), cache history (`7`), context (`8`) and agent costs (`9`). |

[All 14 bundled extensions](docs/reference.md#what-is-inside) · [Bundled skills](skills/)

## Fewer log lines, with a way back

The banner shows a synthetic `node --test` run through the [output formatter](extensions/output/compact.ts). With filtering active and the category approved, **100 passing test lines become three**: the first result, an omission count and the last result. The summary stays visible. Failed commands bypass this filter.

Need the full log? Use the `/output-original <id>` command shown with the result. Pi keeps the last 12 originals in memory for up to 30 minutes. Try `/output-filter shadow` to preview suggestions without changing the output.

## What leaves your machine

- **Jev is a classifier, not your chat model.** For shell filtering, it sees counts and fixed questions, not commands or log text. If classification fails, Pi keeps the original result.
- **Memory, sessions and skills use Jev automatically.** Its provider can differ from your chat provider. It can receive queries and note summaries, short session excerpts or skill metadata. Use `/classifier feature memory off` to disable memory checks. [Data and controls](docs/reference.md#jev-routing)
- **Side questions are model requests.** `/btw` sends your question with the latest main-session request. It runs no tools and doesn't append the exchange to the main history.

## Orchestrator: from a question to a verified change

**Which model should do the work, and what would prove it succeeded?** The built-in [orchestrator](flow/README.md) runs a prepared plan in a separate session. It can pick a model by difficulty without switching your chat model. Ordinary chat and `task` stay outside the workflow.

Split work by **what you can verify independently**, not by file. Keep a fix and its regression test in one plan. Give an unresolved question its own research plan. For larger stages, a planner splits the work into up to eight tasks. **Up to three agents run at once.** A dependent task sees the findings and staged edits it needs before it starts. There is no background queue.

Each agent can read and search the approved snapshot. Only workers on an approved change can stage replacements, and each path has one owner. No child has a shell. [When parallel work starts and how to disable it](flow/README.md#параллельная-работа)

**Follow the work above the editor.** The todo panel shows active agents, dependencies, elapsed time and costs as sessions finish. Press `Ctrl+Shift+T` to collapse it or use `/todos` for details. Your own checklist stays separate.

**Did delegation cost less?** Open `/usage` → `9` for each agent’s model, calls, tokens, cache and time. Pi compares the same tokens at the agent’s and parent’s rates. It shows a premium when delegation costs more, and no dollar comparison for subscriptions. This is a rate comparison, not a second run of the task.

Try a read-only investigation on Linux with `flock`. From an installed local checkout of pi-core, run:

```bash
export FLOW_HOME="$(mktemp -d)"
cp flow/data/research.json "$FLOW_HOME/"
pi
```

The temporary directory keeps this example separate from your plans. By default, Pi reads plans from `~/.pi/agent/flow/`. In Pi, choose `/flow-preset current` to use your current model, or keep the default `gpt` subscription ladder. Then ask:

> Call `orchestrate` with `{"plan":"research"}`. What does `wt` do at the repository root? Cite both files and flag anything they don't establish.

The [sample plan](flow/data/research.json) contains just two files. You can compare the answer against the function and its test notes without granting write access.

For a change, prepare a separate plan. Open blocking questions prevent writes. Jev can suggest a difficulty for ambiguous tasks, but it cannot approve edits. **A worker finishing is not acceptance:** each required check needs current evidence for that attempt. [Walk through the write and review steps (Russian)](flow/README.md#запуск)

## Know the limits

Checkpoints cover Pi's `edit` and `write` operations, not changes made by shell commands, MCP tools or other editors. Background jobs end when Pi exits. Extensions run with your user privileges. Keep using Git for durable history.

---

[Local development](docs/reference.md#local-checkout) · [Testing](docs/reference.md#testing) · [Configuration](docs/reference.md#environment) · [Third-party code and licenses](THIRD_PARTY.md)
