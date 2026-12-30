import { defineConfig, devices } from "@playwright/test";

import baseConfig from "./playwright.config";

export default defineConfig({
  ...baseConfig,
  // Schema-dependent memo tests run against the migrated disposable stack.
  testIgnore: "**/memo-crud.spec.ts",
  testMatch: "**/*-crud.spec.ts",
  // 공유 DB를 쓰므로 게스트 설정과 달리 직렬 실행과 개발 서버를 유지한다.
  workers: process.env.CI ? 1 : undefined,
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
  webServer: {
    ...baseConfig.webServer,
    command: "npm run dev -- --hostname 127.0.0.1 --port 3000",
    ...(process.env.CI ? { stdout: "ignore" as const, stderr: "ignore" as const } : {}),
  },
});
