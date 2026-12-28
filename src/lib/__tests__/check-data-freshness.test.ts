/**
 * End-to-end tests for scripts/check-data-freshness.ts.
 *
 * The script runs main() on import and exports nothing, so these tests drive it
 * with only its file I/O mocked, reading what it printed, what it wrote to the
 * cause file and what exit code it left. Same shape as
 * crawl-energy-prices.test.ts; lives under src/lib/__tests__ because
 * vitest.config.ts only collects tests under src/ and `scripts/` is outside
 * `tsc` as well.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({
  files: new Map<string, string>(),
  written: new Map<string, string>(),
  argv: [] as string[],
  exitCalls: [] as number[],
  stdout: [] as string[],
  stderr: [] as string[],
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const key = (p: unknown) => (typeof p === 'number' ? 'STDIN' : String(p));
  return {
    ...actual,
    readFileSync: ((p: unknown, ...rest: unknown[]) => {
      const name = key(p);
      for (const [suffix, body] of state.files) {
        if (name === suffix || name.endsWith(suffix)) return body;
      }
      if (name === 'STDIN' || name.includes('open-prs')) {
        throw new Error(`ENOENT: no such file or directory, open '${name}'`);
      }
      return (actual.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
    }) as typeof actual.readFileSync,
    writeFileSync: ((p: unknown, data: unknown, ...rest: unknown[]) => {
      const name = key(p);
      if (name.includes('causes') || name.includes('STDIN')) {
        state.written.set(name, String(data));
        return;
      }
      (actual.writeFileSync as (...a: unknown[]) => unknown)(p, data, ...rest);
    }) as typeof actual.writeFileSync,
  };
});

const CAUSE_FILE = '/tmp/freshness-causes.txt';
const PR_FILE = '/tmp/open-prs.json';

const isoDaysAgo = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString();

async function run(argv: string[]): Promise<{
  exitCode: number | undefined;
  causes: string;
  out: string;
  err: string;
}> {
  state.argv = argv;
  process.argv = ['node', 'check-data-freshness.ts', ...argv];
  vi.resetModules();
  await import('../../../scripts/check-data-freshness');
  return {
    exitCode: process.exitCode as number | undefined,
    causes: state.written.get(CAUSE_FILE) ?? '',
    out: state.stdout.join('\n'),
    err: state.stderr.join('\n'),
  };
}

let originalExitCode: typeof process.exitCode;
let originalArgv: string[];

beforeEach(() => {
  originalExitCode = process.exitCode;
  originalArgv = process.argv;
  state.files = new Map([
    ['src/data/energy-prices.json', JSON.stringify({ lastSyncedAt: isoDaysAgo(0.5) })],
    ['src/data/station-stats.json', JSON.stringify({ count: 1, lastUpdated: isoDaysAgo(0.5) })],
    [PR_FILE, '[]'],
  ]);
  state.written = new Map();
  state.exitCalls = [];
  state.stdout = [];
  state.stderr = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => {
    state.stdout.push(a.join(' '));
  });
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
    state.stderr.push(a.join(' '));
  });
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    state.exitCalls.push(code ?? 0);
    return undefined as never;
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = originalExitCode;
  process.argv = originalArgv;
});

describe('check-data-freshness: healthy', () => {
  it('exits 0, says so, and writes an empty cause file', async () => {
    const { exitCode, causes, out } = await run([`--prs=${PR_FILE}`, `--out=${CAUSE_FILE}`]);

    expect(exitCode).toBeFalsy();
    expect(out).toContain('healthy');
    expect(causes).toBe('');
  });
});

describe('check-data-freshness: stale', () => {
  it('exits 1 and writes every cause, one per line', async () => {
    state.files.set(
      'src/data/energy-prices.json',
      JSON.stringify({ lastSyncedAt: '2026-06-01T04:37:10.207Z' }),
    );
    state.files.set(
      PR_FILE,
      JSON.stringify([
        { number: 175, headRefName: 'automation/energy-prices', createdAt: isoDaysAgo(9) },
        { number: 181, headRefName: 'dependabot/npm_and_yarn/vite', createdAt: isoDaysAgo(40) },
      ]),
    );

    const { exitCode, causes, err } = await run([`--prs=${PR_FILE}`, `--out=${CAUSE_FILE}`]);

    expect(exitCode).toBe(1);
    const lines = causes.trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('PR #175 automation/energy-prices open 9 days');
    expect(lines[1]).toContain('energy prices last synced');
    expect(causes).not.toContain('dependabot');
    expect(err).toContain('STALE');
  });

  it('honours --threshold-days=0 so a manual run can prove it goes red', async () => {
    const { exitCode, causes } = await run([
      `--prs=${PR_FILE}`,
      `--out=${CAUSE_FILE}`,
      '--threshold-days=0',
    ]);

    expect(exitCode).toBe(1);
    expect(causes).toContain('energy prices last synced');
    expect(causes).toContain('station stats last updated');
  });
});

describe('check-data-freshness: broken inputs are causes, not crashes', () => {
  it('reports a data file it cannot read rather than passing it as healthy', async () => {
    state.files.set('src/data/station-stats.json', 'not json at all');

    const { exitCode, causes } = await run([`--prs=${PR_FILE}`, `--out=${CAUSE_FILE}`]);

    expect(exitCode).toBe(1);
    expect(causes).toContain('station stats have no lastUpdated timestamp');
  });

  it('reports a timestamp field that is present but not a string', async () => {
    state.files.set('src/data/station-stats.json', JSON.stringify({ count: 1, lastUpdated: 1763000000000 }));

    const { exitCode, causes } = await run([`--prs=${PR_FILE}`, `--out=${CAUSE_FILE}`]);

    expect(exitCode).toBe(1);
    expect(causes).toContain('station stats have no lastUpdated timestamp');
  });

  it('reports an unreadable PR list as a cause the alert can quote', async () => {
    state.files.delete(PR_FILE);

    const { exitCode, causes } = await run([`--prs=${PR_FILE}`, `--out=${CAUSE_FILE}`]);

    expect(exitCode).toBe(1);
    expect(causes).toContain('could not read open pull requests');
  });

  it('rejects a PR payload that is not an array', async () => {
    state.files.set(PR_FILE, JSON.stringify({ number: 1 }));

    const { exitCode, causes } = await run([`--prs=${PR_FILE}`, `--out=${CAUSE_FILE}`]);

    expect(exitCode).toBe(1);
    expect(causes).toContain('expected a JSON array of pull requests');
  });
});

describe('check-data-freshness: argument handling', () => {
  it('refuses to run without --prs', async () => {
    await run([`--out=${CAUSE_FILE}`]);
    expect(state.exitCalls).toContain(2);
  });

  it('refuses a negative or non-numeric threshold', async () => {
    await run([`--prs=${PR_FILE}`, '--threshold-days=-1']);
    expect(state.exitCalls).toContain(2);

    state.exitCalls = [];
    await run([`--prs=${PR_FILE}`, '--threshold-days=soon']);
    expect(state.exitCalls).toContain(2);
  });

  it('runs without --out, for a local check that only prints', async () => {
    const { exitCode, out } = await run([`--prs=${PR_FILE}`]);

    expect(exitCode).toBeFalsy();
    expect(out).toContain('healthy');
    expect(state.written.size).toBe(0);
  });
});
