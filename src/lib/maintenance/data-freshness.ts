/**
 * Watches the publish path, not the crawl.
 *
 * Both of the longest outages this repo has had were green workflows plus a
 * number that never moved: sync PRs #48 and #49 sat open for 154 days while
 * `crawl-stations` succeeded daily, and PR #175 sat open after one transient
 * GraphQL error skipped its auto-merge call. Every existing alert fires when a
 * job *fails*; nothing noticed that the data on `main` had stopped changing.
 *
 * These functions answer one question — "has anything stopped publishing?" —
 * and return human-readable causes. An empty list is healthy. They are pure so
 * the thin script in `scripts/check-data-freshness.ts` stays testable;
 * `vitest.config.ts` only collects tests under `src/`, and `tsconfig.json`
 * excludes `scripts/`.
 *
 * M5 of docs/plans/2026-11-13-upstream-drift-resilience.md. It reads `main`,
 * not the live site: a merge that lands and never deploys is invisible to it.
 */

/** Branch prefix the sync workflows push to. Phase 2 adds `review/`. */
const AUTOMATION_BRANCH_PREFIX = 'automation/';

const DAY_MS = 86_400_000;

/**
 * Measured, not guessed: the 13 automation PRs among the 100 most recently
 * created merged PRs were each open 15 minutes at most, both data files commit
 * daily when healthy, and every gap over 3 days in six months of history was a
 * real stall. Scheduled runs in this repo start 4.5-8 h after their cron time,
 * so this cannot usefully go below about a day.
 */
export const DEFAULT_FRESHNESS_THRESHOLD_DAYS = 3;

export interface OpenPullRequest {
  readonly number: number;
  readonly headRefName: string;
  readonly createdAt: string;
}

export interface DataFreshnessInput {
  readonly now: Date;
  readonly thresholdDays: number;
  readonly openPullRequests: readonly OpenPullRequest[];
  readonly energyLastSyncedAt: string | null | undefined;
  readonly stationLastUpdatedAt: string | null | undefined;
}

/** Whole days between `since` and `now`, or null if `since` is not a date. */
function ageDays(now: Date, since: string): number | null {
  const at = Date.parse(since);
  if (Number.isNaN(at)) return null;
  return (now.getTime() - at) / DAY_MS;
}

/**
 * A timestamp that is absent or unreadable is a cause in its own right. The
 * alternative — treating it as fresh — is how a stall stays quiet, which is
 * the failure this whole mechanism exists to catch.
 */
function timestampCause(
  value: string | null | undefined,
  { now, thresholdDays }: Pick<DataFreshnessInput, 'now' | 'thresholdDays'>,
  label: string,
  field: string,
  verb: string,
): string | null {
  if (!value) return `${label} have no ${field} timestamp`;
  const age = ageDays(now, value);
  if (age === null) return `${label} ${field} is not a date: ${JSON.stringify(value)}`;
  if (age <= thresholdDays) return null;
  return `${label} ${verb} ${Math.floor(age)} days ago (${value.slice(0, 10)})`;
}

/**
 * Every reason the publish path looks stalled. Empty means healthy.
 *
 * All causes are collected rather than returning on the first: an alert that
 * names one of three stalls sends someone to fix a third of the problem.
 */
export function findDataFreshnessCauses(input: DataFreshnessInput): string[] {
  const { now, thresholdDays, openPullRequests } = input;
  const causes: string[] = [];

  for (const pr of openPullRequests) {
    if (!pr.headRefName.startsWith(AUTOMATION_BRANCH_PREFIX)) continue;
    const age = ageDays(now, pr.createdAt);
    if (age === null) {
      causes.push(
        `PR #${pr.number} ${pr.headRefName} has an unreadable createdAt ${JSON.stringify(pr.createdAt)}`,
      );
      continue;
    }
    if (age <= thresholdDays) continue;
    // Deliberately not checking auto-merge state: PR #175 had auto-merge off
    // and looked mergeable, so "is auto-merge armed" is the thing that broke,
    // not a thing to trust. Age on `main` is the observable that matters.
    causes.push(
      `PR #${pr.number} ${pr.headRefName} open ${Math.floor(age)} days (auto-merge is not checked here)`,
    );
  }

  const energy = timestampCause(
    input.energyLastSyncedAt,
    input,
    'energy prices',
    'lastSyncedAt',
    'last synced',
  );
  if (energy) causes.push(energy);

  const station = timestampCause(
    input.stationLastUpdatedAt,
    input,
    'station stats',
    'lastUpdated',
    'last updated',
  );
  if (station) causes.push(station);

  return causes;
}
