/**
 * Behavioural tests for data-freshness.yml's shell.
 *
 * Both steps are extracted from the real YAML and executed under `bash -e`
 * against stub `gh` and `npx`. The alert step is the part that matters most:
 * M5 exists to name a cause, so an alert that posts an empty one — because the
 * check died before writing any — would be exactly as ambiguous as the
 * "Failed again: <url>" comments it replaces.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  hasBash,
  workflow,
  runBlock,
  workspace,
  cleanupWorkspaces,
  stub,
  runStep,
  log,
  WORKFLOW_STEP_TIMEOUT_MS,
} from './helpers/workflow-step-runner';

afterEach(cleanupWorkspaces);

const WORKFLOW = 'data-freshness.yml';
const CHECK_STEP = 'Check data freshness';
const ALERT_STEP = 'Open or update failure issue';
const RUN_URL = 'https://github.com/duypham9895/evoyage/actions/runs/456';

/** `gh pr list` answers from GH_PRS; `gh issue …` records what it was asked. */
const GH_STUB = `
echo "$1 $2" >> "$PWD/calls.log"
if [ "$1" = "pr" ] && [ "$2" = "list" ]; then
  [ "$GH_MODE" = "prfail" ] && { echo "HTTP 403" >&2; exit 1; }
  printf '%s' "\${GH_PRS:-[]}"
  exit 0
fi
if [ "$1" = "issue" ] && [ "$2" = "list" ]; then
  printf '%s' "\${GH_ISSUE:-}"
  exit 0
fi
if [ "$1" = "issue" ]; then
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--body" ]; then printf '%s' "$2" > "$PWD/body.txt"; fi
    shift
  done
  exit 0
fi
exit 0
`;

/** Stands in for `npx tsx scripts/check-data-freshness.ts`. */
const NPX_STUB = `
echo "npx $*" >> "$PWD/calls.log"
for a in "$@"; do
  case "$a" in --out=*) out="\${a#--out=}" ;; --threshold-days=*) th="\${a#--threshold-days=}" ;; esac
done
echo "threshold=\${th}" >> "$PWD/calls.log"
if [ "$NPX_MODE" = "stale" ]; then
  printf '%s\\n' "\${NPX_CAUSES}" > "$out"
  exit 1
fi
if [ "$NPX_MODE" = "died" ]; then
  echo "boom" >&2
  exit 1
fi
: > "$out"
exit 0
`;

function checkWorkspace(mode: string, env: Record<string, string> = {}) {
  const dir = workspace();
  stub(dir, 'gh', GH_STUB);
  stub(dir, 'npx', NPX_STUB);
  const out = runStep(dir, runBlock(workflow(WORKFLOW), CHECK_STEP), {
    GH_TOKEN: 'x',
    NPX_MODE: mode,
    ...env,
  });
  return { dir, out };
}

describe.skipIf(!hasBash)('data-freshness.yml: the check step', { timeout: WORKFLOW_STEP_TIMEOUT_MS }, () => {
  it('exits 0 and asks gh only for open PRs when everything is fresh', () => {
    const { dir, out } = checkWorkspace('healthy');

    expect(out.status).toBe(0);
    expect(log(dir, 'calls.log')).toContain('pr list');
  });

  it('exits non-zero when the check reports a stall', () => {
    const { out } = checkWorkspace('stale', { NPX_CAUSES: 'PR #175 automation/energy-prices open 9 days' });
    expect(out.status).toBe(1);
  });

  it('defaults the threshold to 3 when no input was given', () => {
    const { dir } = checkWorkspace('healthy');
    expect(log(dir, 'calls.log')).toContain('threshold=3');
  });

  // `${{ inputs.threshold_days || 3 }}` would turn an explicit 0 into 3,
  // because 0 is falsy in an Actions expression — and 0 is exactly the value a
  // manual run uses to prove the check can go red.
  it('passes an explicit threshold of 0 through instead of defaulting it to 3', () => {
    const { dir } = checkWorkspace('healthy', { THRESHOLD_DAYS: '0' });
    expect(log(dir, 'calls.log')).toContain('threshold=0');
  });

  it('fails the step when gh itself cannot list PRs', () => {
    const dir = workspace();
    stub(dir, 'gh', GH_STUB);
    stub(dir, 'npx', NPX_STUB);
    const out = runStep(dir, runBlock(workflow(WORKFLOW), CHECK_STEP), {
      GH_TOKEN: 'x',
      GH_MODE: 'prfail',
      NPX_MODE: 'healthy',
    });

    expect(out.status).toBe(1);
    expect(log(dir, 'calls.log')).not.toContain('npx');
  });
});

