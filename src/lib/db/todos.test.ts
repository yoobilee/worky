import { beforeEach, describe, expect, it, vi } from "vitest";

const { createClientMock } = vi.hoisted(() => ({ createClientMock: vi.fn() }));

vi.mock("@/lib/supabase/client", () => ({ createClient: createClientMock }));

import {
  deleteTodoFromRow,
  getPastTodoRows,
  getRowsByOriginalId,
  getTodos,
  updateTodoInRow,
  upsertTodos,
} from "./todos";

type Result = { data?: unknown; error: unknown };

// 조회 체인은 어느 지점에서 await해도 같은 결과를 준다.
function mockTodosTable(read: Result, write: Result = { error: null }) {
  const query: Record<string, unknown> = {};
  for (const method of ["select", "eq", "lt"]) query[method] = vi.fn(() => query);
  query.maybeSingle = vi.fn().mockResolvedValue(read);
  query.then = (resolve: (value: Result) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(read).then(resolve, reject);
  const upsert = vi.fn().mockResolvedValue(write);
  createClientMock.mockReturnValue({ from: vi.fn(() => ({ ...query, upsert })) });
  return upsert;
}

const databaseError = { message: "forced database failure" };
const todo = { id: "todo-1", text: "업무", completed: false, createdAt: 1 };

describe("할 일 조회와 저장", () => {
  beforeEach(() => {
    createClientMock.mockReset();
  });

  it.each([
    ["getTodos", () => getTodos("user-1", "2026-12-30")],
    ["getPastTodoRows", () => getPastTodoRows("user-1", "2026-12-30")],
    ["getRowsByOriginalId", () => getRowsByOriginalId("user-1", "todo-1")],
    ["updateTodoInRow", () => updateTodoInRow("user-1", "2026-12-30", "todo-1", true)],
    ["deleteTodoFromRow", () => deleteTodoFromRow("user-1", "2026-12-30", "todo-1")],
  ])("%s는 조회 오류를 던지고 저장하지 않는다", async (_name, run) => {
    const upsert = mockTodosTable({ data: null, error: databaseError });

    await expect(run()).rejects.toBe(databaseError);
    expect(upsert).not.toHaveBeenCalled();
  });

  it.each([
    ["upsertTodos", () => upsertTodos("user-1", "2026-12-30", [todo])],
    ["updateTodoInRow", () => updateTodoInRow("user-1", "2026-12-30", "todo-1", true)],
    ["deleteTodoFromRow", () => deleteTodoFromRow("user-1", "2026-12-30", "todo-1")],
  ])("%s는 저장 오류를 던진다", async (_name, run) => {
    mockTodosTable({ data: { todos: [todo] }, error: null }, { error: databaseError });

    await expect(run()).rejects.toBe(databaseError);
  });

  it("행이 없는 날짜는 오류가 아니라 빈 목록이다", async () => {
    mockTodosTable({ data: null, error: null });

    await expect(getTodos("user-1", "2026-12-30")).resolves.toEqual([]);
  });
});
