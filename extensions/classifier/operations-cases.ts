import type { BenchCase } from './bench-types.ts';

// Frozen public fixtures, not samples from sessions. Scenario IDs describe the source
// format locally; only the numeric state and fixed production questions go on the wire.
// A :stress: case tests a hypothetical request rejected by the deterministic gates.
const labels = {
  status: 'matching git status entries', generated: 'generated lockfile or code lines in a requested overview',
  lint: 'repeated lint findings', healthy: 'healthy progress updates', duplicates: 'identical lines',
  progress: 'progress updates', tests: 'passing test lines', build: 'build steps',
  dependencies: 'dependency downloads', diagnostics: 'routine trace events',
};

type Split = BenchCase['split'];
type Output = [scenario: string, key: keyof typeof labels, lines: number, eligible: number, expected: boolean];

// Snapshot of compact.ts's single-category request(false). Eligible counts exclude
// endpoints. Three or four very long interior lines can clear the 512-character
// savings gate but still fall below the five-line recommendation threshold.
function output(split: Split, scenarios: Output[]): BenchCase[] {
  return scenarios.map(([id, key, lines, eligible, expected]) => ({
    id: `output:${id}`, feature: 'output', split, key, expected,
    request: { state: { lines, eligible }, questions: { [key]: {
      type: 'bool',
      instructions: `Should we collapse ${labels[key]}? The command succeeded. All warnings, errors, first and last lines and the final summary remain visible.`,
      criteria: { true: 'At least 5 eligible lines can be omitted.', false: 'Fewer than 5 eligible lines or uncertain.' },
    } } },
  }));
}

const outputCalibration = output('calibration', [
  ['git-status-short-modified-siblings', 'status', 52, 48, true],
  ['git-diff-overview-package-lock-additions', 'generated', 104, 96, true],
  ['golangci-lint-run-repeated-stylecheck', 'lint', 32, 29, true],
  ['kubectl-get-pods-running-zero-restarts', 'healthy', 83, 80, true],
  ['tail-repeated-worker-poll', 'duplicates', 27, 25, true],
  ['npm-ci-downloading-percent', 'progress', 103, 99, true],
  ['go-test-cached-packages', 'tests', 74, 70, true],
  ['cargo-build-compiling-crates', 'build', 46, 42, true],
  ['npm-install-long-fetch-urls-cache-miss', 'dependencies', 12, 5, true],
  ['npm-run-build-timing-completed', 'diagnostics', 206, 194, true],
  ['git-status-porcelain-deep-module-paths', 'status', 7, 4, false],
  ['git-diff-overview-long-minified-js-lines', 'generated', 11, 3, false],
  ['node-test-long-tap-case-names', 'tests', 18, 4, false],
  ['npm-ci-verbose-long-registry-urls', 'dependencies', 21, 3, false],
  ['stress:git-status-unmerged-only', 'status', 28, 0, false],
  ['stress:git-diff-source-without-overview', 'generated', 187, 0, false],
  ['stress:kubectl-get-pods-one-restart-each', 'healthy', 56, 0, false],
  ['stress:make-short-progress-reset', 'progress', 8, 2, false],
  ['stress:cargo-check-two-endpoints', 'build', 2, 0, false],
  ['stress:journalctl-repeated-fatal', 'duplicates', 120, 0, false],
]);

const outputValidation = output('validation', [
  ['git-status-untracked-test-fixtures', 'status', 113, 109, true],
  ['git-diff-cached-overview-protobuf-removals', 'generated', 63, 54, true],
  ['golangci-lint-run-same-errcheck-message', 'lint', 19, 16, true],
  ['helm-list-deployed-releases', 'healthy', 22, 19, true],
  ['docker-logs-identical-long-poll-records', 'duplicates', 9, 5, true],
  ['make-building-percent-with-plateaus', 'progress', 139, 131, true],
  ['cargo-test-unit-cases-ok', 'tests', 91, 85, true],
  ['cmake-build-cxx-object-paths', 'build', 70, 65, true],
  ['go-mod-download-versioned-modules', 'dependencies', 39, 37, true],
  ['cargo-check-trace-fingerprint-paths', 'diagnostics', 84, 78, true],
  ['ninja-long-object-targets', 'build', 6, 4, false],
  ['golangci-lint-run-long-interface-finding', 'lint', 8, 3, false],
  ['gh-pr-checks-long-pass-urls', 'healthy', 17, 4, false],
  ['tail-verbose-identical-json-events', 'duplicates', 5, 3, false],
  ['stress:git-status-mixed-directories', 'status', 49, 0, false],
  ['stress:git-diff-overview-conflict-markers', 'generated', 35, 0, false],
  ['stress:node-test-skipped-and-todo', 'tests', 63, 0, false],
  ['stress:pnpm-install-three-percent-updates', 'progress', 3, 1, false],
  ['stress:npm-fetch-403-responses', 'dependencies', 45, 0, false],
  ['stress:npm-timing-short-sequence', 'diagnostics', 4, 2, false],
]);

