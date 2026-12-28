import { describe, it, expect } from 'vitest';
import {
  findDataFreshnessCauses,
  DEFAULT_FRESHNESS_THRESHOLD_DAYS,
  type OpenPullRequest,
} from './data-freshness';

const NOW = new Date('2026-11-13T12:00:00Z');
const daysBefore = (from: Date, days: number) =>
  new Date(from.getTime() - days * 86_400_000).toISOString();

/** A healthy snapshot: no open automation PR, both files synced today. */
function healthyInput(overrides: Partial<Parameters<typeof findDataFreshnessCauses>[0]> = {}) {
  return {
    now: NOW,
    thresholdDays: DEFAULT_FRESHNESS_THRESHOLD_DAYS,
    openPullRequests: [] as readonly OpenPullRequest[],
    energyLastSyncedAt: daysBefore(NOW, 0.5),
    stationLastUpdatedAt: daysBefore(NOW, 0.5),
    ...overrides,
  };
}

const pr = (overrides: Partial<OpenPullRequest> = {}): OpenPullRequest => ({
  number: 175,
  headRefName: 'automation/energy-prices',
  createdAt: daysBefore(NOW, 0.1),
  ...overrides,
});

describe('findDataFreshnessCauses — healthy', () => {
  it('returns no causes when nothing is stale', () => {
    expect(findDataFreshnessCauses(healthyInput())).toEqual([]);
  });

  it('returns no causes for a fresh automation PR', () => {
    expect(
      findDataFreshnessCauses(healthyInput({ openPullRequests: [pr()] })),
    ).toEqual([]);
  });
});

describe('findDataFreshnessCauses — each rule alone', () => {
  it('names an open automation PR older than the threshold', () => {
    const causes = findDataFreshnessCauses(
      healthyInput({ openPullRequests: [pr({ createdAt: daysBefore(NOW, 9.1) })] }),
    );

    expect(causes).toHaveLength(1);
    expect(causes[0]).toBe(
      'PR #175 automation/energy-prices open 9 days (auto-merge is not checked here)',
    );
  });

  it('names stale energy prices with the date they were synced', () => {
    const causes = findDataFreshnessCauses(
      healthyInput({ energyLastSyncedAt: '2026-11-03T10:30:04.025Z' }),
    );

    expect(causes).toEqual(['energy prices last synced 10 days ago (2026-11-03)']);
  });

  it('names stale station stats with the date they were updated', () => {
    const causes = findDataFreshnessCauses(
      healthyInput({ stationLastUpdatedAt: '2026-05-31T01:48:44.310Z' }),
    );

    expect(causes).toEqual(['station stats last updated 166 days ago (2026-05-31)']);
  });

  it('reports every cause at once rather than stopping at the first', () => {
    const causes = findDataFreshnessCauses(
      healthyInput({
        openPullRequests: [pr({ createdAt: daysBefore(NOW, 9.1) })],
        energyLastSyncedAt: daysBefore(NOW, 10.1),
        stationLastUpdatedAt: daysBefore(NOW, 4.1),
      }),
    );

    expect(causes).toHaveLength(3);
  });

  it('names every stale automation PR, not just the first', () => {
    const causes = findDataFreshnessCauses(
      healthyInput({
        openPullRequests: [
          pr({ number: 48, headRefName: 'automation/stations', createdAt: daysBefore(NOW, 154) }),
          pr({ number: 49, headRefName: 'automation/energy-prices', createdAt: daysBefore(NOW, 153) }),
        ],
      }),
    );

    expect(causes).toHaveLength(2);
    expect(causes[0]).toContain('PR #48 automation/stations');
    expect(causes[1]).toContain('PR #49 automation/energy-prices');
  });
});

