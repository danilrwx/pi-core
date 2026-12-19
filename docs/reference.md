# pi-core reference

[Home](../README.md) · [Benchmarks](tool-profiles.md) · [Extensions](#what-is-inside) · [Commands](#commands) · [Configuration](#configuration) · [Environment](#environment) · [Development](#local-checkout)

## What is inside

![One agent with on-demand tools, context filters, local memory and workflow helpers.](architecture.svg)

The package loads eight extensions. Start with `/context` to see active tools, `/mcp` to inspect servers and `/output status` to check filtering.

### Tools and workflow

| Extension | What it does |
|---|---|
| [`background-jobs`](../extensions/background-jobs) | `background_job`. Slow builds and tests move off the current turn; completion arrives as a message, without polling. Unix process groups, private 8 MiB logs, 30-day retention. |
| [`btw`](../extensions/btw) | `/btw <question>` sends the latest main-session request plus a side question. No tools, no history mutation, 90-second deadline, separate cost status. |
| [`exa`](../extensions/exa) | Registers Exa web search with the built-in MCP client. Pi connects at startup and exposes the tool through `tool_search`. Inspect it with `/mcp`. An `exa` entry in `mcp.json` takes precedence. |
| [`usage`](../extensions/usage) | `/usage`: Session, History, Cache and Context (keys 1–4). `/context` and `/cache` open their tabs directly. `/cache warming` controls idle warming (30 min, $0.05 budget, $0.005 minimum expected savings by default). |
| [`notify`](../extensions/notify) | OSC 99 in Kitty, OSC 777 elsewhere. Fires when the agent is ready, not after every low-level retry. |
| [`solo`](../extensions/solo) | Selects Bash and Tool Search with stock interactive settings. Keeps `task`, `delegate` and `orchestrate` disabled in interactive sessions, including nested calls. Does not replace the editor or change SDK sessions. |

### Context and recovery

| Extension | What it does |
|---|---|
| [`output`](../extensions/output) | Adds the beginning of long Bash output to the tail. Large source dumps can show a shorter preview with a path to the full result. Labels aborted/timed-out bash and codemode output as partial, preserving the streamed text and exit code 130/124. |
| [`memory`](../extensions/memory) | Claude-compatible Markdown memory with `MEMORY.md` index, project/global scopes, automatic capture and local keyword retrieval. |

---

## Commands

| Command | Extension | Purpose |
|---|---|---|
| `/jobs` | background-jobs | List jobs; choose one to stop. |
| `/output show <id>` | output | Open a recent unfiltered result. |
| `/btw <question> \| cancel` | btw | Ask a side question, or cancel the active one. |
| `/memory [add \| rule \| history \| search \| forget \| clear \| list \| auto]` | memory | Manage notes, conditional rules and automatic capture. |
| `/output [status \| on \| off]` | output | Check or change local filtering. |
| `/cache [clear]` | usage | Open Cache or clear this session’s cache history. |
| `/cache warming [status \| on \| off]` | usage | Cache-warming policy and budget. |
| `/usage [session \| history \| cache \| context]` | usage | Switch tabs with `1`–`4`, Tab or the left and right arrows. |
| `/usage history [today \| week \| month \| all]` | usage | Defaults to today. Use `[` and `]` to change the period, or open a period directly, e.g. `/usage week`. |
| `/notify [on \| off \| status]` | notify | Terminal notifications. |
| `/context` | usage | Open Context: current prompt, active tools and skills. |

---

## Configuration

### Startup tools

With stock settings, `solo` changes the interactive startup selection from `read`, `bash`, `edit` and `write` to `bash` and `tool_search` (if available). It preserves other extensions’ tools and does not edit your settings. An explicit `defaultTools` list, `--tools` or CodeMode Only takes precedence. Print, RPC and JSON modes keep their own selection. Disable `solo` and start a fresh session to restore Pi defaults. MCP servers can still activate discovery tools according to their exposure.

To keep the four standard tools and add CodeMode and tool discovery, set this in `~/.pi/agent/settings.json`:

```json
{ "defaultTools": ["+codemode", "+tool_search"] }
```

Start a new session. Pi can retain the previous tools when you resume a session or run `/reload`.

On Unix, Pi-core registers `background_job` as a deferred tool. Its schema stays out of the initial request. `tool_search` can load it for the next request. CodeMode scripts can call it without a search. Deferral does not restrict permissions.

Keep `+tool_search` if you want to discover deferred MCP tools without writing a CodeMode script. To declare the job tool at startup, add `+background_job` to `defaultTools`. Use `--exclude-tools` to prevent registration. `/jobs` does not require a tool search. [Original output recovery](#output-filtering) uses a separate trigger.

With filtering enabled, a successful direct `background_job` start returns the job name and log path, plus any non-interactive warning. Use `status` with the name for the full record and log tail. CodeMode calls, errors, status, stop and exit messages retain their original format. `/usage` counts the bytes removed under **Background jobs**.

### Local settings

Filtering and memory retrieval do not call a second model. `/output off` and `/output on` save `output` as a boolean in `~/.pi/agent/pi-core.json`. Without an explicit setting, filtering is on unless the old `classifier.json` selected `off` or `shadow` for output. Pi-core never rewrites the old file.

### Memory and retrieval

- Auto-memory is on by default. Say “No, use pnpm instead of npm” or “Для проверки Go теперь используй make test” in chat. After the turn settles, Pi derives the topic locally and saves a project version. A later correction with the same topic replaces the active value. No IDs, approval or additional model calls are needed for these patterns. The package-manager topic also matches common dependency installation prompts.
- This is a conservative English/Russian pattern matcher, not semantic merging. Short explicit conventions without a recognized topic can become ordinary notes. Other ambiguous statements are skipped. Questions, temporary exceptions, multi-line input, detected secrets, aborted turns and dismissed question forms are excluded from this capture. Existing notes are not merged. Use `/memory auto off` for the session or `PI_MEMORY_AUTO=0` to disable this hook. Recall remains active.

- Use `/memory rule When packaging the desktop app => Include the offline dictionary` to save a project rule. The condition (up to 240 characters) is stored in Markdown front matter and the lesson in the body. Ordinary notes need no migration. Manual search covers both fields.
- If exactly one versioned topic matches all its significant words in the prompt, Pi uses that active lesson locally. Otherwise normal recall applies. Use specific topics. This matches words, not intent or negation. `/memory history package manager` shows current and previous versions.
- Automatic recall ranks whole-word matches by overlap, then description and tag hits, then recency. A single exact conditional rule needs at least two matching terms, no competing strong ordinary note and a compatible phase and polarity. Otherwise Pi uses ordinary notes. Pi injects up to five notes within 4,000 characters.

For one-time maintenance, run the following commands from the target project. Replace `/path/to/pi-core` with the checkout path. The preview suggests conditional rules without writing notes. The import copies Claude Code notes into project memory.

```sh
node /path/to/pi-core/scripts/memory.ts migrate-preview
node /path/to/pi-core/scripts/memory.ts import-claude
```

### Usage and cache

The usage totals still include recorded costs from historical delegated sessions.

The session view also shows **Context economics** for the active branch. It lists SDK cost estimates for fresh input, cache reads, cache writes and output. Output counts group successful assistant responses by whether they contain tool calls. Each count covers the whole response, including reported reasoning, not just tool arguments. Missing prices appear as unknown or `+ ?`. A provider total can differ from the SDK breakdown. Compaction costs and the first successful requests after compaction are subsets, not extra charges. The latter include the uncached input token count. Consecutive compactions can share one follow-up request. The five largest tool families are ranked by recorded UTF-8 text bytes, not by provider tokens. This excludes images, tool metadata and nested results not recorded as separate messages. No raw commands or tool text are added to the usage cache.

**Smart Resume** is observation only. The session tab groups pauses from the previous assistant completion to the next user message: 5 to under 15 minutes, 15 to 60 minutes, and over 60 minutes. The first successful response on the same model supplies the weighted cache hit and fresh input (input plus cache writes). The share uses all successful assistant fresh input on this branch. A model change, compaction, branch summary, error or cancellation breaks the comparison. A cold observation requires at least 4,000 prompt tokens, a hit below 50% and a drop of at least 35 percentage points. Missing counters appear as unknown. These measurements do not establish cache expiry. They never trigger a request, compaction or history edit.

After compaction, `/cache` shows whether system instructions, tool declarations, settings, model or conversation history changed at the first successful turn. The comparison uses in-memory fingerprints of the main requests. It includes embedded system and developer instructions and tool declarations. A matching fingerprint does not guarantee a cache hit. The latest comparison remains visible beyond the ten recent turns until it leaves the 2,000-turn window or you clear the report.

### Reading large files

With the default Bash profile, use `rg -n` to locate a symbol and `sed -n '40,80p' file.ts` to inspect the relevant lines. Large source dumps from `cat` can become previews. The native `read` rules below apply only when that tool is enabled.

With `bash` active and no hidden tools, Pi-core shortens the default Pi prompt. Without `read`, it directs the model to load matching skills through `bash` with `cat --` and a shell-quoted absolute path. CodeMode Only retains the compact prompt when it exposes all four standard tools indirectly. In CodeMode Only, Responses requests also use shorter built-in descriptions and TypeScript declarations without parameter comments. Rules for hidden tools appear once, alongside their declarations. On Responses, it also shortens the stock descriptions of `codemode` and `tool_search` when present, without changing their grammar, parameters or availability. For simple outputs the prompt asks the model to validate the content before writing instead of rereading it just to confirm the write. Pi still runs each read. In hybrid mode, the model can choose between CodeMode and direct tools. Pi-core adds no preference for CodeMode. Custom prompts, project instructions, skills, memory and extension rules remain in place.

For the same stock prompt, Pi-core renders the visible skill catalog as one JSON array per line: name, full description and absolute file path. It preserves order and leaves the SDK registry, manual-only skills, slash commands, skill files and custom skills sections alone.

With filtering enabled, an unbounded top-level `read` of supported source, data and log files returns a preview when the native text result reaches 16 KiB. It shows up to 80 complete lines within 4,096 UTF-16 code units. Use the suggested offset to continue or `offset=1` for the native first page. Explicit ranges, single oversized first lines, documentation and skill directories bypass the preview. `/output off` restores native reads.

When a direct, unpaged `read` repeats within one user turn, Pi still reads the file. If the preceding full result for that path remains visible, Pi can send an unchanged notice or one small diff. Both reads must have at least 2,000 bytes. Use `offset=1` to request the native result. Previews, skills, documentation and nested reads bypass this rule. Pi keeps the full results in the session journal. A new turn or compaction resets eligibility. The session tab in `/usage` counts each reduction once, not once per request.

Find an exact declaration first (for example, `rg -n -A 9 '^func QuotaRemaining\(' quota.go`), then use `read` with an offset and limit. For Go references, run `gopls references file.go:line:column` if installed. Pi-core no longer starts language servers.

### Output filtering

`/usage` shows UTF-8 bytes removed by local filters in this process for the current session, by category (up to 64 sessions). It counts only applied reductions, including the space used by recovery notices. For spooled source previews the baseline is Pi’s native tail, not the full file. Retrievals do not reverse these counters. The separate **Unfiltered Bash** list counts complete direct results of at least 4 KiB that had no applicable filter. It groups calls by a fixed list of command families or `other`. These counters contain no paths, command arguments or output text. They do not measure provider tokens or billing savings.

`/output status` shows top-level text bytes at the filter, by tool and session. Counts include errors and original retrievals, not images or nested calls. The token estimate divides UTF-16 code units by four. It is not a provider token count or a billing estimate. Bash previews exclude the recovery notice; applied totals include it. The last 64 sessions are held in memory. The repeat hash counter is shadow-only: within one agent turn it compares hashes of identical unpaginated reads and searches of at least 2,000 bytes. A separate shadow counter matches nonblank lines by path, one-based position and content, including paginated reads (up to 8,192 hashes per turn). Line overlap excludes line separators and may overlap the repeat counter. Neither metric reduces the totals. The counters do not control repeated reads.

For `grep`, the filter can group adjacent matches by file before they enter the conversation. It keeps every line number and the exact matched text. It skips context lines, explicit limits, ambiguous paths and truncated output. `/output off` disables grouping.

`/cache` shows new input, cache reads and cache writes separately. The coverage count excludes turns with missing or invalid input counters. It compares fingerprints of successive provider requests. A changed prefix, model, tools or settings can explain a drop in cache reuse but does not prove a cache miss. The diagnostic retains hashes, not prompts.

Local filters leave ambiguous results untouched. These rules apply by default:

- **Tables:** A plain `cat file.json` or simple `kubectl get pods -o json` can display a compact JSON array or an `items` list as a table. Pi preserves the wrapper, row order and all fields. Common values appear once. Irregular nested values stay in JSON cells. The filter checks that it can reconstruct the records. It skips noncanonical JSON, including duplicate keys and numbers that change on conversion.
- **Kubernetes and GitLab:** For simple `kubectl get`, `glab api` and JSON-formatted `glab mr view` or `glab mr list` results, the filter can remove JSON spacing outside strings before trying Tables. If a table is unsafe, spacing alone can still be removed without rewriting any literals. Aligned ASCII `kubectl get` columns can show common values once. Misaligned rows bypass the column filter. These previews require savings of at least 512 bytes and 20%.
- **Repeated blocks:** For simple `kubectl logs`, `kubectl describe` and `glab ci trace`, a count can replace identical adjacent blocks of 1–16 lines. Recognized diagnostics and timestamps split runs. The filter expands the counts to verify the text and requires savings of at least 512 bytes and 20%.
- **Ranges (opt-in):** End a simple `git diff`, `glab mr diff 42` or `cat file.patch` command with ` # ranges`. Pi can group four or more consecutive generated files if only an incrementing integer changes. It expands the template locally to check the original text. Other blocks stay visible. Both Tables and Ranges require savings of at least 512 bytes and 20% before the recovery notice.
- **Go JSON:** A complete direct `go test -json` stream can show package totals instead of routine test events. Failures, skips and nonroutine output stay visible. Incomplete streams, unknown events and inconsistent exit codes bypass the summary. It must save at least 512 characters before the notice.

These filters only change the displayed text of complete direct Bash results. Use ` # raw` at the end of the command to bypass them. The original remains available through `/output show`. When Pi truncates a long log, the preview can also show up to six numbered diagnostics from the omitted middle. It scans at most the first MiB and 100,000 lines. This sample cannot rule out other errors. Check the full output path for the rest.

Other local filters:

- When the only eligible groups are identical consecutive lines or increasing percentage updates, Pi keeps the endpoints and counts the omitted lines. It preserves protected diagnostics.
- Plain `git status -s` and `git status --short` group adjacent paths under `Dir:` headings. Each row retains both Git status columns and the basename in order. Unsupported records (including conflicts, quoted paths and renames) or savings below 512 characters leave the whole result intact. These commands never fall back to omitting entries.
- If build steps are the only eligible category, Pi groups recognized compilation lines locally. Warnings and other unmatched lines stay visible.
- For a direct `go test -v` command that exits with code 1, Pi can replace consecutive pairs of matching `RUN` and `PASS` lines with a count. Only silent, top-level tests qualify. The complete result must contain a failed test and a `FAIL` line. The preview must save at least 512 characters before the recovery notice. It preserves diagnostics, the exit code and the structured result. Use `/output show` or `output_read` to inspect the original. Pipelines, nested calls and truncated results bypass this rule.
- When passing tests are the only eligible category, a complete list of successful Go package results or a Node spec summary with all tests passing can be shortened locally. The first and last results, counts, diagnostics and summary remain visible.
- Simple `rg -n` searches can group paths under `File:` and `Dir:` headings. With `-C N`, matches keep `N:` and context lines keep `N-`, where N is the line number. `rg --files` can group directory prefixes. A separate Bash rule can factor identical path prefixes out of consecutive numbered lines in batches with numbered `rg` or `grep`, including searches after `cd`. It marks exactly how many lines share each prefix and leaves neighboring output untouched. Neither rule executes or rewrites any command. Both verify exact reconstruction, require at least 2,000 UTF-16 code units and 512 saved before the recovery notice, and skip truncated results.
- In direct batches separated by `&&`, semicolons or newlines, Pi can combine search groups and aligned `kubectl get` tables. The table keeps its original header for column order and spacing. Neighboring output stays in place. The combined preview requires at least 512 bytes saved before the recovery notice and at most 128 KiB of input. The table rule rejects pipelines and shell expansion. The separate numbered-prefix rule can still shorten literal matches in a pipeline if it can reconstruct the entire result. Append ` # raw` to bypass filtering.
- For a single `cat file.log` (optionally `cat -- file.log`), Pi can shorten runs of at least 16 records with a common prefix and distinct trailing hex IDs or UUIDs. An optional sequence number must increase by one. The preview keeps endpoints, original line ranges and unmatched lines. It requires a complete result of at least 16,384 UTF-16 code units and savings of at least 1,024 before the notice. Recover individual IDs with `output_read` or inspect the original with `/output show`. Use `/output off` when all IDs must be visible.
- Plain `cat` commands for large source files (including simple sequences with `rg`, `ls` or `pwd`) can show the first 80 and last 40 lines instead. The preview needs at least 16,384 UTF-16 code units and compact endpoints. For complete results use `/output show`; for output already truncated by Pi, use the full output path in the notice. This second preview happens before the byte meter. Nested tool calls, failed commands and pipelines bypass source previews.

CodeMode scripts receive the original tool data. If a script returns the exact text or JSON result of one successful, untruncated Bash call, the same local filters can shorten the final output: short Git status, `rg` matches, logs, source previews, passing tests, builds, repeats, progress, JSON tables, Kubernetes and GitLab results, and recognized sections of a compound Bash command. The SDK JSON envelope keeps its metadata. Scripts with multiple tool calls, transformed results, errors and unsupported categories pass through. `/usage` counts these savings under `CodeMode`. `/output show` recovers the original Bash output.

Before returning a shorter Bash result, the filter checks recognized diagnostics, codes, versions and lint locations. This is a heuristic, not a guarantee of equivalent meaning. Grouped grep results must reconstruct the original exactly. Failed checks keep the original text.

After the first successful Bash reduction, Pi activates `output_read` for this session if allowed. It is model-only, not callable from nested tools. The model can call `output_read` with the Bash result ID, a one-based `start` and `limit` (default 40, maximum 100), or a case-sensitive literal `search`. Each page is at most 12 KiB. Follow the returned line and column to continue. Bash must still be active (and CodeMode for script results), and the matching result must remain visible in the current branch after context edits and compaction. The tool does not rerun commands. Retrieved text becomes part of the conversation; expiring the in-memory original does not erase it from chat history.

### Release processed Bash results

Automatic activation is on by default and adds no tools at startup. When an eligible Bash result arrives, Pi Core checks Pi's current context estimate. At **20% or more** of the model's context window (54,400 tokens for a 272,000-token window), it enables `output_read` and `output_release` together if the profile permits them. Unknown usage does not trigger activation. Earlier results are not tagged retroactively. Once active, the tools stay available even if usage drops below 20%.

Set `PI_OUTPUT_RELEASE=0` to disable automatic activation. Ordinary previews can still enable `output_read`. Explicit allowlists and exclusions still apply. To bypass the threshold, start with `pi --tools bash,tool_search,output_read,output_release`.

`output_release` requires `bash`, `output_read` and local filtering. The model can release a result **after** it has seen the full text. This differs from a preview, which saves tokens before the first request. Successful, complete, unfiltered Bash results of at least 16,384 UTF-16 code units get an ID. Nested calls, errors, truncated output and commands ending in ` # raw` do not qualify.

The model passes one to twelve IDs to `output_release`. At the end of a successful turn, Pi appends a `context_edit` for each selected result. The call stays paired with its result. The model sees a recovery pointer and the last 256 Unicode code points. The tool cannot replace user messages, instructions or assistant replies.

`output_read` can page or search the saved text without rerunning the command. The source is the session journal, not the 12-item preview cache. Recovery requires the exact release marker on the current branch; it stops when compaction or another edit removes that marker. Releasing output does **not** erase it from disk. Editing an older result can invalidate cached input after that point. Each release may also require another model request.

## Environment

Most extensions need no configuration.

| Variable | Used by | Meaning |
|---|---|---|
| `PI_CACHE_WARM_POLICY=0` | usage | Disable idle warming entirely. |
| `PI_CACHE_WARM_IDLE_MINUTES` | usage | Idle window in minutes (default `30`, floor `1`). |
| `PI_CACHE_WARM_IDLE_BUDGET` | usage | Maximum spend per idle window (default `0.05`). |
| `PI_CACHE_WARM_MIN_SAVINGS` | usage | Minimum expected saving (default `0.005`). |
| `PI_MEMORY_DIR` | memory | Override the memory root. |
| `PI_MEMORY_AUTO=0` | memory | Disable auto-memory. |
| `PI_NOTIFY=0` | notify | Disable notifications. |

### Cache warming model override

`cacheWarming: "idle"` and a model with a declared prompt cache are required. A typical DeepSeek override in `~/.pi/agent/models.json`:

```json
{
  "providers": {
    "deepseek": {
      "modelOverrides": {
        "deepseek-flash": {
          "promptCache": { "short": 300 }
        }
      }
    }
  }
}
```

---

## Local checkout

For development, use a local path so edits are picked up by `/reload`:

```sh
git clone https://github.com/danilrwx/pi-core.git
cd pi-core
npm ci --ignore-scripts
pi install "$PWD"
```

The default manifest loads 8 extensions. See [startup tools](#startup-tools) for the initial selection and optional tools. Memory uses commands rather than model tools.

> **Requirements:** pi `>= 1.10.0`, Node `>= 22.19.0`, and a Unix host for background jobs.

---

## Repository layout

```text
pi-core/
├── extensions/
│   ├── solo/                interactive tool selection and compact prompts
│   ├── exa/                 deferred web search via MCP
│   ├── output/              local filters and original results
│   ├── background-jobs/     background commands and exit notifications
│   ├── btw/                 side questions
│   ├── notify/              terminal notifications
│   ├── memory/              Claude-format memory and local recall
│   └── usage/               token, cache and context views
├── licenses/                third-party license texts
├── scripts/third-party.mjs  offline lock verification
├── test/                    Node test runner suites
├── third-party.lock.json    SHA-256 inventory of vendored files
├── vendor/                  pinned Bash grammar
├── THIRD_PARTY.md           provenance and upstream commits
└── package.json
```

---

## Testing

From the checkout, after `npm ci --ignore-scripts`:

```sh
npm run test:agent-features
npm run typecheck:agent-features
npm run third-party:check
```

These checks do not require live model calls.

## Limits and non-goals

- These extensions run with **your user privileges**. They are not an OS sandbox.
- Background jobs check the shell command before starting. This check is not a sandbox. Jobs belong to the Pi process. They survive `/reload`, but not quitting pi. Use systemd or tmux for daemons.
- Native `edit` checks the target text, not the entire file version. Native `write` can overwrite concurrent changes. Use version control for recovery.
- `/usage` uses persisted chat usage and process-local filter counters. It does not invent subscription limits, and it does not include unrecorded tool costs.
- The chat model receives selected notes. Do not store secrets in memory.

---

## Third-party code

Vendored code and WASM grammars are listed in [`THIRD_PARTY.md`](../THIRD_PARTY.md), with exact upstream commits and license files in [`licenses/`](../licenses). [`third-party.lock.json`](../third-party.lock.json) records the SHA-256 of every vendored file and license.

Verify the inventory offline:

```sh
npm run third-party:check
```

The check rejects a changed vendored file, a missing license, and any unlisted file under `vendor/` or `licenses/`. After an intentional upstream refresh, update the copied files and run:

```sh
npm run third-party:lock
```

`lock` only refreshes hashes for files already declared in the lock; it does not fetch upstream and does not silently add new files. This repository does not include an automatic upstream updater.
