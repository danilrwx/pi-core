# External evidence

On Node.js 22.19+, `observations.ts` exports `admitted(check, policy)` and async `observe(state, check, policy, external_id, fetchImpl = globalThis.fetch)`. The latter returns the execution identity, `check_id`, `environment_ref`, `expected`, `outcome`, `observed` and `source_ref`. `state.deadline` is Unix time in seconds. Expired results are `unknown`.

`sources.ts` reads one already bound external ID. Its async `observe(check, key, policy, timeout, fetchImpl)` returns `[outcome, observed, source_ref]`. The caller owns authorization of the check ID, intent persistence, ID allocation and retry handling. The external adapters never start a job, run a migration, request approval or perform cleanup.

Use a trusted policy per check, outside the candidate's control. Each policy must match `source`, `environment_ref` and `expected` on the check. `expected` identifies the agreed invariant, not code to execute. The trusted operator must map it to the adapter's semantics below. For GitLab, stand and human checks, the source reference hashes the bound key, not the receipt contents. JUnit references contain the external ID. Observations contain only fixed statuses, decisions or condition results. Invalid, stale, unavailable and unverifiable evidence yields `unknown`. The adapter omits raw errors, tokens, logs and reviewer comments.

## GitLab

Example policy:

```json
{"source":"ci","environment_ref":"staging","expected":"unit tests succeed","project":"group/repo","job":"unit","base_url":"https://gitlab.example","token_env":"FLOW_GITLAB_TOKEN"}
```

Pin `project` and `job` on the check too. Use an HTTPS origin without a path and a read-only token scoped to the intended project. The adapter issues one GET to `/api/v4/projects/<encoded project>/jobs/<decimal external_id>` with an abort signal based on the remaining time in seconds. It does not follow redirects. The endpoint specifies the project path. Numeric projects additionally require the matching `pipeline.project_id`. The job ID, name and commit must match. The adapter rejects a different pipeline SHA. Only `git:<40 lowercase hex>` candidates qualify. `success` passes. The status `failed` with `script_failure` fails. Other states, including infrastructure failures, are inconclusive. The operator must ensure that the configured job actually tests the specified environment and invariant.

## Protected receipts

The reader uses Linux `/proc/self/fd` to open a receipt relative to the verified directory. Use a distinct absolute `receipt_dir` for each trusted producer. The producer publishes `<external_id>.json` atomically, at most 256 KiB. IDs start with an ASCII letter, digit, `_` or `-` and may also contain dots thereafter (128 characters maximum). The directory and regular file must belong to root or the reader's effective UID, without group or world write access. Use modes `0700` and `0600` for same-user fixtures. The reader rejects final symlinks and multiply linked files. Keep parent directories trusted. File permissions do not authenticate a writer sharing the same UID. Isolate the candidate and agent from the producer, for example with a read-only mount of a root-managed directory. Without that boundary these are fixtures, not independent approvals.

The `key` in each receipt must match **all** fields and types. Stand and human adapters also accept `snapshot:<64 lowercase hex>` candidates. For a human check, pin `reviewer` in the check and policy. Example policy and corresponding receipt `456.json`:

```json
{"source":"human","environment_ref":"staging","expected":"release approved","reviewer":"alice","receipt_dir":"/var/lib/flow/approvals"}
```

```json
{
  "source":"human", "expected":"release approved", "reviewer":"alice", "decision":"approve",
  "key":{"run_id":"r1","contract_rev":1,"attempt":1,"candidate_ref":"git:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","check_id":"gate","environment_ref":"staging","external_id":"456"}
}
```

Only an explicit `approve` passes. `reject` fails. The producer must authenticate the responsible reviewer and show them the precise candidate and check before writing the decision.

## Migration fixture

Use `source: "stand"` with a dedicated `receipt_dir`, `expected` and `environment_ref`. Include the exact key as above, matching `source` and `expected`, and these additional receipt fields:

```json
{
  "build_ref":"git:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "before":{"guest_responds":true,"source_active":true,"target_active":false,"control_digest":"sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"},
  "after":{"guest_responds":true,"source_active":false,"target_active":true,"control_digest":"sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"},
  "ownership":{"complete":true,"source_stopped":1,"target_started":2},
  "cleanup":"complete"
}
```

The stand producer ties the deployed build to the candidate. It probes the same guest and both hosts independently before and after the migration. It hashes the control resource fields specified in the invariant. The producer also supplies sequence positions from a common ordered ownership history on both hosts. Mark it complete only for one stop and one start, with no gaps or other activations. Wall clocks on different hosts do not suffice. Missing history gives unknown. A start before the stop fails. Do not infer inactivity from a missing probe. Report cleanup only after checking it. `observed.conditions` retains individual verdicts. A missing probe, mismatched build, missing cleanup or `cleanup: "failed"` makes the overall outcome `unknown` even if another condition failed. With complete evidence and cleanup, a violated invariant fails.

## JUnit receipts

For `local:junit`, pin `scenario` on the check and in the policy. Supply a protected receipt with the exact `key`, `source`, `expected`, `completed: true`, `timed_out: false`, `exit_code` and `xml`. The XML must contain exactly one `testcase` named for the scenario, under `testsuite` or `testsuites`. `fast-xml-parser` validates and reads the report. Omit DTDs, CDATA and comments. A matching failure fails; passing requires exit code zero. Missing, skipped, errored or repeated scenarios give `unknown`. XML and log contents stay out of evidence.

Offline tests: `node --test flow/sources.test.ts` from the repository root after installing the dependencies in the repository root. The tests inject a mock fetch implementation and use temporary receipt directories.
