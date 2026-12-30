import { expect, test } from "@playwright/test";
import { workspace } from "./fixtures/workspace";

// 일정 조회를 모두 가로채므로 실제 DB를 읽거나 쓰지 않는다.
test("늦게 도착한 이전 달 응답이 현재 달 일정을 덮어쓰지 않는다", async ({ page }) => {
  await workspace(page);

  let releaseOctober = () => {};
  const octoberGate = new Promise<void>(resolve => { releaseOctober = resolve; });
  await page.route("**/rest/v1/calendar_events**", async route => {
    if (route.request().method() !== "GET") return route.abort("blockedbyclient");
    const from = new URL(route.request().url()).searchParams.getAll("date")
      .find(value => value.startsWith("gte."))?.slice(4);
    if (from === "2026-10-01") await octoberGate;
    const rows: Record<string, unknown[]> = {
      "2026-10-01": [{ id: "oct", date: "2026-10-15", title: "10월 일정" }],
      "2026-11-01": [{ id: "nov", date: "2026-11-16", title: "11월 일정" }],
    };
    await route.fulfill({ json: rows[from ?? ""] ?? [] });
  });
  const monthRequest = (from: string) => page.waitForRequest(request =>
    request.url().includes("/rest/v1/calendar_events") &&
    new URL(request.url()).searchParams.getAll("date").includes(`gte.${from}`));

  await page.locator('.wk-rail-nav a[href="/calendar"]').click();
  await expect(page).toHaveURL(/\/calendar$/);
  const next = page.getByRole("button", { name: "다음 달" });

  const octoberRequest = monthRequest("2026-10-01");
  await next.click();
  const october = await octoberRequest;
  await next.click();
  // 11월의 일정이 있는 날짜를 선택해 목록에 제목이 보이는 상태를 만든다.
  await page.locator('[data-calendar-date="2026-11-16"]').click();
  await expect(page.getByText("11월 일정").first()).toBeVisible();

  releaseOctober();
  await (await october.response())!.finished();
  // 응답이 화면에 반영될 시간을 준다. 반영되지 않아야 하므로 기다릴 대상이 없다.
  await page.waitForTimeout(1000);
  await expect(page.getByText("11월 일정").first()).toBeVisible();
});
