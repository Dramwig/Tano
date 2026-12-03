import { defineConfig } from '@playwright/test';

const staticWorkbench = process.env.TANO_E2E_STATIC_WORKBENCH === '1';
const vite = 'npm run dev -w @tano/client -- --host 127.0.0.1 --port 43845';

export default defineConfig({
  testDir: '.', testMatch: '*-browser.spec.mjs', workers: 1, timeout: 45000,
  ...(staticWorkbench && {
    testIgnore: ['**/agent-suite-browser.spec.mjs', '**/kernel-browser.spec.mjs', '**/sandbox-contributions-browser.spec.mjs'],
    grepInvert: /factory contributions withdraw and restore/,
  }),
  use: { locale: 'zh-CN', headless: true, channel: !process.env.CI && process.platform === 'win32' ? 'msedge' : undefined, screenshot: 'only-on-failure' },
  webServer: {
    command: staticWorkbench ? vite + ' --config ../../tests/e2e/vite.static-workbench.config.ts' : vite,
    url: 'http://127.0.0.1:43845',
    reuseExistingServer: !staticWorkbench && !process.env.CI,
    cwd: '../..',
  },
});
