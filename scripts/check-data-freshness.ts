/**
 * Fails when the publish path has stalled: an automation sync PR left open, or
 * either data file on `main` no longer changing.
 *
 * Every other alert in this repo fires when a workflow *fails*. The two longest
 * outages were the opposite — green workflows, a number that never moved. See
 * M5 in docs/plans/2026-11-13-upstream-drift-resilience.md.
 *
 * The `gh` call stays in the workflow so this script has no network I/O and can
 * be driven by a test; it reads the PR list from a file or stdin.
 *
 * Run: npx tsx scripts/check-data-freshness.ts --prs=<path|-> [--out=<path>] [--threshold-days=3]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findDataFreshnessCauses,
  DEFAULT_FRESHNESS_THRESHOLD_DAYS,
  type OpenPullRequest,
} from '../src/lib/maintenance/data-freshness';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENERGY_PATH = resolve(ROOT, 'src/data/energy-prices.json');
const STATIONS_PATH = resolve(ROOT, 'src/data/station-stats.json');

function arg(argv: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

/** A file we cannot read yields `undefined`, which the checker reports as a cause. */
function readTimestamp(path: string, field: string): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>;
    const value = parsed[field];
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

function readOpenPullRequests(source: string): OpenPullRequest[] {
  // `0` is stdin, so the workflow can pipe `gh pr list` straight in.
  const raw = readFileSync(source === '-' ? 0 : source, 'utf-8');
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error('expected a JSON array of pull requests');
  }
  return parsed as OpenPullRequest[];
}

function main(): void {
  const argv = process.argv.slice(2);
  const prsSource = arg(argv, 'prs');
  if (!prsSource) {
    console.error('Missing --prs=<path|->. Pass the output of `gh pr list --state open --json number,headRefName,createdAt`.');
    process.exit(2);
  }

  const thresholdArg = arg(argv, 'threshold-days');
  const thresholdDays = thresholdArg === undefined ? DEFAULT_FRESHNESS_THRESHOLD_DAYS : Number(thresholdArg);
  if (!Number.isFinite(thresholdDays) || thresholdDays < 0) {
    console.error(`Invalid --threshold-days "${thresholdArg}". Expected a number of days >= 0.`);
    process.exit(2);
  }

  let causes: string[];
  try {
    causes = findDataFreshnessCauses({
      now: new Date(),
      thresholdDays,
      openPullRequests: readOpenPullRequests(prsSource),
      energyLastSyncedAt: readTimestamp(ENERGY_PATH, 'lastSyncedAt'),
      stationLastUpdatedAt: readTimestamp(STATIONS_PATH, 'lastUpdated'),
    });
  } catch (err) {
    // A PR list we cannot read is a cause too, not a crash with no explanation:
    // the alert step quotes whatever this writes.
    causes = [`could not read open pull requests from ${prsSource}: ${(err as Error).message}`];
  }

  const out = arg(argv, 'out');
  if (out) writeFileSync(out, causes.length ? `${causes.join('\n')}\n` : '', 'utf-8');

  if (causes.length === 0) {
    console.log(`[data-freshness] healthy: nothing older than ${thresholdDays} days.`);
    return;
  }

  console.error(`[data-freshness] STALE (threshold ${thresholdDays} days):`);
  for (const cause of causes) console.error(`  - ${cause}`);
  process.exitCode = 1;
}

main();