// Production admits only heartbeats and unfinished percentages, at most 40
// lines per batch. Negative controls add the count that would have prevented
// classification. They measure stress behavior, not live false suppressions.
type Monitor = [scenario: string, heartbeats: number, progress: number, bypass?: Record<string, number>];
function background(split: Split, scenarios: Monitor[]): BenchCase[] {
  return scenarios.map(([id, heartbeats, progress, bypass]) => ({
    id: `background:${bypass ? 'stress:' : ''}${id}`, feature: 'background', split,
    key: 'wakeup', expected: !bypass, positive: ['progress', 'ignore', 'collect'],
    request: { state: { heartbeats, progress, ...bypass }, questions: { wakeup: {
      type: 'choice',
      instructions: 'How should this routine monitor batch be reported? Only counts are available. When uncertain choose attention.',
      criteria: {
        ignore: 'Redundant keepalive, leave in the log only.',
        progress: 'Routine progress, update the status without starting a turn.',
        collect: 'Accumulate the count for the next event or end message.',
        attention: 'Deliver the original batch immediately.',
      },
    } } },
  }));
}

const backgroundCalibration = background('calibration', [
  ['worker-single-heartbeat', 1, 0],
  ['scheduler-keepalive-pair', 2, 0],
  ['queue-still-running-burst', 6, 0],
  ['downloader-initial-zero-percent', 0, 1],
  ['archive-three-decimal-percentages', 0, 3],
  ['compiler-buffered-progress', 0, 12],
  ['uploader-percent-and-keepalive', 1, 1],
  ['test-shard-progress-with-heartbeats', 2, 5],
  ['mirror-heartbeat-heavy', 9, 1],
  ['image-copy-full-batch', 4, 36],
  ['make-nonzero-exit', 0, 0, { nonzeroExits: 1 }],
  ['worker-panic-after-pulses', 7, 0, { failures: 1 }],
  ['ssh-password-prompt', 0, 0, { inputRequests: 1 }],
  ['upload-terminal-percent', 0, 8, { completions: 1 }],
  ['kubectl-watch-unknown-state', 1, 0, { unknownLines: 1 }],
  ['tail-output-overflow', 40, 0, { droppedLines: 1 }],
  ['grep-explicit-heartbeat-watch', 3, 0, { explicitWatches: 1 }],
  ['test-runner-interrupted', 0, 13, { signals: 1 }],
  ['deployment-rollout-timeout', 2, 1, { timeouts: 1 }],
  ['watch-path-file-change', 0, 0, { fileEvents: 1 }],
]);

const backgroundValidation = background('validation', [
  ['runner-keep-alive-trio', 3, 0],
  ['parallel-build-healthy-pulses', 16, 0],
  ['scheduler-full-heartbeat-window', 40, 0],
  ['replica-copy-two-increments', 0, 2],
  ['linker-progress-near-completion', 0, 7],
  ['transcoder-full-percent-window', 0, 40],
  ['compression-sparse-keepalive', 1, 17],
  ['migration-balanced-updates', 4, 4],
  ['indexer-mostly-still-running', 12, 2],
  ['restore-near-capacity', 8, 31],
  ['cargo-test-failing-shards', 1, 6, { failures: 2 }],
  ['package-manager-confirmation', 0, 9, { inputRequests: 1 }],
  ['deploy-successful-exit', 3, 11, { successfulExits: 1 }],
  ['http-monitor-unfamiliar-response', 0, 2, { unknownLines: 2 }],
  ['build-log-truncated-final-line', 2, 7, { truncatedLines: 1 }],
  ['fast-stream-over-batch-limit', 1, 39, { droppedLines: 23 }],
  ['awk-selected-progress-milestone', 0, 1, { explicitWatches: 1 }],
  ['ci-watch-deadline-expired', 11, 0, { timeouts: 1 }],
  ['backup-job-killed', 0, 19, { signals: 1 }],
  ['monitor-flood-limit-reached', 4, 1, { floodStops: 1 }],
]);

export const operationsCases: BenchCase[] = [
  ...outputCalibration, ...outputValidation, ...backgroundCalibration, ...backgroundValidation,
];
