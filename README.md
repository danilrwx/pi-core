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

**Vanilla Pi vs. pi-core · GPT-6.3 Astra (low) · 30 sessions**

Both passed **15/15 sessions**. Across five scenarios, pi-core used **49.6% fewer total tokens** and **23.5% fewer tokens excluding cache reads**. These are aggregate token counts, not subscription savings.

| Profile | Total tokens | Excluding cache reads | Requests | Peak input | Compactions |
|---|---:|---:|---:|---:|---:|
| Vanilla Pi | 30,780,293 | 1,578,022 | 669 | 249,565 | 3 |
| pi-core | 15,522,647 | 1,207,849 | 622 | 77,671 | 0 |

Each row below sums three runs per profile. Negative changes mean fewer tokens with pi-core.

| Scenario | Vanilla total | pi-core total | Change | Change excluding cache reads |
|---|---:|---:|---:|---:|
| Development without logs | 1,044,200 | 715,064 | −31.5% | **+14.5%** |
| Git audit of 90 files | 4,468,769 | 556,774 | −87.5% | −80.5% |
| Development with logs | 4,859,491 | 805,754 | −83.4% | −56.7% |
| Long session with 21 large outputs | 19,741,776 | 12,795,754 | −35.2% | −16.9% |
| Recall after deleting source files | 666,057 | 649,301 | −2.5% | −0.6% |

Only the long sessions triggered [automatic release](#release-large-bash-results). In each run, pi-core kept the first four large outputs and released the next 17. Vanilla Pi compacted once per run. The separate recall task stayed below the threshold, so it tested recall from intact context, not recovery of released output.

**Setup:** Pi 1.10.0 in print mode, fresh synthetic projects, identical prompts per scenario, no skills, live MCP servers or cache warming. Vanilla started with `read`, `bash`, `edit` and `write`. The harness selected pi-core's interactive starting tools (`bash` and `tool_search`) and left automatic release at its default 20% threshold. Checks covered expected answers and, for coding tasks, independent tests. Totals include input and output across all requests, including compaction. This compares the whole package, not the effect of release alone.

[All 30 runs (CSV)](docs/vanilla-vs-core.csv) · [Earlier tool comparison: 336 sessions across 14 model/provider combinations](docs/tool-profiles.md) · [Benchmark archive](docs/benchmarks.md)

## Release large Bash results

Once Pi reports at least **20% context usage**, a complete, unfiltered Bash result of at least **16,384 UTF-16 code units** can activate `output_release` and `output_read`. The model decides whether to replace processed output with a short pointer and tail. The original stays in the session journal. Set `PI_OUTPUT_RELEASE=0` to disable [automatic activation](docs/reference.md#release-processed-bash-results).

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
- **Filtering and memory:** pi-core filters output and selects notes locally, without a second model. Recall matches words and explicit rules, so it can miss paraphrases. Your chat model receives the selected notes and tool results. Do not store secrets in memory.
- **Side questions:** `/btw` sends a separate model request with the latest main-session context. It runs no tools.
- **Shell access:** Bash runs with your permissions. A smaller tool list is not a sandbox. Keep changes in Git. Background jobs end when Pi exits.

---

The coding prompt borrows a rule from [Ponytail](https://github.com/DietrichGebert/ponytail): make the smallest complete change.

[Reference](docs/reference.md) · [Local development](docs/reference.md#local-checkout) · [Testing](docs/reference.md#testing) · [Third-party code and licenses](THIRD_PARTY.md)
