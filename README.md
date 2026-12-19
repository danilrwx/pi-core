# pi-core

[![pi-core — Less context. More coding. A compact test log keeps the summary and collapses 98 passing results.](docs/pi-core.svg)](#how-it-works)

**One Pi agent. Bash to start. More tools on demand.** [Pi](https://github.com/earendil-works/pi) can inspect a repository, edit files and run tests through Bash. pi-core shortens repetitive results, keeps the originals available and remembers project conventions. Filtering and recall run locally.

[Install](#install) · [How it works](#how-it-works) · [Try it](#try-it) · [Benchmarks](#benchmarks) · [Reference](docs/reference.md) · [Privacy](#privacy-and-limits)

## Install

Requires **Pi 1.10.0+** and **Node.js 22.19+**. Background jobs require Unix.

> [!IMPORTANT]
> The bundled Exa integration connects to `mcp.exa.ai` at startup. To skip that connection, disable `exa` in `pi config` after installing the package and before starting Pi.

```sh
pi install git:github.com/danilrwx/pi-core.git
pi
```

Open `/context` in a **new interactive session**. With stock settings, expect `bash` and, when available, `tool_search`. Other extensions can add tools. Use `/mcp` to check connected servers.

<details>
<summary>Need native file tools or image input?</summary>

Start one session with Pi’s file tools and Tool Search:

```sh
pi --tools read,bash,edit,write,tool_search
```

The native `read` tool can open images for a vision-capable model. To keep your own tool list, set `defaultTools`. To restore Pi’s startup selection, disable `solo` in `pi config` and start a new session. pi-core does not rewrite your tool settings.

[Startup options and CodeMode](docs/reference.md#startup-tools)

</details>

## How it works

![Pi and your chat model use Bash and Tool Search, reversible filters, local project memory and background jobs.](docs/architecture.svg)

- **[Tools](docs/reference.md#startup-tools)** — Tool Search loads deferred tools such as `background_job` and Exa web search when the agent needs them. You can use `/jobs` without loading a tool.
- **[Context](docs/reference.md#output-filtering)** — A large `cat` result can become a file preview. Repeated test lines can become a count. Add ` # raw` to a Bash command to bypass filtering.
- **[Project memory](docs/reference.md#memory-and-retrieval)** — A correction like “No, use pnpm instead of npm” can become a Markdown note. Pi recalls matching notes in later sessions.
- **[Workflow](docs/reference.md#commands)** — Run tests in the background while the agent investigates. Pi reports when the job exits. Ask a side question without adding the exchange to the main conversation.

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

## Recover shortened output

When a result includes **`/output show <id>`**, use that command to inspect the original. The agent can also retrieve a line range with `output_read` when available. Neither action reruns the command. Pi keeps up to **12 originals for 30 minutes** in memory, not a permanent archive.

| Goal | Example |
|---|---|
| Inspect filtering and local byte counts | `/output status` |
| Bypass filtering for one command | `git status --short # raw` |
| Group numbered files in a generated patch | `git diff # ranges` |
| Disable filtering or turn it back on | `/output off` · `/output on` |

[Supported commands, checks and recovery limits](docs/reference.md#output-filtering)

## Measure your own session

![Example /usage panel with synthetic counts for searches, tests and Git status.](docs/usage.svg)

Open `/usage` after a build. Local filter counters show **UTF-8 bytes removed**, not tokens or money saved. `/cache` separates new input, cache reads and cache writes. It also shows changes to the request prefix that may affect cache reuse.

## Privacy and limits

- **Exa:** Pi connects to `mcp.exa.ai` at startup. Search calls send their arguments to Exa. Disable the `exa` extension in `pi config` to opt out before starting a session.
- **Filtering and memory:** neither needs a second model. Your chat model receives selected notes and tool results. If you previously enabled an optional classifier, check its settings: it may receive queries and note summaries. Do not store secrets in memory.
- **Side questions:** `/btw` sends a separate model request with the latest main-session context. It runs no tools.
- **Shell access:** Bash runs with your permissions. A smaller tool list is not a sandbox. Keep changes in Git. Background jobs end when Pi exits.

---

The coding prompt borrows a rule from [Ponytail](https://github.com/DietrichGebert/ponytail): make the smallest complete change.

[Reference](docs/reference.md) · [Local development](docs/reference.md#local-checkout) · [Testing](docs/reference.md#testing) · [Third-party code and licenses](THIRD_PARTY.md)
