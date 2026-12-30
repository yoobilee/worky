import { beforeEach, describe, expect, it, vi } from "vitest";

const { createClientMock } = vi.hoisted(() => ({
  createClientMock: vi.fn(),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: createClientMock,
}));

import {
  deleteEvent,
  getEventsInRange,
  getPastEvents,
  getUpcomingEvents,
  updateEvent,
} from "./calendar";

function mockMutationResult(result: { data: unknown; error: unknown }) {
  const query = {
    update: vi.fn(),
    delete: vi.fn(),
    eq: vi.fn(),
    select: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue(result),
  };
  query.update.mockReturnValue(query);
  query.delete.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.select.mockReturnValue(query);
  createClientMock.mockReturnValue({
    from: vi.fn().mockReturnValue(query),
  });
  return query;
}

function mockReadResult(result: { data: unknown; error: unknown }) {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    gte: vi.fn(),
    lt: vi.fn(),
    lte: vi.fn(),
    order: vi.fn(),
    limit: vi.fn().mockResolvedValue(result),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.gte.mockReturnValue(query);
  query.lt.mockReturnValue(query);
  query.lte.mockReturnValue(query);
  // getEventsInRange는 order()가 마지막 호출이라 반환값을 바로 await할 수 있어야 한다.
  query.order.mockReturnValue(Object.assign(Promise.resolve(result), query));
  createClientMock.mockReturnValue({
    from: vi.fn().mockReturnValue(query),
  });
  return query;
}

describe("calendar event mutations", () => {
  beforeEach(() => {
    createClientMock.mockReset();
  });

  it("수정 요청의 Supabase 오류를 호출부로 전달한다", async () => {
    const databaseError = { message: "forced update failure" };
    mockMutationResult({ data: null, error: databaseError });

    await expect(
      updateEvent("user-1", "event-1", { title: "수정" }),
    ).rejects.toBe(databaseError);
  });

  it("RLS 등으로 수정된 행이 0건이면 실패한다", async () => {
    mockMutationResult({ data: null, error: null });

    await expect(
      updateEvent("user-1", "event-1", { title: "수정" }),
    ).rejects.toThrow("Calendar event update affected no rows.");
  });

  it("삭제 요청의 Supabase 오류를 호출부로 전달한다", async () => {
    const databaseError = { message: "forced delete failure" };
    mockMutationResult({ data: null, error: databaseError });

    await expect(deleteEvent("user-1", "event-1")).rejects.toBe(databaseError);
  });

  it("RLS 등으로 삭제된 행이 0건이면 실패한다", async () => {
    const query = mockMutationResult({ data: null, error: null });

    await expect(deleteEvent("user-1", "event-1")).rejects.toThrow(
      "Calendar event delete affected no rows.",
    );
    expect(query.eq).toHaveBeenNthCalledWith(1, "id", "event-1");
    expect(query.eq).toHaveBeenNthCalledWith(2, "user_id", "user-1");
  });
});

describe("calendar event reads", () => {
  beforeEach(() => {
    createClientMock.mockReset();
  });

  it("does not include the owner ID in returned calendar data", async () => {
    const query = mockReadResult({ data: [], error: null });

    await getUpcomingEvents("user-1", "2026-12-30", 500);
    await getPastEvents("user-1", "2026-12-30", 100);

    expect(query.select.mock.calls).toEqual([
      ["id, date, title, time, location, location_url, description, recurrence_group_id"],
      ["id, date, title, time, location, location_url, description, recurrence_group_id"],
    ]);
    expect(query.eq.mock.calls).toEqual([["user_id", "user-1"], ["user_id", "user-1"]]);
  });

  it("예정 일정은 기준일부터 날짜 오름차순으로 개수를 제한해 조회한다", async () => {
    const query = mockReadResult({ data: [], error: null });

    await getUpcomingEvents("user-1", "2026-12-30", 500);

    expect(query.gte).toHaveBeenCalledWith("date", "2026-12-30");
    expect(query.lt).not.toHaveBeenCalled();
    expect(query.order).toHaveBeenCalledWith("date");
    expect(query.limit).toHaveBeenCalledWith(500);
  });

  it("과거 일정은 기준일 전날부터 최근 순으로 개수를 제한해 조회한다", async () => {
    const query = mockReadResult({ data: [], error: null });

    await getPastEvents("user-1", "2026-12-30", 100);

    expect(query.lt).toHaveBeenCalledWith("date", "2026-12-30");
    expect(query.gte).not.toHaveBeenCalled();
    expect(query.order).toHaveBeenCalledWith("date", { ascending: false });
    expect(query.limit).toHaveBeenCalledWith(100);
  });

  it.each([
    ["getUpcomingEvents", () => getUpcomingEvents("user-1", "2026-12-30", 500)],
    ["getPastEvents", () => getPastEvents("user-1", "2026-12-30", 500)],
    ["getEventsInRange", () => getEventsInRange("user-1", "2026-12-01", "2026-12-31")],
  ])("%s는 조회 오류를 빈 목록으로 바꾸지 않고 던진다", async (_name, read) => {
    const databaseError = { message: "forced read failure" };
    mockReadResult({ data: null, error: databaseError });

    await expect(read()).rejects.toBe(databaseError);
  });
});
