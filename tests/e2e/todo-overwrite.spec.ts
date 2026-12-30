import { expect, test, type Page } from "@playwright/test";
import { workspace } from "./fixtures/workspace";

// 할 일 요청은 모두 아래 메모리 저장소가 응답하므로 실제 DB를 읽거나 쓰지 않는다.
test.use({ timezoneId: "Asia/Seoul" });

type Item = { id: string; text: string; completed: boolean; createdAt: number; carriedOver?: boolean; originalDate?: string; originalId?: string };
type Save = { date: string; todos: Item[] };

const TODAY = "2026-09-27"; // workspace()가 고정하는 날짜
const YESTERDAY = "2026-09-26";
const TWO_DAYS_AGO = "2026-09-25";
const loadError = "할 일을 불러오지 못했어요. 새로고침해 다시 확인해 주세요.";
const saveError = "할 일 저장에 실패했습니다.";
const failure = { status: 500, json: { message: "forced failure" } };

const item = (id: string, text: string, extra: Partial<Item> = {}): Item => ({ id, text, completed: false, createdAt: 1, ...extra });
const done = (id: string, text: string) => item(id, text, { completed: true });
const summary = (saves: Save[]) => saves.map(({ date, todos }) => ({ date, texts: todos.map(todo => todo.text) }));

function gate() {
  let open = () => {};
  const opened = new Promise<void>(resolve => { open = resolve; });
  return { open, opened };
}

// 조회 key: 날짜 하나는 "eq.날짜", 이월용 과거 조회는 "lt.날짜", 전체 조회는 "all"
async function mockTodos(page: Page, initial: Record<string, Item[]>) {
  const rows = new Map(Object.entries(initial));
  const saves: Save[] = [];
  const reads: string[] = [];
  const failedReads = new Set<string>();
  const failedSaves = new Set<string>();
  const readGates = new Map<string, Promise<void>>();
  const saveGates = new Map<string, Promise<void>>();
  await page.route("**/rest/v1/todos**", async route => {
    const request = route.request();
    if (request.method() !== "GET") {
      const { date, todos } = request.postDataJSON() as Save;
      saves.push({ date, todos });
      await saveGates.get(date);
      if (failedSaves.has(date)) return route.fulfill(failure);
      rows.set(date, todos);
      return route.fulfill({ status: 201, body: "" });
    }
    const key = new URL(request.url()).searchParams.get("date") ?? "all";
    reads.push(key);
    await readGates.get(key);
    if (failedReads.has(key)) return route.fulfill(failure);
    const [operator, date] = key.split(".");
    return route.fulfill({ json: [...rows]
      .filter(([rowDate]) => key === "all" || (operator === "lt" ? rowDate < date : rowDate === date))
      .map(([rowDate, todos]) => ({ date: rowDate, todos })) });
  });
  return { rows, saves, reads, failedReads, failedSaves, readGates, saveGates };
}

const openTodo = async (page: Page) => {
  await page.locator('.wk-rail-nav a[href="/todo"]').click();
  await expect(page).toHaveURL(/\/todo$/);
  await expect(input(page)).toBeVisible();
};
const input = (page: Page) => page.getByPlaceholder("새 할 일 추가...");
const addButton = (page: Page) => page.getByRole("button", { name: "추가", exact: true });
const previous = (page: Page) => page.getByRole("button", { name: "이전 날짜" });
const next = (page: Page) => page.getByRole("button", { name: "다음 날짜" });
const loadAlert = (page: Page) => page.getByRole("alert").filter({ hasText: loadError });
const row = (page: Page, text: string) => page.getByText(text, { exact: true })
  .locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' group ')][1]");
const toggle = (page: Page, text: string) => row(page, text).locator(":scope > button").first().click();
const add = async (page: Page, text: string) => {
  await input(page).fill(text);
  await addButton(page).click();
};
// 저장되지 않아야 하는 경우에는 기다릴 대상이 없다.
const settle = (page: Page) => page.waitForTimeout(700);

