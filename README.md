# pi-core

[![pi-core — Less context. More coding. A sample test log replaces 98 passing results with one line.](docs/pi-core.svg)](#how-it-works)

**Keep the failure, skip the noise.** `pi-core` gives the [Pi coding agent](https://github.com/earendil-works/pi) shorter tool results, project memory and background jobs. One agent investigates, edits and tests. No second model is required.

[Install](#install) · [Benchmarks](#benchmarks) · [Sift](#sift) · [Try it](#try-it) · [Commands](docs/reference.md#commands) · [Privacy](#what-leaves-your-machine)

## Install

```sh
pi install git:github.com/danilrwx/pi-core.git
```

Run `/reload` in Pi. Open `/context` to check your tools and skills.

Requires Pi **1.10.0+** and Node.js **22.19+**. Background jobs need Unix.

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

## Sift

**Optional, off by default.** [Sift](https://github.com/ctxrs/sift) compresses repetitive JSON, YAML and patches locally. It never rewrites your shell command. A smaller result can still cost more if the model decodes it slowly or requests the original.

```text
Direct Bash result → built-in filters first
                     └─ No match → Sift compact → restore and compare bytes
                                                  ├─ Exact match and enough savings → compressed text + original ID
                                                  └─ Otherwise → original text
```

Pi uses Sift only for complete, successful results from a single `cat` of a supported file or a simple `git diff`. The helper must save at least 256 tokens and 20% before the recovery notice. CodeMode, `read`, pipelines and failed commands bypass Sift.

### Try Sift

1. Download the [Sift release](https://github.com/ctxrs/sift/releases) for your platform. Verify the checksum and extract the executable. We tested version 0.4.0. Skip the shell hooks.
2. From the directory with the extracted binary, run `install -Dm700 ./sift ~/.pi/agent/bin/sift` on Linux. For a custom Pi agent directory, use its `bin/sift` instead.
3. Run `/output sift shadow` in Pi. Ask Pi to run `cat report.json` directly in Bash on a large, repetitive file. A qualifying preview shows token counts without changing the result.
4. Review the counts. Run `/output sift on` in the same session to save the setting. Check `/output status` or disable Sift with `/output sift off`.

### What Sift saved

| Sample | Original tokens | Compressed tokens | Reduction |
|---|---:|---:|---:|
| Kubernetes PodList, JSON | 2,269 | 619 | 72.7% |
| Kubernetes PodList, YAML | 2,383 | 579 | 75.7% |
| Code review patch | 7,728 | 3,563 | 53.9% |

These are Sift's `o200k_base` counts for the tool text alone, before the recovery notice. They do not measure session usage or billing.

### Does a smaller result mean a smaller session?

Not always. We asked each model to use Bash to read the same files with `cat`. The table shows **total session tokens**, including cached input and output. Each cell represents one run.

| Model | PodList JSON, off → on | PodList YAML, off → on | Review patch, off → on |
|---|---:|---:|---:|
| DeepSeek V4.1 Flash (1214) | 7,504 → 11,968 | 7,741 → 12,454 | 76,476 → 27,387 |
| Qwen4 35B A3B | 7,241 → 16,538 | 7,583 → 25,177 | 53,424 → 136,318 |

Both models identified both unhealthy pods and all four regressions. Qwen4 requested the original PodLists despite the instruction to use only `cat`. DeepSeek used 6,076 reasoning tokens on the compressed JSON, up from 64. The models also took different steps during review, so compression alone cannot explain the totals.

Start with Sift off. Compare complete sessions on your own tasks before you enable it. Use `/output show <id>` to inspect the original. The model can also request it with `output_read`. [Supported commands, limits and recovery](docs/reference.md#optional-sift-compression)

## Try it

The default coding prompt borrows a rule from [Ponytail](https://github.com/DietrichGebert/ponytail): make the smallest complete change. Check callers, reuse existing code and keep validation, error handling and tests.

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
| A repeated read in one turn | Pi reads the file again. If the full result is still in context, the model can receive a diff or an unchanged notice. | Request `offset=1`. |
| Search results | Group repeated paths in numbered matches, context lines and file lists. | Add ` # raw` to the Bash command. |
| Kubernetes and GitLab | Compact aligned columns, JSON responses and identical log blocks. | Use `/output show <id>` for the original. |
| Repeated JSON fields | A complete table keeps nested values and prints common fields once. | Add ` # raw` to the Bash command. |
| Generated patches | `git diff # ranges` groups consecutive numbered files after an exact reconstruction check. | Run plain `git diff` to skip ranges. |
| A long test log | Summarize passing tests and keep failures for `go test -v` and `go test -json`. | Use `/output show <id>` from the result. |
| A repetitive log | A plain `cat file.log` can collapse runs of IDs. The preview keeps the first and last records and any gaps. | Use `/output off` before a run if you need every ID. |
| A familiar project | Pi retrieves relevant Markdown notes. | Search with `/memory search` or reopen a session with `/resume`. |
| A multi-step task | The checklist shows progress and why work paused. | Open `/tasks` or `/todos`. Press `Alt+T` to collapse it. |
| An unexpected edit | Pi checks for changes since its last read and snapshots files before edits. | Inspect `/guards` and `/checkpoints list`. Restore with `/rewind`. |

See [output filtering](docs/reference.md#output-filtering) for limits and recovery. `/usage` lists local savings and large unfiltered Bash results by command family.

[Sift](#sift) can compress large JSON, YAML and patches when the built-in filters find no match.

**CodeMode scripts see the original data.** If a script returns the exact text or JSON from one successful Bash call, pi-core can shorten the output before the model sees it. The local filters preserve JSON metadata and skip transformed results, mixed batches and errors. They make no extra model requests.

For example, a Node.js test run returned 7,179 characters of JSON. The preview used 462 characters and kept the test summary, exit code and timing. The banner shows a separate synthetic example.

**Need the original?** Use `/output show <id>`. Pi keeps up to 12 originals of shortened shell results in memory for up to 30 minutes. When available, `output_read` lets the model search an original without repeating the command.

[All 12 extensions](docs/reference.md#what-is-inside) · [Filter rules and recovery](docs/reference.md#output-filtering)

## Measure your own session

Open `/usage` after a long build or a large read. The session view shows how many **UTF-8 bytes** each local filter removed in the current process. These counters do not measure provider tokens or money saved.

**Context economics** shows the SDK cost breakdown and the five largest tool families on the active branch. See how much uncached input the first requests after compaction used. Compaction and follow-up costs are already included in the totals, not additional charges.

**Smart Resume** measures cache hits and fresh input after pauses of five minutes or more. It does not change your history or trigger compaction. Open `/cache` to compare instructions, tools and conversation history before and after a compaction.

![Illustrative /usage panel with synthetic counts for reads, tests and Git status.](docs/usage.svg)

Use `/output status` to check how often Pi retrieved originals. Open `/usage today` for daily totals.

`/cache` separates new input tokens from cache reads and writes. It shows how many turns supplied all three counts and flags changes to the request prefix.

## What leaves your machine

- **Exa web search is bundled.** Pi connects to `mcp.exa.ai` at session startup. Search calls send their arguments to Exa. Disable the `exa` extension in `pi config` to opt out.

- **Local by default** applies to filtering and memory retrieval. Your chat model still receives the conversation, including selected notes and tool results.
- **Jev is optional.** Existing explicit settings still apply. Check `/jev status` before use. Even previews can incur charges. For shell filtering, Jev receives counts and fixed questions, not commands or log text. For ambiguous memory matches, it can receive queries and note summaries. Skill selection does not use Jev.
- **Side questions are separate model requests.** `/btw` sends your question with the latest main-session request. It runs no tools and does not append the exchange to the main history.

Use `/output local` and `/jev feature memory local` to keep both features local. [Provider settings and controls](docs/reference.md#jev-routing)

## Know the limits

Checkpoints cover Pi's `edit` and `write` operations, not changes made by shell commands, MCP tools or other editors. Background jobs end when Pi exits. Extensions run with your user privileges. Keep using Git for durable history.

---

[Local development](docs/reference.md#local-checkout) · [Testing](docs/reference.md#testing) · [Configuration](docs/reference.md#environment) · [Third-party code and licenses](THIRD_PARTY.md)
