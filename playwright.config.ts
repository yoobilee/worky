import { defineConfig, devices } from "@playwright/test";
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

const isCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: "./tests/e2e",
  testIgnore: "**/*-crud.spec.ts",
  timeout: 60_000,
  // CI는 파일 단위 병렬만 사용한다(fullyParallel은 켜지 않는다).
  workers: isCI ? 2 : undefined,
  reporter: isCI ? "line" : "html",
  use: {
    baseURL: "http://127.0.0.1:3000",
    trace: isCI ? "off" : "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    // CI에서는 `npm run build`를 먼저 끝내야 한다.
    command: `npm run ${isCI ? "start" : "dev"} -- --hostname 127.0.0.1 --port 3000`,
    url: "http://127.0.0.1:3000/login",
    reuseExistingServer: !isCI,
    timeout: 120_000,
  },
});