test("오늘 할 일 조회가 실패하면 실패를 알리고 아무것도 저장하지 않는다", async ({ page }) => {
  await workspace(page);
  const todos = await mockTodos(page, { [TODAY]: [item("a", "오늘 업무")] });
  todos.failedReads.add(`eq.${TODAY}`);
  await openTodo(page);
  await settle(page);

  expect(summary(todos.saves)).toEqual([]);
  await expect(loadAlert(page)).toBeVisible();
  await expect(page.getByText("할 일이 없습니다")).toHaveCount(0);
  await expect(input(page)).toBeDisabled();
  await expect(addButton(page)).toBeDisabled();
});

test("옮긴 날짜의 조회가 실패해도 저장하지 않고 다른 날짜로 옮기면 문구가 사라진다", async ({ page }) => {
  await workspace(page);
  const todos = await mockTodos(page, {
    [TODAY]: [item("a", "오늘 업무")], [YESTERDAY]: [done("b", "어제 업무")], [TWO_DAYS_AGO]: [done("c", "그제 업무")],
  });
  todos.failedReads.add(`eq.${YESTERDAY}`);
  await openTodo(page);
  await expect(page.getByText("오늘 업무")).toBeVisible();
  await previous(page).click();
  await settle(page);

  expect(summary(todos.saves)).toEqual([]);
  await expect(loadAlert(page)).toBeVisible();
  await expect(page.getByText("오늘 업무")).toHaveCount(0);
  await expect(addButton(page)).toBeDisabled();

  await previous(page).click();
  await expect(page.getByText("그제 업무")).toBeVisible();
  await expect(loadAlert(page)).toHaveCount(0);
  await add(page, "그제 추가");
  await expect.poll(() => summary(todos.saves)).toEqual([{ date: TWO_DAYS_AGO, texts: ["그제 업무", "그제 추가"] }]);
});

test("날짜를 옮기는 동안에는 편집할 수 없고 이전 날짜의 목록이 새 날짜에 저장되지 않는다", async ({ page }) => {
  await workspace(page);
  const todos = await mockTodos(page, { [TODAY]: [item("a", "오늘 업무")], [YESTERDAY]: [done("b", "어제 업무")] });
  const loading = gate();
  todos.readGates.set(`eq.${YESTERDAY}`, loading.opened);
  await openTodo(page);
  await expect(page.getByText("오늘 업무")).toBeVisible();
  await input(page).fill("이동 중 추가");
  await previous(page).click();
  await expect.poll(() => todos.reads).toContain(`eq.${YESTERDAY}`);
  await addButton(page).click({ force: true });
  await settle(page);

  expect(summary(todos.saves)).toEqual([]);
  await expect(page.getByText("오늘 업무")).toHaveCount(0);
  await expect(page.getByText("할 일이 없습니다")).toHaveCount(0);
  await expect(addButton(page)).toBeDisabled();

  loading.open();
  await expect(page.getByText("어제 업무")).toBeVisible();
  // 입력하던 글은 남아 있고, 조회가 끝나면 그 날짜에 추가된다.
  await addButton(page).click();
  await expect.poll(() => summary(todos.saves)).toEqual([{ date: YESTERDAY, texts: ["어제 업무", "이동 중 추가"] }]);
});

test("날짜를 연속으로 넘길 때 늦게 온 응답은 화면과 저장에 반영되지 않는다", async ({ page }) => {
  await workspace(page);
  const todos = await mockTodos(page, {
    [TODAY]: [item("a", "오늘 업무")], [YESTERDAY]: [done("b", "어제 업무")], [TWO_DAYS_AGO]: [done("c", "그제 업무")],
  });
  const slow = gate();
  todos.readGates.set(`eq.${YESTERDAY}`, slow.opened);
  await openTodo(page);
  await expect(page.getByText("오늘 업무")).toBeVisible();
  await previous(page).click();
  await expect.poll(() => todos.reads).toContain(`eq.${YESTERDAY}`);
  await previous(page).click();
  await expect(page.getByText("그제 업무")).toBeVisible();
  slow.open();
  await settle(page);

  expect(summary(todos.saves)).toEqual([]);
  await expect(page.getByText("그제 업무")).toBeVisible();
  await expect(page.getByText("어제 업무")).toHaveCount(0);
  await toggle(page, "그제 업무");
  await expect.poll(() => todos.saves).toEqual([{ date: TWO_DAYS_AGO, todos: [item("c", "그제 업무")] }]);
});