function alertWorkspace(causes: string | null, env: Record<string, string> = {}) {
  const dir = workspace();
  stub(dir, 'gh', GH_STUB);
  if (causes !== null) writeFileSync(join(dir, 'freshness-causes.txt'), causes, 'utf8');
  const out = runStep(dir, runBlock(workflow(WORKFLOW), ALERT_STEP), {
    GH_TOKEN: 'x',
    WORKFLOW_NAME: 'Data Freshness',
    RUN_URL,
    ...env,
  });
  return { dir, out, body: log(dir, 'body.txt'), calls: log(dir, 'calls.log') };
}

const REAL_CAUSES = [
  'PR #175 automation/energy-prices open 9 days (auto-merge is not checked here)',
  'energy prices last synced 10 days ago (2026-11-03)',
].join('\n');

describe.skipIf(!hasBash)('data-freshness.yml: the alert step', { timeout: WORKFLOW_STEP_TIMEOUT_MS }, () => {
  it('creates an issue whose body carries every cause and the run URL', () => {
    const { out, body, calls } = alertWorkspace(`${REAL_CAUSES}\n`);

    expect(out.status).toBe(0);
    expect(calls).toContain('issue create');
    expect(calls).not.toContain('issue comment');
    expect(body).toContain('PR #175 automation/energy-prices open 9 days');
    expect(body).toContain('energy prices last synced 10 days ago (2026-11-03)');
    expect(body).toContain(RUN_URL);
  });

  it('comments on the existing issue instead of opening a second one', () => {
    const { body, calls } = alertWorkspace(`${REAL_CAUSES}\n`, { GH_ISSUE: '191' });

    expect(calls).toContain('issue comment');
    expect(calls).not.toContain('issue create');
    // The escalation comment must carry the cause too, not just the run URL.
    expect(body).toContain('PR #175 automation/energy-prices open 9 days');
  });

  it.each([
    ['no cause file at all', null],
    ['an empty cause file', ''],
  ])('says the check itself failed when there is %s', (_label, causes) => {
    const { body } = alertWorkspace(causes);

    expect(body).toContain('the freshness check itself failed before it could report a cause');
    expect(body).toContain(RUN_URL);
  });

  it('redacts credentials from a cause but keeps the run URL', () => {
    const { body } = alertWorkspace(
      [
        'could not read open pull requests from postgresql://u:S3cret@db/x: ENOENT',
        'could not reach https://user:hunter2@internal.example/api',
      ].join('\n') + '\n',
    );

    expect(body).not.toContain('S3cret');
    expect(body).not.toContain('hunter2');
    expect(body).toContain('<redacted-db-url>');
    expect(body).toContain('<redacted-credentials>');
    expect(body).toContain(RUN_URL);
  });

  it('keeps the quote inside its code fence and caps each line', () => {
    const { body } = alertWorkspace(
      [
        'PR #200 automation/```-branch open 9 days',
        '```',
        `PR #201 automation/${'x'.repeat(900)} open 9 days`,
      ].join('\n') + '\n',
    );

    // Exactly one opening and one closing fence: a cause line cannot close it.
    expect(body.split('```')).toHaveLength(3);
    for (const line of body.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(400);
    }
  });
});
