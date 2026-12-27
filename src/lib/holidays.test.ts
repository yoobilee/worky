import { describe, expect, it } from "vitest";
import { getHolidays, isOffDay } from "./holidays";

const dayOfWeek = (key: string) => new Date(`${key}T00:00:00`).getDay();

describe("2027년 공휴일", () => {
  const holidays = getHolidays(2027);
  const dates = Object.keys(holidays);

  it("월력요항의 관공서 공휴일 72일, 주 5일 휴일 119일과 일치한다", () => {
    const days = Array.from({ length: 365 }, (_, i) =>
      new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10));
    const official = days.filter((d) => dayOfWeek(d) === 0 || holidays[d]);
    expect(official).toHaveLength(72);
    expect(days.filter(isOffDay)).toHaveLength(119);
  });

  it("대체공휴일 7일을 반영한다", () => {
    expect(dates.filter((d) => holidays[d] === "대체공휴일")).toEqual([
      "2027-02-09", "2027-05-03", "2027-07-19", "2027-08-16",
      "2027-10-04", "2027-10-11", "2027-12-27",
    ]);
  });

  it("주말과 겹친 현충일에는 대체공휴일이 없다", () => {
    expect(holidays["2027-06-06"]).toBe("현충일");
    expect(isOffDay("2027-06-07")).toBe(false);
  });

  it("연도 경계에서 각 연도의 데이터를 사용한다", () => {
    expect(isOffDay("2026-12-31")).toBe(false);
    expect(isOffDay("2027-01-01")).toBe(true);
    expect(isOffDay("2027-12-31")).toBe(false);
  });
});

describe("기존 연도", () => {
  it("2025·2026년 데이터를 유지한다", () => {
    expect(Object.keys(getHolidays(2025))).toHaveLength(16);
    expect(Object.keys(getHolidays(2026))).toHaveLength(19);
    expect(getHolidays(2025)["2025-05-06"]).toBe("대체공휴일");
    expect(getHolidays(2026)["2026-10-05"]).toBe("대체공휴일");
  });
});
