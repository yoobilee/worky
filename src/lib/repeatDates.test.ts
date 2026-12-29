import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildRepeatDates } from "./repeatDates";

const originalTz = process.env.TZ;

afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

describe.each([
  { timeZone: "America/Los_Angeles", januaryOffset: 480 },
  { timeZone: "Asia/Seoul", januaryOffset: -540 },
])("buildRepeatDates ($timeZone)", ({ timeZone, januaryOffset }) => {
  beforeAll(() => {
    process.env.TZ = timeZone;
    // 시간대 전환이 실제로 적용되지 않으면 아래 검증이 무의미하다.
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(januaryOffset);
  });

  it("29일 시작: 평년 2월은 말일, 다음 달은 29일로 복귀한다", () => {
    expect(buildRepeatDates("2026-01-29", null, "monthly", 4)).toEqual([
      "2026-01-29", "2026-02-28", "2026-03-29", "2026-04-29",
    ]);
  });

  it("30일 시작: 2월은 말일, 다음 달은 30일로 복귀한다", () => {
    expect(buildRepeatDates("2026-01-30", null, "monthly", 4)).toEqual([
      "2026-01-30", "2026-02-28", "2026-03-30", "2026-04-30",
    ]);
  });

  it("31일 시작: 31일이 없는 달은 건너뛰지 않고 말일을 쓴다", () => {
    expect(buildRepeatDates("2026-01-31", null, "monthly", 7)).toEqual([
      "2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30",
      "2026-05-31", "2026-06-30", "2026-07-31",
    ]);
  });

  it("윤년 2월은 29일을 쓴다", () => {
    expect(buildRepeatDates("2028-01-31", null, "monthly", 3)).toEqual([
      "2028-01-31", "2028-02-29", "2028-03-31",
    ]);
    expect(buildRepeatDates("2028-02-29", "2029-03-29", "monthly", 100).slice(-3)).toEqual([
      "2029-01-29", "2029-02-28", "2029-03-29",
    ]);
  });

  it("연말을 넘긴다", () => {
    expect(buildRepeatDates("2026-11-30", null, "monthly", 4)).toEqual([
      "2026-11-30", "2026-12-30", "2027-01-30", "2027-02-28",
    ]);
    expect(buildRepeatDates("2026-12-31", null, "daily", 2)).toEqual(["2026-12-31", "2027-01-01"]);
    expect(buildRepeatDates("2026-12-28", null, "weekly", 2)).toEqual(["2026-12-28", "2027-01-04"]);
  });

  it("종료일은 포함하고, 그 다음 날짜는 제외한다", () => {
    expect(buildRepeatDates("2026-01-31", "2026-02-28", "monthly", 100)).toEqual([
      "2026-01-31", "2026-02-28",
    ]);
    expect(buildRepeatDates("2026-01-31", "2026-02-27", "monthly", 100)).toEqual(["2026-01-31"]);
    expect(buildRepeatDates("2026-03-10", "2026-03-10", "daily", 100)).toEqual(["2026-03-10"]);
    expect(buildRepeatDates("2026-03-10", "2026-03-09", "daily", 100)).toEqual([]);
  });

  it("매일 반복은 서머타임 전환일에도 하루씩 늘어난다", () => {
    expect(buildRepeatDates("2026-03-07", "2026-03-10", "daily", 100)).toEqual([
      "2026-03-07", "2026-03-08", "2026-03-09", "2026-03-10",
    ]);
    expect(buildRepeatDates("2026-10-31", "2026-11-02", "daily", 100)).toEqual([
      "2026-10-31", "2026-11-01", "2026-11-02",
    ]);
  });

  it("매주 반복은 7일 간격이다", () => {
    expect(buildRepeatDates("2026-02-26", "2026-03-19", "weekly", 100)).toEqual([
      "2026-02-26", "2026-03-05", "2026-03-12", "2026-03-19",
    ]);
  });

  it("최대 개수에서 멈춘다", () => {
    expect(buildRepeatDates("2026-01-01", null, "daily", 1000)).toHaveLength(1000);
  });
});
