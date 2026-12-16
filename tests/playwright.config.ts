import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: '.',
  testMatch: 'assistant.e2e.ts',
  outputDir: '../.tmp-tests/playwright',
  use: { headless: true },
  webServer: { cwd: '..', command: 'npx vite --config tests/assistant.vite.ts', url: 'http://127.0.0.1:5179/tests/assistant-ui.html', reuseExistingServer: false }
})
