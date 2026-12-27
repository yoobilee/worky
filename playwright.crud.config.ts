import { defineConfig, devices } from "@playwright/test";

import baseConfig from "./playwright.config";

export default defineConfig({
  ...baseConfig,
  // Schema-dependent memo tests run against the migrated disposable stack.
  testIgnore: "**/memo-crud.spec.ts",
  testMatch: "**/*-crud.spec.ts",
  timeout: 120_000,
  reporter: process.env.CI ? "./supabase/tests/e2e-stack/safe-reporter.cjs" : "line",
  use: {
    ...baseConfig.use,
    trace: "off",
    screenshot: "off",
    video: "off",
  },
  projects: [
    {
      name: "authenticated-crud",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  ...(process.env.CI && baseConfig.webServer && !Array.isArray(baseConfig.webServer) ? {
    webServer: { ...baseConfig.webServer, stdout: "ignore", stderr: "ignore" },
  } : {}),
});
