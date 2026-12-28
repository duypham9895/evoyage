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

describe('Playwright E2E server hermeticity (#276)', () => {
  const root = resolve(__dirname, '../../..');
  const readRoot = (file: string) => readFileSync(resolve(root, file), 'utf8');

  it('builds the production bundle before running E2E in CI', () => {
    const yaml = readRoot('.github/workflows/deploy.yml');
    const buildIdx = yaml.indexOf('- name: Build app for E2E');
    const e2eIdx = yaml.indexOf('- name: Run E2E tests');

    expect(buildIdx).toBeGreaterThan(-1);
    expect(e2eIdx).toBeGreaterThan(buildIdx);
    expect(yaml.slice(buildIdx, e2eIdx)).toContain('run: npm run build');
  });

  it('runs next start in CI and passes PLAYWRIGHT_TEST=1 to webServer', () => {
    const config = readRoot('playwright.config.ts');

    expect(config).toContain("process.env.CI ? 'npm run start -- -p 3001' : 'npm run dev -- -p 3001'");
    expect(config).toContain('reuseExistingServer: !process.env.CI');
    expect(config).toContain("PLAYWRIGHT_TEST: '1'");
  });

  it('hides Next.js devIndicators under PLAYWRIGHT_TEST and stubs Mapbox in mockAPIs', () => {
    const nextConfig = readRoot('next.config.ts');
    const appHelper = readRoot('e2e/helpers/app.ts');

    expect(nextConfig).toMatch(/devIndicators:\s*process\.env\.PLAYWRIGHT_TEST\s*===\s*'1'\s*\?\s*false\s*:\s*undefined/);
    expect(appHelper).toContain("url.hostname.endsWith('.mapbox.com')");
  });
});
