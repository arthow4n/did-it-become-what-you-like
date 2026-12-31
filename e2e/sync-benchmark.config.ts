import { defineConfig } from "@playwright/test";
import base from "./playwright.config.ts";

export default defineConfig({
  ...base,
  testMatch: process.env.SYNC_BENCH_PREVIOUS_DIST
    ? "e2e/benchmark/mixed.bench.ts"
    : "e2e/benchmark/sync.bench.ts",
  timeout: 600_000,
  expect: { timeout: 120_000 },
  use: {
    ...base.use,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    serviceWorkers: "block",
    trace: "off",
    video: "off",
  },
  webServer: {
    cwd: process.cwd(),
    command: "vite preview --host 127.0.0.1 --port 5173 --strictPort",
    url: base.use!.baseURL!,
    reuseExistingServer: false,
  },
});
