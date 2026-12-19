# Archive: local filters vs. hybrid classification

> [!NOTE]
> This experiment used an earlier development snapshot. The current package uses local filtering and recall. See the [336-session tool comparison](tool-profiles.md) for the latest results.

[Home](../README.md) · [Session data (CSV)](benchmarks.csv) · [Filter behavior](reference.md#output-filtering)

Local used **13,514 tokens per accepted task** versus **27,032** for Vanilla Pi. Large inputs account for most of the difference. Local also took 56 seconds longer across the matched runs. This comparison measures token volume, not speed or subscription charges.

![Tokens per accepted task across all 29 trials and the 23-trial subset](benchmarks.svg)

## What ran

We ran 15 scenarios twice in each configuration with OpenAI GPT-6 Astra at low reasoning effort. All three had `codemode` and `tool_search` available. The isolated Pi sessions used the same task inputs, no MCP servers, no project context files and no prompt templates.

- **Vanilla:** Pi without pi-core.
- **Local:** pi-core with local filters and memory retrieval, without classifier calls. This development snapshot predates the explicit local mode in [8e697fb](https://github.com/danilrwx/pi-core/commit/8e697fb2490e2254e7716907a95cc4e82a76b9d3). We disabled memory classification and routed output classification to an unavailable provider. Local filters stayed active. We observed no Jev requests.
- **Hybrid:** the same snapshot with Flant Jev active for ambiguous memory and output, without a preview round. Only the mixed log and two note-selection scenarios triggered Jev. Differences elsewhere reflect variation between runs, not measured effects of Jev.

Each save-and-recall trial used two independent sessions with a shared project directory and a fallback notes file. Each Git review used one session with ten user messages. This gives 96 completed sessions for 90 task attempts.

One Hybrid classifier request lost its connection. The task passed, but the provider did not return usage. We excluded repeat A of the mixed log from **all three** configurations. Initial authentication failures produced no completed sessions and are outside the dataset.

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

We also calculated a subset after the run. We removed both repeats of the large Go source, the forced file dump and the ten-turn Git review. The 23 remaining trials are not a sample of typical user traffic.

| Subset metric | Vanilla | Local | Hybrid |
|---|---:|---:|---:|
| Total tokens | 313,207 | 233,262 | 268,199 |
| Tokens per accepted task | 13,618 | 10,142 | 11,661 |
| Estimated cost | $1.222 | $1.249 | $1.246 |
| Cumulative seconds | 466 | 508 | 552 |

Local used 25.5% fewer tokens on this subset, but its estimated cost was slightly higher. Cached input counts toward token volume and has a lower unit price. Two repeats cannot establish a stable speed, cost or quality difference.

## What counted as a pass

- **Go repairs:** all 30 patches passed independent tests with the race detector. Each new regression test failed on the original code. Two tasks used defects in pflag v1.0.5 with fixes present in v1.0.10. Both versions had an unrelated vet warning, so those checks used `go test -race -count=1 -vet=off ./...`. The other projects used `go test -race -count=1 ./...`.
- **Review:** the short review had to name both affected files. The ten-turn review had to return the expected path, action and counts without changing staged content or working files. These checks do not grade every observation.
- **Diagnostics and retrieval:** checks compared expected file contents, identifiers, commands or answers. The skill task required both skill paths. Conflicting notes required an explicit unknown answer. The Kubernetes task used recorded fixture data, not a live cluster.

## Recalculate the numbers

The [CSV](benchmarks.csv) contains one row per completed session. It excludes prompts, credentials, source files and model responses. It supports recalculation, not an exact replay of the model runs.

1. Keep rows with `matched=1`. Blank fields indicate missing measurements, not zero.
2. Group by configuration, scenario and repeat. Sum both sessions for a memory pair. A task passes only if every session in its group passes.
3. Add new input, cached input, output and Jev tokens across all matched attempts. Divide by the number of accepted tasks. Use unrounded totals to compare configurations.
4. For cost, sum the SDK estimates for Astra and reported Jev charges. Astra ran on a subscription. These figures do not represent an invoice. Seconds are cumulative session times, not elapsed time for the whole experiment.
