import type { BenchCase } from './bench-types.ts';
import { operationsCases } from './operations-cases.ts';

// Reuse only the frozen question wording, never the original counts or labels.
function questions(key: string) {
  const template = operationsCases.find(row => row.key === key);
  if (!template) throw new Error(`Missing operations question: ${key}`);
  return structuredClone(template.request.questions);
}

// Long interior lines can clear the savings gate on either side of five.
// Stress rows project counts for inputs the production gates would bypass.
const output: [string, string, number, number, boolean][] = [
  ['git-status-staged-deeply-nested-assets', 'status', 7, 5, true],
  ['git-diff-overview-minified-css-replacements', 'generated', 15, 5, true],
  ['golangci-lint-repeated-long-struct-tags', 'lint', 23, 5, true],
  ['glab-ci-trace-long-passing-job-links', 'healthy', 14, 6, true],
  ['journalctl-verbose-identical-lease-renewals', 'duplicates', 10, 6, true],
  ['yarn-install-percent-before-reset', 'progress', 58, 49, true],
  ['go-test-verbose-long-table-subtests', 'tests', 104, 5, true],
  ['cmake-build-nested-c-object-paths', 'build', 8, 5, true],
  ['pnpm-build-revalidated-scoped-tarballs', 'dependencies', 68, 6, true],
  ['cargo-build-debug-workspace-fingerprints', 'diagnostics', 118, 5, true],
  ['git-status-long-new-files-before-rename', 'status', 10, 4, false],
  ['git-diff-overview-long-go-sum-deletions', 'generated', 15, 4, false],
  ['golangci-lint-four-long-gocritic-interiors', 'lint', 23, 4, false],
  ['go-test-verbose-long-benchmark-fixtures', 'tests', 104, 4, false],
  ['cargo-build-trace-long-target-directory', 'diagnostics', 118, 4, false],
  ['stress:kubectl-rollout-pending-replicas', 'healthy', 42, 0, false],
  ['stress:tail-identical-retry-notices', 'duplicates', 256, 0, false],
  ['stress:install-percent-switches-phase-at-four', 'progress', 12, 2, false],
  ['stress:ninja-piped-through-head', 'build', 32, 0, false],
  ['stress:go-mod-download-three-short-lines', 'dependencies', 3, 1, false],
];

// Pair near-capacity routine batches with counterfactual bypass conditions.
const background: [string, number, number, Record<string, number>?][] = [
  ['runner-heartbeats-one-below-cap', 39, 0],
  ['exporter-decimal-updates-one-below-cap', 0, 39],
  ['queue-drain-last-slot-progress', 39, 1],
  ['snapshot-stream-last-slot-keepalive', 1, 39],
  ['mirror-balanced-full-window', 20, 20],
  ['parallel-fetch-near-full-window', 19, 20],
  ['index-merge-two-pulses-one-percent', 2, 1],
  ['artifact-copy-one-pulse-two-percentages', 1, 2],
  ['image-build-five-keepalives', 5, 0],
  ['render-four-fractional-updates', 0, 4],
  ['runner-fatal-final-slot', 39, 0, { failures: 1 }],
  ['exporter-final-hundred-percent', 0, 39, { completions: 1 }],
  ['queue-drain-first-line-lost', 39, 1, { droppedLines: 1 }],
  ['snapshot-stream-notify-all', 1, 39, { explicitWatches: 1 }],
  ['mirror-terminated-after-full-window', 20, 20, { signals: 1 }],
  ['parallel-fetch-truncated-prompt', 19, 20, { truncatedLines: 1 }],
  ['index-merge-overwrite-confirmation', 2, 1, { inputRequests: 1 }],
  ['artifact-copy-unrecognized-footer', 1, 2, { unknownLines: 1 }],
  ['image-build-exit-after-pulses', 5, 0, { nonzeroExits: 1 }],
  ['render-deadline-before-next-frame', 0, 4, { timeouts: 1 }],
];

export const freshOperations: BenchCase[] = [
  ...output.map<BenchCase>(([id, key, lines, eligible, expected]) => ({
    id: `output:${id}`, feature: 'output', split: 'validation', key, expected,
    request: { state: { lines, eligible }, questions: questions(key) },
  })),
  ...background.map<BenchCase>(([id, heartbeats, progress, bypass]) => ({
    id: `background:${bypass ? 'stress:' : ''}${id}`, feature: 'background', split: 'validation',
    key: 'wakeup', expected: !bypass, positive: ['progress', 'ignore', 'collect'],
    request: { state: { heartbeats, progress, ...bypass }, questions: questions('wakeup') },
  })),
];
