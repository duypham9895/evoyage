import { defineConfig } from 'playwright/test';

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? (process.env.CI ? 'http://127.0.0.1:3001' : 'http://localhost:3001');

export default defineConfig({
  testDir: './e2e',
  timeout: process.env.CI ? 60_000 : 30_000,
  retries: 2,
  use: {
    baseURL,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
  },
  webServer: {
    // CI builds the production bundle before running these tests.
    command: process.env.CI ? 'npm run start -- -H 127.0.0.1 -p 3001' : 'npm run dev -- -p 3001',
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
  projects: [
    // Desktop browsers
    {
      name: 'Desktop Chrome',
      use: {
        browserName: 'chromium',
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'Desktop Safari',
      use: {
        browserName: 'webkit',
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'Desktop Firefox',
      use: {
        browserName: 'firefox',
        viewport: { width: 1440, height: 900 },
        // CI's virtual graphics driver is blocklisted for WebGL2 by Firefox.
        // Exercise the real Mapbox renderer, not a skipped or mocked canvas.
        // Only the isolated CI browser overrides the graphics blocklist.
        ...(process.env.CI ? {
          launchOptions: { firefoxUserPrefs: { 'webgl.force-enabled': true } },
        } : {}),
      },
    },
    // Mobile browsers (reference design viewport 393x852)
    {
      name: 'Mobile Chrome',
      use: {
        browserName: 'chromium',
        viewport: { width: 393, height: 852 },
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 'Mobile Safari',
      use: {
        browserName: 'webkit',
        viewport: { width: 393, height: 852 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
});
