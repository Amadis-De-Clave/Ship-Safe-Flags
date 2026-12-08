import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.mjs',
  timeout: 60_000,
  workers: 1,
  use: {
    baseURL: 'http://localhost:15173',
    browserName: 'chromium'
  },
  reporter: 'list'
});
