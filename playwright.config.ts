import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/integration',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  timeout: 60000,
  use: {
    // headless: true is intentionally NOT set here.
    // Chrome extensions do not load in legacy headless mode.
    // The tests use launchPersistentContext directly with --headless=new.
    trace: 'retain-on-failure',
  },
})