test("늦게 실패한 이전 날짜의 조회는 현재 날짜에 오류를 표시하지 않는다", async ({ page }) => {
  await workspace(page);
  const todos = await mockTodos(page, { [TODAY]: [item("a", "오늘 업무")], [TWO_DAYS_AGO]: [done("c", "그제 업무")] });
  const slow = gate();
  todos.readGates.set(`eq.${YESTERDAY}`, slow.opened);
  todos.failedReads.add(`eq.${YESTERDAY}`);
  await openTodo(page);
  await previous(page).click();
  await expect.poll(() => todos.reads).toContain(`eq.${YESTERDAY}`);
  await previous(page).click();
  await expect(page.getByText("그제 업무")).toBeVisible();
  slow.open();
  await settle(page);

  await expect(page.getByText("그제 업무")).toBeVisible();
  await expect(loadAlert(page)).toHaveCount(0);
  await expect(addButton(page)).toBeVisible();
});

test("이동 직전의 변경은 원래 날짜에 저장되고 돌아왔을 때 저장이 끝난 목록을 보여 준다", async ({ page }) => {
  await workspace(page);
  const todos = await mockTodos(page, { [TODAY]: [item("a", "오늘 업무")], [YESTERDAY]: [done("b", "어제 업무")] });
  const saving = gate();
  todos.saveGates.set(TODAY, saving.opened);
  await openTodo(page);
  await add(page, "이동 직전 추가");
  await previous(page).click();
  await next(page).click();
  await settle(page);
  expect(summary(todos.saves)).toEqual([{ date: TODAY, texts: ["오늘 업무", "이동 직전 추가"] }]);

  // 저장이 끝나기 전의 목록을 읽어 와 편집하면 방금 저장한 항목이 사라진다.
  saving.open();
  await expect(page.getByText("이동 직전 추가")).toBeVisible();
  await add(page, "돌아와서 추가");
  await expect.poll(() => summary(todos.saves).at(-1))
    .toEqual({ date: TODAY, texts: ["오늘 업무", "이동 직전 추가", "돌아와서 추가"] });
  expect(todos.saves).toHaveLength(2);
});

test("이월은 오늘 날짜에 한 번만 저장된다", async ({ page }) => {
  await workspace(page);
  const todos = await mockTodos(page, {
    [TODAY]: [item("a", "오늘 업무")], [YESTERDAY]: [item("b", "남은 업무"), done("c", "끝낸 업무")],
  });
  await openTodo(page);
  await expect(page.getByText("남은 업무")).toBeVisible();
  await settle(page);

  expect(summary(todos.saves)).toEqual([{ date: TODAY, texts: ["남은 업무", "오늘 업무"] }]);
  expect(todos.saves[0].todos[0]).toMatchObject({ carriedOver: true, originalDate: YESTERDAY, originalId: "b", completed: false });
});

test("이월할 과거 항목 조회가 실패하면 오늘 목록을 저장하지 않는다", async ({ page }) => {
  await workspace(page);
  const todos = await mockTodos(page, { [TODAY]: [item("a", "오늘 업무")], [YESTERDAY]: [item("b", "남은 업무")] });
  todos.failedReads.add(`lt.${TODAY}`);
  await openTodo(page);
  await settle(page);

  expect(summary(todos.saves)).toEqual([]);
  await expect(loadAlert(page)).toBeVisible();
  await expect(addButton(page)).toBeDisabled();
});

test("이월 저장이 실패하면 저장된 것처럼 보여 주지 않는다", async ({ page }) => {
  await workspace(page);
  const todos = await mockTodos(page, { [TODAY]: [item("a", "오늘 업무")], [YESTERDAY]: [item("b", "남은 업무")] });
  todos.failedSaves.add(TODAY);
  await openTodo(page);
  await settle(page);

  await expect(loadAlert(page)).toBeVisible();
  await expect(page.getByText("남은 업무")).toHaveCount(0);
  expect(todos.saves).toHaveLength(1);
});

