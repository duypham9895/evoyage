/**
 * Runs a workflow step's real `run:` text under `bash -e` against stub
 * executables, so claims about workflow shell are made by the test suite
 * instead of by a human in a scratch directory.
 *
 * Not a test file: `vitest.config.ts` collects `src/**\/*.test.ts` only, so
 * this is imported, never executed as a suite.
 *
 * ONE transformation is applied to the extracted text: Actions expressions
 * (`${{ … }}`) are replaced with a placeholder, because bash cannot parse
 * `${{`. Nothing else is rewritten.
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, chmodSync, existsSync } from 'fs';
import { spawnSync } from 'child_process';
import { resolve, join } from 'path';
import { tmpdir } from 'os';
import { expect } from 'vitest';

const root = resolve(__dirname, '../../../..');

export const BASH = '/bin/bash';
export const hasBash = existsSync(BASH);
export const WORKFLOW_STEP_TIMEOUT_MS = 20_000;

export const workflow = (file: string) =>
  readFileSync(resolve(root, '.github/workflows', file), 'utf8');

/** The dedented body of a step's `run:` block, with Actions expressions stubbed. */
export function runBlock(yml: string, stepName: string): string {
  const start = yml.indexOf(`- name: ${stepName}\n`);
  expect(start, `step "${stepName}" exists`).toBeGreaterThanOrEqual(0);
  const next = yml.indexOf('\n      - name: ', start + 1);
  const step = yml.slice(start, next === -1 ? undefined : next);
  const runAt = step.indexOf('run: |');
  expect(runAt, `step "${stepName}" has a run block`).toBeGreaterThanOrEqual(0);
  const lines = step.slice(step.indexOf('\n', runAt) + 1).split('\n');
  const indent = Math.min(
    ...lines.filter((l) => l.trim() !== '').map((l) => l.length - l.trimStart().length),
  );
  return lines
    .map((l) => l.slice(indent))
    .join('\n')
    .replace(/\$\{\{[^}]*\}\}/g, 'owner/repo');
}

const dirs: string[] = [];

export function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'evoyage-wf-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'bin'));
  return dir;
}

/** Remove every workspace this file handed out. Call from `afterEach`. */
export function cleanupWorkspaces(): void {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
}

export function stub(dir: string, name: string, body: string): void {
  const path = join(dir, 'bin', name);
  writeFileSync(path, `#!/bin/bash\n${body}\n`, 'utf8');
  chmodSync(path, 0o755);
}

/** Contents of a file the stubs wrote, or '' if the step never wrote it. */
export const log = (dir: string, name: string) =>
  existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '';

export function runStep(
  dir: string,
  script: string,
  env: Record<string, string> = {},
): { status: number; stdout: string; stderr: string } {
  writeFileSync(join(dir, 'step.sh'), script, 'utf8');
  const result = spawnSync(BASH, ['-e', join(dir, 'step.sh')], {
    cwd: dir,
    env: {
      NODE_ENV: 'test',
      PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`,
      HOME: dir,
      RUNNER_TEMP: dir,
      ...env,
    },
    encoding: 'utf8',
    timeout: WORKFLOW_STEP_TIMEOUT_MS,
  });
  return {
    status: result.status ?? -1,
    stdout: result.stdout ?? '',
    stderr: result.stderr || (result.error ? result.error.message : ''),
  };
}
