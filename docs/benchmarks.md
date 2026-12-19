# Archive: local filters vs. a second model

> [!NOTE]
> This experiment used an older development version. pi-core no longer includes the Jev classifier. For the current setup, see [Vanilla Pi vs. pi-core](../README.md#benchmarks).

[Session data (CSV)](benchmarks.csv) · [Six tool profiles](tool-profiles.md) · [Current filters](reference.md#output-filtering)

**Local used 13,514 tokens per accepted task, versus 27,032 for Vanilla Pi.** Three large scenarios accounted for most of the difference. Without them, Local used 25.5% fewer tokens but cost slightly more at the estimated API rates.

![Tokens per accepted task across all 29 trials and the 23-trial subset](benchmarks.svg)

## What ran

We ran 15 scenarios twice in each configuration on OpenAI GPT-6 Astra with low reasoning effort. Every session had `codemode` and `tool_search`. We used the same inputs without MCP servers, project context files or prompt templates.

- **Vanilla:** Pi without pi-core.
- **Local:** pi-core filtered output and retrieved notes locally. This version predates [explicit local mode](https://github.com/danilrwx/pi-core/commit/8e697fb2490e2254e7716907a95cc4e82a76b9d3). We disabled memory classification and pointed output classification at an unavailable provider. We observed no Jev requests.
- **Hybrid:** the same version could ask Flant Jev to resolve ambiguous results. Only the mixed log and two note-selection scenarios triggered Jev. Differences on other tasks do not measure Jev’s effect.

The 90 task attempts used **96 sessions**. Each save-and-recall task used two sessions with a shared project directory and a fallback notes file. Each Git review used one session with ten user messages.

One Hybrid request lost its connection. The task passed, but usage was missing. We excluded that mixed-log repeat from all three configurations, leaving **29 matched attempts per configuration**. Initial authentication failures produced no sessions.

## Matched results

| Metric | Vanilla | Local | Hybrid |
|---|---:|---:|---:|
| Accepted tasks | 29/29 | 29/29 | 29/29 |
| New input | 112,830 | 75,473 | 68,262 |
| Cached input | 658,096 | 302,554 | 342,000 |
| Output | 12,995 | 13,868 | 14,034 |
| Jev tokens | 0 | 0 | 3,653 |
| Total tokens | 783,921 | 391,895 | 427,949 |
| Astra requests | 160 | 157 | 164 |
| Jev responses | 0 | 0 | 5 |
| Cumulative seconds | 666 | 722 | 768 |
| Estimated cost | $2.436 | $1.751 | $1.726 |
| Tokens per accepted task | 27,032 | 13,514 | 14,757 |

## Tokens by scenario

Totals include both repeats except for the mixed log. A positive change means Local used **more** tokens.

| Scenario | Vanilla | Local | Hybrid | Local vs. Vanilla |
|---|---:|---:|---:|---:|
| pflag: empty IP | 42,245 | 45,595 | 38,601 | +7.9% |
| pflag: stable map order | 58,389 | 47,009 | 81,863 | -19.5% |
| Select two skills | 15,776 | 12,808 | 15,304 | -18.8% |
| Review a patch | 11,829 | 7,952 | 7,923 | -32.8% |
| Mixed build log | 4,988 | 3,734 | 4,219 | -25.1% |
| Find the current note | 10,946 | 2,440 | 4,010 | -77.7% |
| Go: concurrent snapshots | 41,807 | 28,423 | 27,388 | -32.0% |
| Conflicting notes | 11,188 | 7,760 | 9,040 | -30.6% |
| Go: CSV recovery | 54,876 | 42,638 | 50,100 | -22.3% |
| Kubernetes events | 27,938 | 21,604 | 16,387 | -22.7% |
| Large Go source | 182,338 | 37,797 | 39,075 | -79.3% |
| Forced cat of transport.go | 99,525 | 15,482 | 15,476 | -84.4% |
| CI log | 22,685 | 8,753 | 8,818 | -61.4% |
| Save and recall a note | 10,540 | 4,546 | 4,546 | -56.9% |
| Ten-turn Git review | 188,851 | 105,354 | 105,199 | -44.2% |

## Sensitivity to large inputs

After the experiment, we removed both repeats of three scenarios: the large Go source, the forced file dump and the ten-turn Git review. The remaining 23 trials do not represent typical traffic.

| Subset metric | Vanilla | Local | Hybrid |
|---|---:|---:|---:|
| Total tokens | 313,207 | 233,262 | 268,199 |
| Tokens per accepted task | 13,618 | 10,142 | 11,661 |
| Estimated cost | $1.222 | $1.249 | $1.246 |
| Cumulative seconds | 466 | 508 | 552 |

Cached input counts toward token volume but costs less per token. That explains why fewer tokens did not guarantee lower cost. Two repeats cannot establish a stable difference in speed, cost or quality.

## What counted as a pass

- **Go repairs:** all 30 patches passed independent race tests. Each new regression test failed on the original code. We ran `go test -race -count=1 ./...`. For two defects in pflag v1.0.5, fixed in v1.0.10, we added `-vet=off` because both versions had an unrelated vet warning.
- **Reviews:** the short review had to name both files. The ten-turn review had to return the expected path, action and counts without changing staged content or working files. We did not grade every observation.
- **Diagnostics and retrieval:** checks compared expected contents, IDs, commands or answers. The skill task required both paths. Conflicting notes required an explicit unknown answer. The Kubernetes task used recorded data, not a live cluster.

## Recalculate the numbers

The [CSV](benchmarks.csv) contains one row per completed session. It supports recalculation, not replay. It excludes prompts, credentials, source files and model responses.

1. Keep rows with `matched=1`. Blank fields indicate missing measurements, not zero.
2. Group by configuration, scenario and repeat. Sum both sessions for a memory pair. A task passes only if every session in its group passes.
3. Sum `total_tokens` across matched attempts. It includes new input, cached input, output and Jev tokens. Divide by the number of accepted tasks before rounding.
4. Sum `estimated_usd` for estimated Astra costs and reported Jev charges. Astra ran on a subscription. These figures are not an invoice. The `seconds` column measures cumulative session time, not wall-clock time.