describe('findDataFreshnessCauses — the threshold boundary', () => {
  it('is quiet at exactly the threshold and fires just past it', () => {
    const exactly = daysBefore(NOW, 3);
    expect(
      findDataFreshnessCauses(healthyInput({ energyLastSyncedAt: exactly })),
    ).toEqual([]);
    expect(
      findDataFreshnessCauses(healthyInput({ openPullRequests: [pr({ createdAt: exactly })] })),
    ).toEqual([]);

    const justPast = new Date(new Date(exactly).getTime() - 1).toISOString();
    expect(
      findDataFreshnessCauses(healthyInput({ energyLastSyncedAt: justPast })),
    ).toHaveLength(1);
  });

  it('reports whole days elapsed, not the nearest day', () => {
    // "open 4 days" for something 3.9 days old overstates the stall; the
    // honest reading is "has been open at least 3 days".
    const causes = findDataFreshnessCauses(
      healthyInput({
        openPullRequests: [pr({ createdAt: daysBefore(NOW, 3.9) })],
        energyLastSyncedAt: daysBefore(NOW, 6.95),
      }),
    );

    expect(causes[0]).toContain('open 3 days');
    expect(causes[1]).toContain('last synced 6 days ago');
  });

  it('threshold 0 makes any age at all a cause, so a manual run can prove it goes red', () => {
    const causes = findDataFreshnessCauses(
      healthyInput({
        thresholdDays: 0,
        openPullRequests: [pr({ createdAt: daysBefore(NOW, 0.1) })],
      }),
    );

    expect(causes).toHaveLength(3);
    expect(causes[0]).toContain('open 0 days');
  });
});

describe('findDataFreshnessCauses — which branches count', () => {
  it('ignores an old PR whose branch is not an automation branch', () => {
    const causes = findDataFreshnessCauses(
      healthyInput({
        openPullRequests: [
          pr({ number: 181, headRefName: 'dependabot/npm_and_yarn/vite-7.2.2', createdAt: daysBefore(NOW, 5) }),
          pr({ number: 99, headRefName: 'feat/something', createdAt: daysBefore(NOW, 40) }),
          pr({ number: 100, headRefName: 'review/energy-evn', createdAt: daysBefore(NOW, 40) }),
        ],
      }),
    );

    expect(causes).toEqual([]);
  });

  it('counts any automation/ branch, including one a person opened by hand', () => {
    const causes = findDataFreshnessCauses(
      healthyInput({
        openPullRequests: [pr({ number: 200, headRefName: 'automation/hand-made', createdAt: daysBefore(NOW, 4) })],
      }),
    );

    expect(causes).toEqual([
      'PR #200 automation/hand-made open 4 days (auto-merge is not checked here)',
    ]);
  });
});

describe('findDataFreshnessCauses — a broken timestamp is never healthy', () => {
  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
  ])('treats a %s energy timestamp as a cause', (_label, value) => {
    const causes = findDataFreshnessCauses(
      healthyInput({ energyLastSyncedAt: value as string | null | undefined }),
    );

    expect(causes).toEqual(['energy prices have no lastSyncedAt timestamp']);
  });

  it('treats an unparseable timestamp as a cause and quotes it', () => {
    const causes = findDataFreshnessCauses(
      healthyInput({ energyLastSyncedAt: 'yesterday', stationLastUpdatedAt: 'soon' }),
    );

    expect(causes).toEqual([
      'energy prices lastSyncedAt is not a date: "yesterday"',
      'station stats lastUpdated is not a date: "soon"',
    ]);
  });

  it('treats a missing station timestamp as a cause', () => {
    expect(
      findDataFreshnessCauses(healthyInput({ stationLastUpdatedAt: undefined })),
    ).toEqual(['station stats have no lastUpdated timestamp']);
  });

  it('ignores a PR whose createdAt cannot be parsed rather than inventing an age', () => {
    // The age is unknown, so "open N days" would be a lie. The PR list comes
    // from `gh`, which always supplies a timestamp; a malformed one is a bug
    // in the fetch, and the data-file checks still run.
    const causes = findDataFreshnessCauses(
      healthyInput({ openPullRequests: [pr({ createdAt: 'not-a-date' })] }),
    );

    expect(causes).toEqual(['PR #175 automation/energy-prices has an unreadable createdAt "not-a-date"']);
  });
});

