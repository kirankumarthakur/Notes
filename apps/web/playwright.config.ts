import { defineConfig, devices } from '@playwright/test';

// Agents and CI jobs that run at the same time each pick their own port.
const PORT = Number(process.env['INKLEAF_E2E_PORT'] ?? 5173);

/**
 * End-to-end tests drive the real app in Chromium. Pen, touch and mouse input are generated
 * through the DevTools protocol (see e2e/support/pointer-input.ts), so the app receives trusted
 * pointer events with pressure exactly as it would from hardware.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'off',
    viewport: { width: 1280, height: 800 },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], hasTouch: true } }],
  webServer: {
    command: `npm run dev -- --port ${PORT}`,
    port: PORT,
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
