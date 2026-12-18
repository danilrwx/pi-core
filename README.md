# pi-core

[![pi-core — Keep the signal. Example: 100 passing tests condensed to the first result, an omission count, the last result and the summary.](docs/pi-core.svg)](docs/reference.md#output-filtering)

**Keep working while the tests run. Pick up tomorrow without explaining the project again.**

`pi-core` brings context filtering, background jobs, project memory and reversible edits to the [Pi coding agent](https://github.com/earendil-works/pi). The default Unix setup starts with seven tools: `read`, `bash`, `edit`, `write`, `background_job`, `todo_write` and `question`.

[Install](#install) · [Try it](#try-it) · [Commands](docs/reference.md#commands) · [Privacy](#what-leaves-your-machine)

## Install

```sh
pi install git:github.com/danilrwx/pi-core.git
```

Run `/reload` in Pi. Open `/context` to see the tools and skills available in your session.

Requires Pi **1.10.0+** and Node.js **22.19+**. Background jobs need Unix. Install `golangci-lint` for automatic Go checks. No other extension package is required.

> **Local by default.** Memory and output filters need no classifier. Existing explicit Jev settings still apply. Check `/jev status` before use: even previews can make billable requests. [Data and controls](docs/reference.md#jev-routing).

## Try it

Suppose a parser test fails only on the second run. Ask Pi:

> Run the parser suite twice as a background job. While it runs, find where it stores state. Don't edit anything yet.

Open `/jobs` to see what's running. Pi reports completion without you asking for updates. If you have a side question, ask it without adding a detour to the main conversation:

```text
/btw Which state could survive between two tests in the same process?
```

Correct a project preference in ordinary chat. Pi saves clear corrections locally and uses the latest version in future sessions:

```text
No, use pnpm instead of npm.
```

## What changes in a long session

| When you need to… | Use | What you get |
|---|---|---|
| Understand a large file | `bash` · `read` | Large source reads start with a preview. Search with `rg -n` or continue by offset. |
| Keep working during a build | `background_job` · `/jobs` | Completion messages, private logs and a way to stop the job. |
| Find the useful part of a log | `/output` · `/output show` | Condensed runs of routine output with a link back to the original. |
| Catch an edit made elsewhere | `/guards` | A stale-read check before Pi edits a file it read earlier. |
| Back out a change | `/checkpoints list` · `/rewind` | Restore tracked file edits, with the option to rewind the conversation too. |
| Recover an earlier decision | `/resume` · `/memory search` | Reopen a previous session or search your Markdown notes. |
| See where the budget went | `/usage` | Local reductions by category, five time ranges, Jev activity, cache history and context. Try `/usage today` or `/usage cache`. |

[All 12 bundled extensions](docs/reference.md#what-is-inside) · [Bundled skills](skills/)

## Fewer log lines, with a way back

The banner shows a synthetic `node --test` run through the [output formatter](extensions/output/compact.ts). With filtering active and the category approved, **100 passing test lines become three**: the first result, an omission count and the last result. The summary stays visible. Failed commands bypass this filter.

Repeated identical lines and progress updates can collapse locally without Jev. Large `cat` dumps of source files show a preview with a recovery link. Nested `codemode` calls keep their original output.

Need the full log? Use the `/output show <id>` command shown with the result. After the first reduction, the model can use `output_read` if allowed to search or fetch a range without running the command again. Pi keeps the last 12 originals in memory for up to 30 minutes. Use `/output status` to compare text sizes and see how often the model retrieved original output. Token estimates are separate from provider usage. `/cache` shows changes to the request prefix. Use `/output local` to keep local filters without Jev, or `/output off` to disable filtering.

## What leaves your machine

- **Jev is a classifier, not your chat model.** For shell filtering, it sees counts and fixed questions, not commands or log text. If classification fails, Pi keeps the original result.
- **Ambiguous memory matches can use Jev.** Its provider can differ from your chat provider. It can receive queries and note summaries. Skill selection does not call Jev. Use `/jev feature memory off` to disable memory checks. [Data and controls](docs/reference.md#jev-routing)
- **Side questions are model requests.** `/btw` sends your question with the latest main-session request. It runs no tools and doesn't append the exchange to the main history.

## Track a task without leaving the conversation

The same model investigates, edits and checks the result.

Use `/todos` or `/tasks` to inspect the checklist and see why work paused. Press `Alt+T` to collapse the panel. Background jobs still run independently of the checklist.

## Know the limits

Checkpoints cover Pi's `edit` and `write` operations, not changes made by shell commands, MCP tools or other editors. Background jobs end when Pi exits. Extensions run with your user privileges. Keep using Git for durable history.

---

[Local development](docs/reference.md#local-checkout) · [Testing](docs/reference.md#testing) · [Configuration](docs/reference.md#environment) · [Third-party code and licenses](THIRD_PARTY.md)
