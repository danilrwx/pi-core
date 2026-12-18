# pi-core

[![pi-core — Less context. More coding. A sample test log replaces 98 passing results with one line.](docs/pi-core.svg)](#how-it-works)

**Keep the failure, skip the noise.** `pi-core` gives the [Pi coding agent](https://github.com/earendil-works/pi) shorter tool results, project memory and background jobs. One agent investigates, edits and tests. No second model is required.

[Install](#install) · [Benchmarks](#benchmarks) · [Try it](#try-it) · [Commands](docs/reference.md#commands) · [Privacy](#what-leaves-your-machine)

## Install

```sh
pi install git:github.com/danilrwx/pi-core.git
```

Run `/reload` in Pi. Open `/context` to check your tools and skills.

Requires Pi **1.10.0+** and Node.js **22.19+**. Background jobs need Unix. Install `golangci-lint` if you want automatic Go checks.

## Benchmarks

### Vanilla Pi vs. pi-core Local

In a controlled comparison with GPT-6 Astra, both Vanilla Pi and pi-core Local passed **29 of 29 matched trials**. Local used **50.0% fewer tokens per accepted task**, including cached input. Without the large Go file, the forced file dump and the ten-turn Git review, the reduction was **25.5%**.

[![Vanilla Pi vs. pi-core Local: 27,032 vs. 13,514 tokens per accepted task overall, and 13,618 vs. 10,142 on the subset.](docs/benchmarks.svg)](docs/benchmarks.md)

Local took longer overall (722 vs. 666 seconds) and used 7.9% more tokens on the empty-IP fix. These are results from two repeats per scenario on a development snapshot, not a prediction of your bill.

[All 15 scenarios and three configurations](docs/benchmarks.md) · [Session data (CSV)](docs/benchmarks.csv)

### Should you use CodeMode Only?

Start with `codemode.mode` set to `on`. Pi can call tools directly or combine several calls in JavaScript. With `only`, Pi uses JavaScript for the same tools.

In a separate test, both modes passed all eight scenarios on each model. In `only` mode, both models made fewer requests but used more uncached input tokens.

| Model | Mode | Requests | Uncached input | Total tokens |
|---|---|---:|---:|---:|
| GPT-6.3 Astra | on | 59 | 25,980 | 153,749 |
| GPT-6.3 Astra | only | 53 | 29,233 | 134,092 |
| GPT-6.1 Terra | on | 60 | 34,706 | 180,158 |
| GPT-6.1 Terra | only | 55 | 40,272 | 175,992 |

We ran each scenario once per model and mode at low reasoning effort. The suite covered four Go fixes, code review, Kubernetes diagnosis from local files, unclear requirements and a 13-turn Git session. Totals include cached input and output. [All 32 sessions (CSV)](docs/codemode.csv)

## Try it

Ask Pi to investigate a flaky test while the suite runs:

> Run the parser suite twice as a background job. While it runs, find where the parser stores state. Don't edit anything yet.

Open `/jobs` to check progress. Pi reports completion automatically. For a side question that stays out of the main conversation, try:

```text
/btw Which state could survive between two tests in the same process?
```

If Pi chooses the wrong package manager, tell it `No, use pnpm instead of npm.` Pi saves clear corrections as local project notes and uses the latest version in future sessions.

## How it works

![One Pi agent uses local context filters, project memory and workflow tools.](docs/architecture.svg)

The seven core tools on Unix are `read`, `bash`, `edit`, `write`, `background_job`, `todo_write` and `question`.

| When Pi encounters… | What changes | How to see more |
|---|---|---|
| A large source file | An unbounded read starts with a preview. | Ask for a line range or search with `rg -n`. |
| A long test log | Summarize passing tests. Even when `go test -v` fails, collapse silent passes and keep the failures. | Use `/output show <id>` from the result. |
| A repetitive log | A plain `cat file.log` can collapse runs of IDs. The preview keeps the first and last records and any gaps. | Use `/output off` before a run if you need every ID. |
| A familiar project | Pi retrieves relevant Markdown notes. | Search with `/memory search` or reopen a session with `/resume`. |
| A multi-step task | The checklist shows progress and why work paused. | Open `/tasks` or `/todos`. Press `Alt+T` to collapse it. |
| An unexpected edit | Pi checks for changes since its last read and snapshots files before edits. | Inspect `/guards` and `/checkpoints list`. Restore with `/rewind`. |

`/output sift shadow` previews optional [Sift compression](docs/reference.md#optional-sift-compression) for large JSON, YAML and patches. It is off by default.

**CodeMode scripts see the original data.** If a script returns the exact text or JSON from one successful Bash call, pi-core can shorten the output before the model sees it. The local filters preserve JSON metadata and skip transformed results, mixed batches and errors. They make no extra model requests.

For example, a Node.js test run returned 7,179 characters of JSON. The preview used 462 characters and kept the test summary, exit code and timing. The banner shows a separate synthetic example.

**Need the original?** Use `/output show <id>`. Pi keeps up to 12 originals of shortened shell results in memory for up to 30 minutes. When available, `output_read` lets the model search an original without repeating the command.

[All 12 extensions](docs/reference.md#what-is-inside) · [Bundled skills](skills/) · [Filter rules and recovery](docs/reference.md#output-filtering)

## Measure your own session

Open `/usage` after a long build or a large read. The session view shows how many **UTF-8 bytes** each local filter removed in the current process. These counters do not measure provider tokens or money saved.

![Illustrative /usage panel with synthetic counts for reads, tests and Git status.](docs/usage.svg)

Use `/output status` to check how often Pi retrieved originals. Open `/usage today` for daily totals.

`/cache` separates new input tokens from cache reads and writes. It shows how many turns supplied all three counts and flags changes to the request prefix.

## What leaves your machine

- **Local by default** applies to filtering and memory retrieval. Your chat model still receives the conversation, including selected notes and tool results.
- **Jev is optional.** Existing explicit settings still apply. Check `/jev status` before use. Even previews can incur charges. For shell filtering, Jev receives counts and fixed questions, not commands or log text. For ambiguous memory matches, it can receive queries and note summaries. Skill selection does not use Jev.
- **Side questions are separate model requests.** `/btw` sends your question with the latest main-session request. It runs no tools and does not append the exchange to the main history.

Use `/output local` and `/jev feature memory local` to keep both features local. [Provider settings and controls](docs/reference.md#jev-routing)

## Know the limits

Checkpoints cover Pi's `edit` and `write` operations, not changes made by shell commands, MCP tools or other editors. Background jobs end when Pi exits. Extensions run with your user privileges. Keep using Git for durable history.

---

[Local development](docs/reference.md#local-checkout) · [Testing](docs/reference.md#testing) · [Configuration](docs/reference.md#environment) · [Third-party code and licenses](THIRD_PARTY.md)
