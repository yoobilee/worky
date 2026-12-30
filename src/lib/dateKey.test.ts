import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toLocalDateKey } from "./dateKey";

describe("toLocalDateKey (Asia/Seoul)", () => {
  beforeEach(() => {
    vi.stubEnv("TZ", "Asia/Seoul");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // UTC로는 아직 2026-12-31인 시각들이다.
  it.each([
    "2027-01-01T00:00:00+09:00",
    "2027-01-01T03:00:00+09:00",
    "2027-01-01T08:59:59+09:00",
  ])("%s는 한국 날짜인 2027-01-01이다", (instant) => {
    const date = new Date(instant);

    expect(date.toISOString().slice(0, 10)).toBe("2026-12-31");
    expect(toLocalDateKey(date)).toBe("2027-01-01");
  });
});
