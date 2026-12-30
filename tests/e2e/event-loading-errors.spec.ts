import { expect, test, type Page } from "@playwright/test";
import { workspace } from "./fixtures/workspace";

// 일정·할 일·거래처 조회를 가로채고 쓰기는 fixture가 대신 응답하므로 실제 DB를 읽거나 쓰지 않는다.
// CI 러너는 UTC이므로 날짜 기준을 검증하려면 시간대를 고정해야 한다.
test.use({ timezoneId: "Asia/Seoul" });

const failure = { status: 500, json: { message: "forced read failure" } };
const eventsLoadError = "일정을 불러오지 못했어요. 새로고침해 다시 확인해 주세요.";
const notificationKey = "worky_notif_sent_date";

const goToCalendar = async (page: Page) => {
  await page.locator('.wk-rail-nav a[href="/calendar"]').click();
  await expect(page).toHaveURL(/\/calendar$/);
};

test("한국 시간 새벽에 홈은 오늘 날짜의 할 일과 일정을 조회한다", async ({ page }) => {
  await workspace(page);
  // UTC로는 2026-09-26 18:00이다.
  await page.clock.setFixedTime(new Date("2026-09-27T03:00:00+09:00"));
  await page.route("**/rest/v1/calendar_events**", route => route.request().method() !== "GET"
    ? route.abort("blockedbyclient")
    : route.fulfill({ json: [
      { id: "yesterday", date: "2026-09-26", time: "10:00", title: "어제 일정" },
      { id: "today", date: "2026-09-27", time: "10:00", title: "오늘 새벽 확인 일정" },
    ] }));
  const todoRequest = page.waitForRequest(request =>
    request.method() === "GET" && request.url().includes("/rest/v1/todos"));
  const eventRequest = page.waitForRequest(request =>
    request.method() === "GET" && request.url().includes("/rest/v1/calendar_events"));

  await page.reload();

  expect(new URL((await todoRequest).url()).searchParams.get("date")).toBe("eq.2026-09-27");
  expect(new URL((await eventRequest).url()).searchParams.get("date")).toBe("gte.2026-09-27");
  const schedule = page.getByRole("region", { name: "다가오는 일정" });
  await expect(schedule.getByText("오늘 새벽 확인 일정")).toBeVisible();
  await expect(schedule.getByText("어제 일정")).toHaveCount(0);
});

test("일정 조회가 실패해도 홈의 다른 정보는 보이고 알림 확인은 미룬다", async ({ page }) => {
  const { settings } = await workspace(page);
  Object.assign(settings.menu_settings as Record<string, boolean>, { "/clients": true });
  await page.route("**/rest/v1/clients**", route => route.fulfill({ json: [
    { id: "client-1", name: "만료예정상사", contract_start: "2026-09-25", contract_days: 3 },
  ] }));
  await page.route("**/rest/v1/calendar_events**", route => route.fulfill(failure));
  await page.evaluate(key => localStorage.removeItem(key), notificationKey);

  await page.reload();

  const schedule = page.getByRole("region", { name: "다가오는 일정" });
  await expect(schedule.getByRole("alert")).toHaveText(eventsLoadError);
  await expect(schedule.getByText("예정된 일정이 없어요")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "오늘의 할 일" }).getByText("신규 서비스 제안서 검토 의견 정리하기")).toBeVisible();
  await expect(page.locator("#worky-focus")).toContainText("만료예정상사");
  expect(await page.evaluate(key => localStorage.getItem(key), notificationKey)).toBeNull();
});

test("캘린더는 조회 실패를 알리고 다음 조회가 성공하면 문구를 없앤다", async ({ page }) => {
  await workspace(page);
  await page.route("**/rest/v1/calendar_events**", route => {
    const from = new URL(route.request().url()).searchParams.getAll("date")
      .find(value => value.startsWith("gte."));
    return route.fulfill(from === "gte.2026-09-01" ? failure : { json: [] });
  });
  await goToCalendar(page);
  const alert = page.getByRole("alert").filter({ hasText: eventsLoadError });
  await expect(alert).toBeVisible();

  await page.locator('[data-calendar-date="2026-09-15"]').click();
  await expect(page.getByRole("button", { name: "일정 추가" }).first()).toBeVisible();
  await expect(page.getByText("등록된 일정이 없습니다.")).toHaveCount(0);

  await page.getByRole("button", { name: "다음 달" }).click();
  await expect(alert).toHaveCount(0);
});

test("늦게 실패한 이전 달 요청은 현재 달에 오류를 표시하지 않는다", async ({ page }) => {
  await workspace(page);
  let releaseOctober = () => {};
  const octoberGate = new Promise<void>(resolve => { releaseOctober = resolve; });
  await page.route("**/rest/v1/calendar_events**", async route => {
    const from = new URL(route.request().url()).searchParams.getAll("date")
      .find(value => value.startsWith("gte."));
    if (from === "gte.2026-10-01") {
      await octoberGate;
      return route.fulfill(failure);
    }
    return route.fulfill({ json: from === "gte.2026-11-01"
      ? [{ id: "nov", date: "2026-11-16", title: "11월 일정" }] : [] });
  });
  await goToCalendar(page);
  const next = page.getByRole("button", { name: "다음 달" });

  const octoberRequest = page.waitForRequest(request =>
    request.url().includes("/rest/v1/calendar_events") &&
    new URL(request.url()).searchParams.getAll("date").includes("gte.2026-10-01"));
  await next.click();
  const october = await octoberRequest;
  await next.click();
  await page.locator('[data-calendar-date="2026-11-16"]').click();
  await expect(page.getByText("11월 일정").first()).toBeVisible();

  releaseOctober();
  await (await october.response())!.finished();
  // 반영되지 않아야 하므로 기다릴 대상이 없다.
  await page.waitForTimeout(1000);
  await expect(page.getByRole("alert").filter({ hasText: eventsLoadError })).toHaveCount(0);
  await expect(page.getByText("11월 일정").first()).toBeVisible();
});

test("Q&A는 과거 일정 조회만 실패해도 답변하지 않고 실패를 안내한다", async ({ page }) => {
  await workspace(page);
  let answerRequests = 0;
  await page.route("**/api/groq", route => {
    if (route.request().postDataJSON().stream) {
      answerRequests += 1;
      return route.fulfill({ body: "일부 데이터로 만든 답변" });
    }
    return route.fulfill({ json: { result: JSON.stringify({ needsData: true, tables: ["calendar_events"] }) } });
  });
  await page.route("**/rest/v1/calendar_events**", route => {
    const past = new URL(route.request().url()).searchParams.getAll("date").some(value => value.startsWith("lt."));
    return route.fulfill(past ? failure : { json: [{ id: "next", date: "2026-09-28", title: "예정 일정" }] });
  });
  // 사용자 ID를 읽기 전에 보내면 데이터 조회를 건너뛰므로(#195) Q&A의 인증 응답을 기다린다.
  const userLoaded = page.waitForResponse("**/auth/v1/user");
  await page.locator('.wk-rail-nav a[href="/qa"]').click();
  await (await userLoaded).finished();
  await expect(page).toHaveURL(/\/qa$/);

  const input = page.locator("textarea");
  await input.fill("지난 일정 알려 줘");
  await input.press("Enter");

  await expect(page.getByRole("alert").filter({ hasText: "응답을 가져오는 데 실패했습니다." })).toBeVisible();
  // 로딩이 풀려야 다음 질문을 입력해 다시 보낼 수 있다.
  await input.fill("다시 질문");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  expect(answerRequests).toBe(0);
});