// Replays of the two recorded outages, with the real timestamps from
// docs/plans/2026-11-13-upstream-drift-resilience.md (M5) and the round-3
// review that reproduced them. `now` is 12:00 UTC on the day in question
// because scheduled runs in this repo start 4.5-8 h after their cron.
describe('findDataFreshnessCauses — replays of the recorded outages', () => {
  const at = (iso: string) => new Date(iso);

  it('PR #48/#49 (2026-06-02): fires on 2026-06-05, not on 2026-06-04', () => {
    const prs = [
      pr({ number: 48, headRefName: 'automation/stations', createdAt: '2026-06-02T02:13:13Z' }),
      pr({ number: 49, headRefName: 'automation/energy-prices', createdAt: '2026-06-02T04:34:35Z' }),
    ];
    const input = (now: Date) =>
      findDataFreshnessCauses({
        now,
        thresholdDays: 3,
        openPullRequests: prs,
        energyLastSyncedAt: daysBefore(now, 0.5),
        stationLastUpdatedAt: daysBefore(now, 0.5),
      });

    expect(input(at('2026-06-04T12:00:00Z'))).toEqual([]);
    expect(input(at('2026-06-05T12:00:00Z'))).toEqual([
      'PR #48 automation/stations open 3 days (auto-merge is not checked here)',
      'PR #49 automation/energy-prices open 3 days (auto-merge is not checked here)',
    ]);
  });

  it('energy lastSyncedAt 2026-06-01T04:37:10Z: fires on 2026-06-04, not on 2026-06-03', () => {
    const run = (now: Date) =>
      findDataFreshnessCauses({
        now,
        thresholdDays: 3,
        openPullRequests: [],
        energyLastSyncedAt: '2026-06-01T04:37:10.207Z',
        stationLastUpdatedAt: daysBefore(now, 0.5),
      });

    expect(run(at('2026-06-03T12:00:00Z'))).toEqual([]);
    expect(run(at('2026-06-04T12:00:00Z'))).toEqual([
      'energy prices last synced 3 days ago (2026-06-01)',
    ]);
  });

  it('station lastUpdated 2026-05-31T01:48:44Z: fires on 2026-06-03, not on 2026-06-02', () => {
    const run = (now: Date) =>
      findDataFreshnessCauses({
        now,
        thresholdDays: 3,
        openPullRequests: [],
        energyLastSyncedAt: daysBefore(now, 0.5),
        stationLastUpdatedAt: '2026-05-31T01:48:44.310Z',
      });

    expect(run(at('2026-06-02T12:00:00Z'))).toEqual([]);
    expect(run(at('2026-06-03T12:00:00Z'))).toEqual([
      'station stats last updated 3 days ago (2026-05-31)',
    ]);
  });

  it('PR #175 (2026-11-04T10:32:37Z): fires on 2026-11-07, not on 2026-11-06', () => {
    const prs = [
      pr({ number: 175, headRefName: 'automation/energy-prices', createdAt: '2026-11-04T10:32:37Z' }),
    ];
    const run = (now: Date) =>
      findDataFreshnessCauses({
        now,
        thresholdDays: 3,
        openPullRequests: prs,
        energyLastSyncedAt: daysBefore(now, 0.5),
        stationLastUpdatedAt: daysBefore(now, 0.5),
      });

    expect(run(at('2026-11-06T12:00:00Z'))).toEqual([]);
    expect(run(at('2026-11-07T12:00:00Z'))).toEqual([
      'PR #175 automation/energy-prices open 3 days (auto-merge is not checked here)',
    ]);
  });
});
