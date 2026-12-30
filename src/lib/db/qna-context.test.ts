import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUpcomingEventsMock, getPastEventsMock } = vi.hoisted(() => ({
  getUpcomingEventsMock: vi.fn(),
  getPastEventsMock: vi.fn(),
}));

vi.mock("./calendar", () => ({
  getEventQueryStartDate: () => "2026-12-30",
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
  });

  it("예정 400건과 과거 100건을 조회해 날짜 오름차순으로 합친다", async () => {
    getUpcomingEventsMock.mockResolvedValue([{ date: "2026-12-30" }, { date: "2027-01-05" }]);
    getPastEventsMock.mockResolvedValue([{ date: "2026-12-29" }, { date: "2026-11-01" }]);

    const result = await fetchWorkData("user-1", ["calendar_events"]);

    expect(getUpcomingEventsMock).toHaveBeenCalledWith("user-1", "2026-12-30", 400);
    expect(getPastEventsMock).toHaveBeenCalledWith("user-1", "2026-12-30", 100);
    expect(JSON.parse(result)).toEqual({
      calendar_events: [
        { date: "2026-11-01" },
        { date: "2026-12-29" },
        { date: "2026-12-30" },
        { date: "2027-01-05" },
      ],
    });
  });
});