test("이월 조회 중에 날짜를 옮기면 늦은 이월을 저장하지 않는다", async ({ page }) => {
  await workspace(page);
  const todos = await mockTodos(page, {
    [TODAY]: [item("a", "오늘 업무")], [YESTERDAY]: [item("b", "남은 업무")], [TWO_DAYS_AGO]: [done("c", "그제 업무")],
  });
  await openTodo(page);
  await expect(page.getByText("남은 업무")).toBeVisible();
  await previous(page).click();
  await expect(page.getByText("남은 업무")).toBeVisible();
  todos.rows.set(TODAY, [item("a", "오늘 업무")]);
  await settle(page);
  todos.saves.length = 0;
  todos.reads.length = 0;
  const slow = gate();
  todos.readGates.set(`lt.${TODAY}`, slow.opened);
  await next(page).click();
  await expect.poll(() => todos.reads).toContain(`lt.${TODAY}`);
  await previous(page).click();
  await expect(page.getByText("남은 업무")).toBeVisible();
  slow.open();
  await settle(page);

  expect(summary(todos.saves)).toEqual([]);
});

test("할 일 저장이 실패하면 안내한다", async ({ page }) => {
  await workspace(page);
  const todos = await mockTodos(page, { [TODAY]: [item("a", "오늘 업무")] });
  todos.failedSaves.add(TODAY);
  await openTodo(page);
  await expect(page.getByText("오늘 업무")).toBeVisible();
  await expect(page.getByText(saveError)).toHaveCount(0);
  await add(page, "저장 실패 업무");

  await expect(page.getByText(saveError)).toBeVisible();
});

test("이월 항목을 체크할 때 원본 동기화가 실패하면 안내한다", async ({ page }) => {
  await workspace(page);
  const todos = await mockTodos(page, {
    [TODAY]: [item("copy", "이월 업무", { carriedOver: true, originalDate: YESTERDAY, originalId: "b" })],
    [YESTERDAY]: [item("b", "이월 업무")],
  });
  todos.failedReads.add(`eq.${YESTERDAY}`);
  await openTodo(page);
  await toggle(page, "이월 업무");

  await expect(page.getByText(saveError)).toBeVisible();
  expect(todos.saves.map(save => save.date)).not.toContain(YESTERDAY);
});

test("원본을 체크할 때 이월 항목 동기화가 실패하면 안내한다", async ({ page }) => {
  await workspace(page);
  const todos = await mockTodos(page, { [TODAY]: [item("a", "오늘 업무")] });
  todos.failedReads.add("all");
  await openTodo(page);
  await toggle(page, "오늘 업무");

  await expect(page.getByText(saveError)).toBeVisible();
});

test("원본을 완료하고 바로 오늘로 옮겨도 이월 항목이 정리된 목록을 보여 준다", async ({ page }) => {
  await workspace(page);
  const todos = await mockTodos(page, {
    [TODAY]: [item("copy", "이월 업무", { carriedOver: true, originalDate: YESTERDAY, originalId: "b" }), item("a", "오늘 업무")],
    [YESTERDAY]: [item("b", "이월 업무")],
  });
  await openTodo(page);
  await expect(page.getByText("오늘 업무")).toBeVisible();
  await previous(page).click();
  await expect(page.getByText("오늘 업무")).toHaveCount(0);
  const syncing = gate();
  todos.readGates.set("all", syncing.opened);
  await toggle(page, "이월 업무");
  await expect.poll(() => todos.reads).toContain("all");
  await next(page).click();
  syncing.open();

  await expect(page.getByText("오늘 업무")).toBeVisible();
  await expect(page.getByText("이월 업무")).toHaveCount(0);
  expect(todos.rows.get(TODAY)).toEqual([item("a", "오늘 업무")]);
  expect(todos.rows.get(YESTERDAY)).toEqual([done("b", "이월 업무")]);
});

test("홈은 할 일 조회만 실패하면 할 일 영역에만 실패를 표시한다", async ({ page }) => {
  await workspace(page);
  const todos = await mockTodos(page, {});
  todos.failedReads.add(`eq.${TODAY}`);
  await page.reload();

  const tasks = page.getByRole("region", { name: "오늘의 할 일" });
  await expect(tasks.getByRole("alert")).toHaveText(loadError);
  await expect(tasks.getByText("오늘 할 일이 없어요")).toHaveCount(0);
  await expect(page.getByText("오늘 등록된 할 일이 없어요")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "다가오는 일정" }).getByText("제품 개편 방향 검토")).toBeVisible();
  await expect(page.getByText("업무를 불러오지 못했어요")).toHaveCount(0);
});
