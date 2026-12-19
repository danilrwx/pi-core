# pi-core

[![pi-core — Less context. More coding. A compact test log keeps the summary and collapses 98 passing results.](docs/pi-core.svg)](#how-it-works)

**Start with Bash. Find other tools when you need them.** `pi-core` gives the [Pi coding agent](https://github.com/earendil-works/pi) a smaller interactive tool set, shorter command output, project memory and background jobs. One agent does the work. The local filters need no second model.

[Install](#install) · [Try it](#try-it) · [Benchmarks](#benchmarks) · [Commands](docs/reference.md#commands) · [Privacy](#privacy-and-limits)

## Install

```sh
pi install git:github.com/danilrwx/pi-core.git
pi
```

Open `/context` in a **new interactive session**. With stock settings, `solo` selects `bash` and `tool_search` instead of loading separate read, edit and write tools. Tool Search can load MCP tools and background jobs as needed. Other extensions can add tools.

Want native file tools for one session, for example to inspect images? Run `pi --tools read,bash,edit,write,tool_search`. An explicit `defaultTools` setting takes precedence too. No settings files are rewritten. [Startup options](docs/reference.md#startup-tools)

Requires **Pi 1.10.0+** and **Node.js 22.19+**. Background jobs require Unix. The bundled [Exa integration](#privacy-and-limits) connects to a remote search server at startup.

## Try it

> Run the parser suite twice as a background job. While it runs, find where the parser stores state. Don't edit anything yet.

| To… | Use |
|---|---|
| Check a running job or stop it | `/jobs` |
| Ask a side question without adding the exchange to the main history | `/btw Which state could survive between tests?` |
| Inspect the original behind a shortened result | `/output show <id>` |
| Find a saved project preference | `/memory search pnpm` |
| Check token use, cache reads and active tools | `/usage` · `/cache` · `/context` |

## Benchmarks

**336 sessions · 14 model/provider combinations · 6 tool profiles · 4 tasks**

In a controlled comparison, pi-core with **Bash only** used **41.0% fewer total tokens** than Vanilla Pi. It used fewer tokens in **53 of 56** paired runs. Both passed **53 of 56** checks, with different failures.

[![Total tokens across 56 runs per profile. Vanilla Pi: 2,576,273. Bash only: 1,519,257. Excluding cache reads: 918,323 vs. 592,434.](docs/tool-profiles.svg)](docs/tool-profiles.md)

| Profile | Total tokens | Excluding cache reads | Requests | Passed |
|---|---:|---:|---:|---:|
| Vanilla Pi · four native tools | 2,576,273 | 918,323 | 323 | 53/56 |
| **A · Bash only** | **1,519,257** | **592,434** | **277** | **53/56** |
| B · Bash + Edit | 1,715,639 | 626,509 | 293 | 53/56 |
| C · Bash + Edit + Write | 1,933,287 | 693,786 | 313 | 54/56 |
| D · four native tools | 1,659,809 | 656,695 | 308 | 54/56 |
| E · native tools + CodeMode + Tool Search | 2,135,639 | 721,556 | 313 | 54/56 |

**What changed besides the tools?** Vanilla and D both used `read`, `bash`, `edit` and `write`. With pi-core enabled, D used **35.6% fewer total tokens**. Across all profiles, B had the lowest estimated API cost, about 0.5% below A. That gap is too small to pick a winner from a single run per case.

> [!NOTE]
> **Bash only is a benchmark profile, not the exact interactive default.** The tests used explicit tool lists, no live MCP servers and no skills. The interactive default also enables Tool Search. Excluding cache reads, A saved **35.5%** overall, but only **6.1%** on GPT-6.3 Astra. These are token counts, not subscription savings.

[Per-model results and methodology](docs/tool-profiles.md) · [All 336 runs (CSV)](docs/tool-profiles.csv) · [Earlier benchmark](docs/benchmarks.md)

## How it works

![One Pi agent uses local context filters, project memory and workflow tools.](docs/architecture.svg)

| What the agent sees | What pi-core does |
|---|---|
| Long test runs | Summarizes passing Go tests and keeps failures visible. |
| Search results and repetitive logs | Groups repeated paths and records. Add ` # raw` to a Bash command to skip filtering. |
| Large JSON responses | Shows repeated fields once when a table can preserve the values. |
| Generated patches | `git diff # ranges` groups numbered files after an exact reconstruction check. Plain `git diff` skips this step. |
| A familiar project | Recalls relevant Markdown notes. A correction like `No, use pnpm instead of npm.` can become a project preference. |

**Need the original?** Pi keeps up to 12 original shell results in memory for up to 30 minutes. Use `/output show <id>` or let the agent retrieve the result with `output_read` when available. [Filter rules and recovery](docs/reference.md#output-filtering)

The coding prompt borrows a rule from [Ponytail](https://github.com/DietrichGebert/ponytail): make the smallest complete change. Check callers, reuse existing code and keep validation, error handling and tests.

## Measure your own session

![Example /usage panel with synthetic counts for reads, tests and Git status.](docs/usage.svg)

Open `/usage` after a build. Local filter counters show **UTF-8 bytes removed**, not tokens or money saved. `/cache` separates new input, cache reads and cache writes. It also shows changes to the request prefix that may affect cache reuse.

## Privacy and limits

- **Exa:** Pi connects to `mcp.exa.ai` at startup. Search calls send their arguments to Exa. Disable the `exa` extension in `pi config` to opt out before starting a session.
- **Filtering and memory:** local by default. Your chat model still receives the conversation, including selected notes and tool results. Existing classifier settings in versions with optional classification can send queries and note summaries to a separate provider. Do not store secrets in memory.
- **Side questions:** `/btw` sends a separate model request with the latest main-session context. It runs no tools.
- **Shell access:** Bash runs with your permissions. A smaller tool list is not a sandbox. Keep changes in Git. Background jobs end when Pi exits.

[Reference](docs/reference.md) · [Local development](docs/reference.md#local-checkout) · [Testing](docs/reference.md#testing) · [Third-party code and licenses](THIRD_PARTY.md)
