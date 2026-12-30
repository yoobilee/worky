import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getUpcomingEventsMock, getPastEventsMock } = vi.hoisted(() => ({
  getUpcomingEventsMock: vi.fn(),
  getPastEventsMock: vi.fn(),
}));

vi.mock("./calendar", () => ({
  getUpcomingEvents: getUpcomingEventsMock,
  getPastEvents: getPastEventsMock,
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
vi.mock("./clients", () => ({ getClients: vi.fn() }));
vi.mock("./memos", () => ({ getMemos: vi.fn() }));
vi.mock("./glossary", () => ({ getGlossary: vi.fn() }));

import { fetchWorkData } from "./qna-context";

describe("Q&A calendar context", () => {
  beforeEach(() => {
    getUpcomingEventsMock.mockReset();
    getPastEventsMock.mockReset();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 30, 3, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["upcoming", "past"])("%s 조회만 실패해도 일부 데이터를 반환하지 않고 실패한다", async (side) => {
    const failure = { message: "forced read failure" };
    getUpcomingEventsMock.mockResolvedValue([{ date: "2026-12-30" }]);
    getPastEventsMock.mockResolvedValue([{ date: "2026-12-29" }]);
    (side === "past" ? getPastEventsMock : getUpcomingEventsMock).mockRejectedValue(failure);

    await expect(fetchWorkData("user-1", ["calendar_events"])).rejects.toBe(failure);
  });

  // 조회 결과와 같은 순서로 만든다: 과거는 최근 순, 예정은 가까운 순.
  const pastRows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `past-${i + 1}` }));
  const upcomingRows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `next-${i + 1}` }));

  it("과거와 예정을 각각 최대 500건 조회해 날짜 오름차순으로 합친다", async () => {
    getUpcomingEventsMock.mockResolvedValue([{ date: "2026-12-30" }, { date: "2027-01-05" }]);
    getPastEventsMock.mockResolvedValue([{ date: "2026-12-29" }, { date: "2026-11-01" }]);

    const result = await fetchWorkData("user-1", ["calendar_events"]);

    expect(getUpcomingEventsMock).toHaveBeenCalledWith("user-1", "2026-12-30", 500);
    expect(getPastEventsMock).toHaveBeenCalledWith("user-1", "2026-12-30", 500);
    expect(JSON.parse(result)).toEqual({
      calendar_events: [
        { date: "2026-11-01" },
        { date: "2026-12-29" },
        { date: "2026-12-30" },
        { date: "2027-01-05" },
      ],
    });
  });

  it.each([
    { past: 300, upcoming: 10, usedPast: 300, usedUpcoming: 10 },
    { past: 10, upcoming: 450, usedPast: 10, usedUpcoming: 450 },
    { past: 300, upcoming: 600, usedPast: 100, usedUpcoming: 400 },
    { past: 600, upcoming: 0, usedPast: 500, usedUpcoming: 0 },
  ])("과거 $past건, 예정 $upcoming건이면 과거 $usedPast건과 예정 $usedUpcoming건을 전달한다", async (c) => {
    getPastEventsMock.mockResolvedValue(pastRows(c.past));
    getUpcomingEventsMock.mockResolvedValue(upcomingRows(c.upcoming));

    const result = await fetchWorkData("user-1", ["calendar_events"]);

    expect(JSON.parse(result).calendar_events).toEqual([
      ...pastRows(c.usedPast).reverse(),
      ...upcomingRows(c.usedUpcoming),
    ]);
  });
});
