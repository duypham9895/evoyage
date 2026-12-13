import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const workflows = resolve(__dirname, '../../../.github/workflows');
const browserJobs = [
  ['crawl-stations.yml', 'crawl'],
  ['poll-station-status.yml', 'poll'],
  ['deploy.yml', 'deploy'],
] as const;

describe('Playwright runner compatibility', () => {
  it.each(browserJobs)('%s runs %s on a supported Ubuntu release', (file, job) => {
    const yaml = readFileSync(resolve(workflows, file), 'utf8');
    const jobBody = yaml.split(`\n  ${job}:\n`)[1]?.split(/\n  \S/)[0];

    // The locked Playwright version has no Chromium build for Ubuntu 26.04.
    expect(jobBody?.match(/^    runs-on: (\S+)$/m)?.[1]).toBe('ubuntu-24.04');
  });

  it.each(['poll-station-status.yml', 'deploy.yml'])(
    '%s isolates cached browser builds by runner release and architecture',
    (file) => {
      const yaml = readFileSync(resolve(workflows, file), 'utf8');
      const runner = yaml.match(/^    runs-on: (\S+)$/m)?.[1];
      const key = yaml.match(/^          key: (playwright-.*)$/m)?.[1];

      expect(key).toContain(runner + '-${{ runner.arch }}-${{ steps.pw-version.outputs.version }}');
    },
  );
});
