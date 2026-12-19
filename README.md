# pi-core

[![A test log with 98 passing tests collapsed into one line](docs/pi-core.svg)](#how-it-works)

**Keep large logs and repeated output out of your [Pi](https://github.com/earendil-works/pi) conversation.** pi-core starts with Bash and Tool Search, shortens tool results locally and lets the agent retrieve details when needed. It uses your existing chat model.

[Install](#install) · [Try it](#try-it) · [How it works](#how-it-works) · [Benchmarks](#benchmarks) · [Reference](docs/reference.md)

## Install

Use Pi 1.10.0 or later and Node.js 22.19 or later. Background jobs require Unix.

```sh
pi install git:github.com/danilrwx/pi-core.git
```

> [!IMPORTANT]
> The bundled Exa search integration connects to `mcp.exa.ai` at startup. To skip this connection, run `pi config` and disable `exa` **before starting Pi**.

Run `pi` in your project and open `/context` in a new interactive session. With stock settings, you should see `bash` and, if available, `tool_search`. Other extensions can add tools.

<details>
<summary>Need native file tools or image input?</summary>

```sh
pi --tools read,bash,edit,write,tool_search
```

`read` lets a vision-capable model open images. For a permanent selection, set `defaultTools`. To restore Pi’s standard tool selection, disable `solo` in `pi config` and start a new session. [Tool settings](docs/reference.md#startup-tools)

</details>

## Try it

Ask Pi to run your project’s tests:

> Run the test suite as a background job. While it runs, find the parser entry point. Don’t edit any files.

| What you want to do | What to type in Pi |
|---|---|
| List jobs or stop one | `/jobs` |
| Ask a side question without adding it to the main conversation | `/btw What could cause this timeout?` |
| Save a project convention | `/memory add Use pnpm for this project` |
| See what the filters shortened | `/output status` |
| Check token use and cache reads | `/usage` or `/cache` |

## How it works

![Pi tools, output filters, local memory and workflow helpers](docs/architecture.svg)

- **Tools.** The agent can inspect files, edit code and run tests through Bash. Tool Search loads extra tools, such as web search, when needed.
- **Output.** Before the model sees a result, local filters can group repeated lines, summarize passing tests or preview large files.
- **Memory.** Pi saves project notes as Markdown and recalls them by matching words and rules. It can miss paraphrases. [Memory examples](docs/reference.md#memory-and-retrieval)

### Recover shortened output

Ask the agent: “Show the lines around the first failure without rerunning the command.” If `output_read` is available, the agent can search the original. The preview cache holds up to **12 results for 30 minutes**.

For an unfiltered Bash result, ask Pi to run `git status --short # raw`. Use `/output off` to disable filtering across sessions and `/output on` to restore it. [Filter rules and limits](docs/reference.md#output-filtering)

### Release large Bash results

Once the context is **20% full**, the model can release eligible large Bash results it has already read. Pi replaces the text in the active context with a pointer and the last 256 characters. The original stays in the session journal, separate from the preview cache.

Set `PI_OUTPUT_RELEASE=0` to disable automatic activation. [Eligibility and recovery](docs/reference.md#release-processed-bash-results)

## Benchmarks

In **30 sessions on GPT-6.3 Astra (low)**, pi-core used **49.6% fewer total tokens** than Vanilla Pi and **23.5% fewer excluding cache reads**. Both passed all 15 sessions. These figures measure tokens, not subscription savings.

| Profile | Total tokens | Excluding cache reads | Requests | Peak input | Compactions |
|---|---:|---:|---:|---:|---:|
| Vanilla Pi | 30,780,293 | 1,578,022 | 669 | 249,565 | 3 |
| pi-core | 15,522,647 | 1,207,849 | 622 | 77,671 | 0 |

Results varied by task. In development without logs, pi-core used **14.5% more tokens excluding cache reads** despite reducing total tokens.

<details>
<summary>Results by task and test setup</summary>

Each row sums three runs per profile. Negative changes mean pi-core used fewer tokens.

| Scenario | Vanilla total | pi-core total | Change | Change excluding cache reads |
|---|---:|---:|---:|---:|
| Development without logs | 1,044,200 | 715,064 | −31.5% | +14.5% |
| Git audit of 90 files | 4,468,769 | 556,774 | −87.5% | −80.5% |
| Development with logs | 4,859,491 | 805,754 | −83.4% | −56.7% |
| Long session with 21 large outputs | 19,741,776 | 12,795,754 | −35.2% | −16.9% |
| Recall after deleting source files | 666,057 | 649,301 | −2.5% | −0.6% |

- **Setup:** Pi 1.10.0 in print mode, fresh synthetic projects and identical prompts per scenario. No skills, live MCP servers or cache warming.
- **Tools:** Vanilla started with `read`, `bash`, `edit` and `write`. The test harness selected pi-core’s interactive defaults: `bash` and `tool_search`.
- **Checks:** expected answers and independent tests for coding tasks. Totals include all input and output, including compaction requests.
- **Release:** only the long sessions reached the threshold. In each, pi-core kept the first four large outputs and released the next 17. Vanilla compacted once. The recall task tested intact context, not recovery of released output.

This compares the whole package, not release alone. The runs predate the removal of the manual output viewer.

</details>

[All 30 runs (CSV)](docs/vanilla-vs-core.csv) · [336-run tool comparison](docs/tool-profiles.md) · [Earlier experiment](docs/benchmarks.md)

## Measure your own session

![Sample usage panel with synthetic data](docs/usage.svg)

Open `/usage` for provider token counts and estimated costs. Local filter counters show **bytes removed**, not tokens saved. `/cache` separates fresh input, cache reads and cache writes.

## Privacy and limits

- Bash runs with your permissions. A smaller tool list is not a sandbox. Keep changes in version control.
- Your model receives selected notes and tool results. Don’t store secrets in memory or send private data to Exa.
- `/btw` makes a separate model request using the latest conversation context. It runs no tools.
- Releasing output does not erase it from disk. Background jobs stop when Pi exits.

[Commands and settings](docs/reference.md) · [Local development](docs/reference.md#local-checkout) · [Tests](docs/reference.md#testing) · [Third-party code](THIRD_PARTY.md)

The coding prompt borrows “make the smallest complete change” from [Ponytail](https://github.com/DietrichGebert/ponytail).
