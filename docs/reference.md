# pi-core reference

[Install](../README.md#install) · [Commands](#commands) · [Tools](#startup-tools) · [Output](#output-filtering) · [Memory](#memory-and-retrieval) · [Usage](#usage-and-cache) · [Environment](#environment) · [Development](#local-checkout)

## Commands

Type these commands in Pi, not in your shell. Start with `/context` to see which tools are active.

| Command | What it does |
|---|---|
| `/context` | Show the current prompt, tools and skills. |
| `/mcp` | Inspect MCP servers in Pi. |
| `/output status` | Show filter settings and local counters. |
| `/output on` or `/output off` | Save the filtering preference for future sessions. |
| `/jobs` | List background jobs and choose one to stop. |
| `/btw <question>` | Ask a side question without changing the main conversation. |
| `/btw cancel` | Cancel the current side question. |
| `/notify status`, `/notify on`, `/notify off` | Check or change terminal notifications. |
| `/memory` | List up to 20 notes. See [memory commands](#memory-and-retrieval). |
| `/usage` | Open the session report. Use `1`–`4`, Tab or the arrow keys to switch views. |
| `/usage history` | Show today’s usage. Choose `today`, `week`, `month` or `all`, for example `/usage history week`. |
| `/cache` | Show cache reads, writes and changes to the request prefix. |
| `/cache clear` | Clear this session’s local cache report, not the provider’s cache. |
| `/cache warming status` | Show the idle warming policy and budget. Use `on` or `off` instead of `status` to change it. |

## Configuration

### Startup tools

In a new interactive session, pi-core replaces Pi’s stock file tools with `bash` and, when available, `tool_search`. It preserves other extensions’ tools and never grants Bash to a session that lacks it.

| Goal | How |
|---|---|
| Open images with a vision model | Start `pi --tools read,bash,edit,write,tool_search`. |
| Restore Pi’s default tool selection | Disable `solo` in `pi config` and start a new session. |
| Load background jobs at startup | Add `+background_job` to `defaultTools` on Unix. |
| Discover a deferred tool | Ask Pi to use it. Tool Search loads its schema for the next request. |
| Skip the bundled Exa connection | Disable `exa` in `pi config` before starting Pi. |

To keep the four native tools and add CodeMode and Tool Search, merge this setting into `~/.pi/agent/settings.json`:

```json
{ "defaultTools": ["+codemode", "+tool_search"] }
```

An explicit `defaultTools` setting, `--tools` or CodeMode Only takes precedence over the stock selection. Print, RPC and JSON modes keep their own selection. Resuming a session or running `/reload` can preserve the previous tools.

`solo` also blocks `task`, `delegate` and `orchestrate` in interactive sessions, including nested calls. It shortens Pi’s standard coding prompt when Bash is available. Custom prompts, project instructions, skills and memory remain in place. Without `read`, the agent can load skill files through Bash.

### Jobs, search and side questions

- **Background jobs:** on Unix, `background_job` runs commands with your permissions. Pi reports completion without polling. `/jobs` works even before the model loads the tool. Jobs survive `/reload` but stop when Pi exits.
- **Logs:** stdout and stderr share an 8 MiB limit per job. Additional output is discarded. Pi can remove finished jobs’ records and logs after 30 days. A successful start returns the job name and log path when filtering is on. Ask for the job’s status to see its record and log tail.
- **Exa:** Pi connects to `mcp.exa.ai` at startup. Only the search tool’s schema is deferred. Search arguments go to Exa. An existing `exa` server in `mcp.json` takes precedence.
- **Side questions:** `/btw` sends a separate request using the latest main-session request and your question. It has no tools and a 90-second deadline. Only one side question can run at a time.
- **Notifications:** when the agent is ready for input, Pi sends OSC 99 to Kitty or OSC 777 to other terminals. Your terminal must support the sequence.

## Output filtering

**Preview** shortens output before the model sees it. **Release** shortens an earlier result after the model has read it. Both can save context, but they recover data from different places.

| Result | How to get more detail | Limit |
|---|---|---|
| Shortened Bash result with an `output_read` ID | Ask the agent to search the original or show a line range. | In memory: up to 12 originals for 30 minutes. |
| [Released Bash result](#release-processed-bash-results) | Ask the agent to read the saved result. | The release marker must still be visible on this branch. |
| Output truncated by Pi | Read the full-output file named in the notice. | The file must still exist. |
| Native `read` preview | Request a line range or set `offset=1`. | Pi reads the file again, so its contents may have changed. |

### Control filtering

Ask the agent to run these exact Bash commands:

```sh
git status --short # raw
git diff # ranges
```

- `# raw` bypasses filtering and release tagging for that command. It does not remove Pi’s own output limits.
- `# ranges` groups at least four consecutive generated files if only an incrementing integer changes. It also works with simple `glab mr diff` and `cat file.patch` commands.
- `/output off` disables filtering and new releases. It does not restore text already shortened in the conversation.

### Local settings

`/output on` and `/output off` store a boolean `output` in `~/.pi/agent/pi-core.json`. Filtering defaults to on. Without an explicit setting, pi-core respects an older `classifier.json` output mode of `off` or `shadow`. It does not rewrite that file or call a classifier.

### What gets shortened

| Input | What the model may see |
|---|---|
| Repeated lines, progress and build steps | Counts and representative lines. Unmatched warnings stay visible. |
| `go test`, `go test -json`, Node test summaries | Passing results grouped by count. The Go JSON filter keeps failures, skips and unusual events. |
| `git status --short`, `rg -n`, native `grep` | Shared directory or file headings instead of repeated paths. Git status columns and search line numbers stay visible. |
| `cat file.log` | Groups of at least 16 similar records with distinct trailing hex IDs or UUIDs. |
| `cat` on large source files | The first 80 and last 40 lines. |
| JSON, `kubectl get`, GitLab API output | Tables, common values shown once or JSON with less whitespace. |
| `kubectl logs`, `kubectl describe`, `glab ci trace` | Counts for repeated adjacent blocks of 1–16 lines. |

Filters use heuristics. A preview is not proof that the omitted lines contain no errors. For truncated logs, Pi can show the beginning, the end and up to six diagnostics from the middle. Check the full file when completeness matters. Aborted or timed-out output is marked partial.

CodeMode scripts receive the original tool data. The final result can be shortened if the script returns the exact text or JSON result of one successful, untruncated Bash call. Transformed results and scripts with multiple calls pass through.

### Recover a preview

If the tool profile allows it, pi-core activates `output_read` after the first Bash reduction. Only the model can call it. It never reruns a command.

- Ask for specific lines or a case-sensitive literal search. Pages default to 40 lines, with a maximum of 100 lines and 12 KiB. Repeat the search term when paging.
- Bash must remain active. CodeMode must also remain active for a script result. The matching preview must still be visible in the current branch.
- A restricted tool profile can prevent recovery. If no ID appears, don’t assume the original is cached. Avoid rerunning commands with side effects.
- Retrieved text becomes part of the conversation. Cache expiry does not erase it from chat history.

### Release processed Bash results

Automatic activation is on by default. It adds no tools at startup. When a result arrives, pi-core checks **both** conditions:

1. Pi reports at least **20%** of the context window in use. For a 272,000-token window, that means 54,400 tokens. Unknown usage does not trigger activation.
2. A successful, complete, unfiltered top-level Bash result contains at least **16,384 UTF-16 code units**. Errors, nested calls, truncated output and `# raw` commands do not qualify.

If the profile permits both tools, pi-core enables `output_release` and `output_read`. Earlier results do not get IDs retroactively. The tools stay active if usage later falls below 20%.

The model chooses whether to release a result. It can submit 1–12 IDs at once. At the end of a successful turn, Pi records a `context_edit` for each selected result. The active context retains the tool call, a recovery pointer and the last 256 Unicode code points. User messages and assistant replies stay intact.

`output_read` retrieves the original from the session journal while the exact marker remains visible. Compaction or a later edit can remove that marker. **Release does not erase data from disk.** Editing older results can invalidate cached input, and release can require another model request.

Set `PI_OUTPUT_RELEASE=0` to disable automatic activation without disabling previews. To start with both tools active regardless of context size:

```sh
pi --tools bash,tool_search,output_read,output_release
```

### Reading large files

With Bash, locate the symbol first, then read the relevant range:

```sh
rg -n -w QuotaRemaining quota.go
sed -n '40,80p' quota.go
```

With native `read` enabled:

- An unpaged source, data or log read of at least 16 KiB can return up to 80 complete lines within 4,096 UTF-16 code units. Follow the suggested offset to continue.
- Repeated unpaged reads of at least 2,000 bytes within one turn can yield an unchanged notice or a small diff. Pi still reads the file. The previous full result must remain visible.
- Explicit ranges, documentation, skills and nested reads bypass these reductions. `/output off` restores native reads.

## Memory and retrieval

Notes live under `~/.pi/agent/memory/` as Markdown files with a `MEMORY.md` index. The working directory determines the project scope. Recall considers both project and global notes.

| Goal | Example |
|---|---|
| Save a project note | `/memory add Run tests with pnpm test` |
| Save a conditional rule | `/memory rule When packaging the desktop app => Include the offline dictionary` |
| Find a note | `/memory search pnpm` |
| Check earlier values | `/memory history package manager` |
| Remove a note | `/memory forget <id>` |
| Delete notes in one scope | `/memory clear project` or `/memory clear global` |
| Stop automatic capture for this session | `/memory auto off` |

**Automatic capture is on by default.** A correction like “No, use pnpm instead of npm” can save a project preference after the turn finishes. A later correction to the same recognized topic creates a new version. `/memory auto on` resumes capture. Turning capture off does not disable recall.

**Recall is local, not semantic.** Pi matches words, tags and explicit conditions. A unique matching versioned topic uses its current value. Ambiguous rules can be skipped. Pi selects up to five notes for a roughly 4,000-character prompt section. Your chat model receives these notes. Do not store secrets.

### Import or review notes

Run these commands from the target project. Replace `/path/to/pi-core` with the checkout path. The preview writes nothing. The import copies missing Claude Code notes without replacing local edits.

```sh
node /path/to/pi-core/scripts/memory.ts migrate-preview
node /path/to/pi-core/scripts/memory.ts import-claude
```

## Usage and cache

| View | How to interpret it |
|---|---|
| `/usage session` | Provider token counts and estimated costs. Compaction and the first request after it are already included. Missing prices are unknown, not zero. |
| `/usage history` | Recorded usage by period. `/usage week` is a shortcut for `/usage history week`. |
| `/usage cache` | Fresh input, cache reads and writes. Changes to the model, tools, settings or history can affect reuse. |
| `/usage context` | Current prompt, active tools and skills. |

**Local savings** count UTF-8 bytes removed, including the space used by recovery notices. These process-local counters cover up to 64 sessions. They do not measure provider tokens or subscription usage. Retrieving a result does not subtract from the counters.

**Smart Resume** compares cache reuse after pauses. It observes requests only. It never sends a request, compacts history or proves cache expiry. `/cache` compares request fingerprints, not stored prompt text. A matching fingerprint does not guarantee a cache hit.

### Cache warming model override

Idle warming can send **additional requests**. It requires `"cacheWarming": "idle"` in Pi settings and a model that declares `promptCache`. `/cache warming on` alone is not enough.

If your provider supports prompt caching but the model definition lacks it, merge an override into `~/.pi/agent/models.json`. Use the actual provider ID, model ID and cache lifetime in seconds. Example:

```json
{
  "providers": {
    "deepseek": {
      "modelOverrides": {
        "deepseek-flash": { "promptCache": { "short": 300 } }
      }
    }
  }
}
```

## Environment

Set these variables before starting Pi. For example, `PI_MEMORY_AUTO=0 pi` starts a session without automatic note capture.

| Variable | Effect |
|---|---|
| `PI_OUTPUT_RELEASE=0` | Disable automatic release activation. |
| `PI_MEMORY_DIR` | Override the memory root directory. |
| `PI_MEMORY_AUTO=0` | Start with automatic capture off. Existing notes can still be recalled. |
| `PI_NOTIFY=0` | Start with terminal notifications off. |
| `PI_CACHE_WARM_POLICY=0` | Start with warming disabled. |
| `PI_CACHE_WARM_IDLE_MINUTES` | Idle window in minutes. Default `30`, minimum `1`. |
| `PI_CACHE_WARM_IDLE_BUDGET` | Stop warming once estimated spend reaches this amount per idle window. Default `$0.05`. |
| `PI_CACHE_WARM_MIN_SAVINGS` | Minimum expected savings per refresh. Default `$0.005`. |

## Local checkout

```sh
git clone https://github.com/danilrwx/pi-core.git
cd pi-core
npm ci --ignore-scripts
pi install "$PWD"
```

Run `/reload` after editing an extension. Start a new session to test changes to startup tools. To avoid the bundled Exa connection, disable `exa` in `pi config` before starting Pi.

## What is inside

The [package manifest](../package.json) loads eight extensions:

| Extension | Responsibility |
|---|---|
| [solo](../extensions/solo) | Interactive tool selection and compact prompts |
| [output](../extensions/output) | Filters, recovery and release |
| [memory](../extensions/memory) | Local notes and retrieval |
| [usage](../extensions/usage) | Token, cache and context reports |
| [background-jobs](../extensions/background-jobs) | Unix background processes |
| [btw](../extensions/btw) | Side questions |
| [notify](../extensions/notify) | Terminal notifications |
| [exa](../extensions/exa) | Deferred web search through MCP |

## Testing

Run these checks from the checkout. They do not require live model calls.

```sh
npm run test:agent-features
npm run typecheck:agent-features
npm run third-party:check
```

See [third-party code and licenses](../THIRD_PARTY.md) for the source inventory and update procedure.
