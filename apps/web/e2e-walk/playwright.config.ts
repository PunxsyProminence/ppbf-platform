import fs from 'node:fs';
import { chromium, defineConfig } from '@playwright/test';
import { appUrl } from './offlineCopy';

/* The browser: the one named, or Playwright's own, or the one a Claude cloud container comes with. */
const IN_THE_CONTAINER = '/opt/pw-browsers/chromium';
const browser = process.env.PPBF_CHROMIUM_PATH
  ?? (!fs.existsSync(chromium.executablePath()) && fs.existsSync(IN_THE_CONTAINER) ? IN_THE_CONTAINER : undefined);

/* The walk runs against an offline copy that is already up (run.mjs starts one). It never starts a server of its
   own and never runs two jobs at once: the jobs share one made-up gym. */
export default defineConfig({
  testDir: '.',
  testMatch: '*.walk.spec.ts',
  outputDir: '../../../.ppbf-offline/walk/work',
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  // A job that passes only on its second try is listed as that, not as a plain pass (reporter.ts).
  retries: process.env.WALK_RETRIES ? Number(process.env.WALK_RETRIES) : 1,
  // The offline copy builds each page the first time it is opened, so the first visit is slow.
  timeout: 150_000,
  expect: { timeout: 20_000 },
  reporter: [['./reporter.ts']],
  use: {
    baseURL: appUrl(),
    actionTimeout: 20_000,
    navigationTimeout: 60_000,
    trace: 'off',
    launchOptions: browser ? { executablePath: browser } : {},
  },
});
