import { expect, test, type Page } from "@playwright/test";
import type { ScheduleAttempt } from "../../src/lib/db/schedule";

test.use({ serviceWorkers: "block", timezoneId: "Asia/Seoul" });

const source = "다음 주 화요일 오후 2시 기획 회의\n발표 준비\n추후 공지\n2월 30일 점검";
const schedules = [
  { content: "기획 회의", sourceDate: "다음 주 화요일 오후 2시", sourceText: "다음 주 화요일 오후 2시 기획 회의", date: "2026-12-22", time: "오후 2시", location: "회의실" },
  { content: "발표 준비", sourceDate: "내일", date: "2026-12-15" },
  { content: "추후 공지" },
  { content: "점검", sourceDate: "2월 30일", sourceText: "2월 30일 점검", date: "2027-02-30" },
];

async function setup(page: Page, language: "ko" | "en") {
  const writes: ScheduleAttempt[] = [];
  let prompt = "";
  await page.route("**/api/groq", route => {
    const body = route.request().postDataJSON();
    if (body.messages[0].content === "안녕") return route.fulfill({ json: { result: "ok" } });
    prompt = body.systemPrompt;
    return route.fulfill({ json: { result: JSON.stringify({ schedules }) } });
  });
  await page.route("**/rest/v1/**", route => {
    const request = route.request();
    const table = new URL(request.url()).pathname.split("/").pop();
    if (table === "calendar_events" && request.method() === "POST") {
      const event = request.postDataJSON();
      writes.push(event);
      if (event.title === "발표 준비" && writes.filter(item => item.title === event.title).length === 1) {
        return route.fulfill({ status: 400, json: { message: "Test failure" } });
      }
      return route.fulfill({ json: event });
    }
    const single = request.headers().accept?.includes("vnd.pgrst.object");
    const data = table === "user_settings" ? { language } : null;
    return route.fulfill({ json: single ? data : data ? [data] : [] });
  });
  await page.goto("/login");
  await page.getByRole("button", { name: "게스트로 체험하기" }).click();
  await page.waitForURL("/", { timeout: 25000 });
  await page.goto("/schedule");
  await expect(page.getByRole("button", { name: language === "ko" ? "일정 추출하기" : "Extract Events" })).toBeVisible();
  return { writes, prompt: () => prompt };
}

test("사용자 확인 전에는 개별·전체 저장을 막고 응답 후 각각 한 번만 저장", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let held = false;
  const userRoute = "**/auth/v1/user";
  await page.route(userRoute, async route => {
    if (new URL(page.url()).pathname === "/schedule") {
      held = true;
      await pending;
    }
    await route.continue();
  });

  const cards = page.getByRole("article");
  const single = cards.first().getByRole("button", { name: "일정 저장" });
  const bulk = page.getByRole("button", { name: "저장 가능한 2건 추가" });
  const login = page.getByText("로그인 후 이용해주세요.", { exact: true });
  let writes: ScheduleAttempt[];
  try {
    ({ writes } = await setup(page, "ko"));
    await page.locator("textarea").fill(source);
    await page.getByRole("button", { name: "일정 추출하기" }).click();
    await expect(cards).toHaveCount(4);
    await expect.poll(() => held).toBe(true);
    await expect(page.getByText("로그인 상태 확인 중…")).toBeVisible();
    // Editing stays available while the user request is held.
    await cards.nth(1).getByLabel("날짜").fill("");
    await cards.nth(2).getByLabel("날짜").fill("2027-01-02");
    await expect(single).toBeDisabled();
    await expect(bulk).toBeDisabled();
    await single.evaluate(button => (button as HTMLButtonElement).click());
    await bulk.evaluate(button => (button as HTMLButtonElement).click());
    await expect(login).toHaveCount(0);
    expect(writes).toHaveLength(0);
  } finally {
    release();
    await page.unroute(userRoute);
  }
  await expect(single).toBeEnabled();
  await expect(bulk).toBeEnabled();
  await expect(page.getByText("로그인 상태 확인 중…")).toHaveCount(0);
  await single.click();
  await expect(cards.first()).toContainText("저장되었습니다");
  await page.getByRole("button", { name: "저장 가능한 1건 추가" }).click();
  await expect(cards.nth(2)).toContainText("저장되었습니다");
  await expect(login).toHaveCount(0);
  expect(writes.map(row => row.title)).toEqual(["기획 회의", "추후 공지"]);
});

test("원문과 기준일 보존, 날짜 확인, 개별 저장과 전체 저장 재시도", async ({ page }) => {
  const requests = await setup(page, "ko");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (text: string) => sessionStorage.setItem("copy", text),
    } });
  });
  await page.clock.setFixedTime(new Date("2026-12-14T00:01:00+09:00"));
  const input = page.getByLabel("이메일 / 공지 / 메시지 붙여넣기");
  await input.fill(source);
  await input.press("Tab");
  await page.keyboard.press("Enter");
  const cards = page.getByRole("article");
  await expect(cards).toHaveCount(4);
  expect(requests.prompt()).toContain("오늘 날짜: 2026-12-14");
  const panel = page.getByRole("complementary", { name: "추출 당시 원문" });
  await expect(panel).toContainText("추출 기준일 2026-12-14");
  await expect(panel.locator("mark")).toHaveText(["다음 주 화요일 오후 2시", "2월 30일"]);
  await cards.first().getByRole("button", { name: "다음 주 화요일 오후 2시" }).press("Enter");
  await expect(panel.locator("mark[aria-current=true]")).toHaveText("다음 주 화요일 오후 2시");
  expect((await panel.boundingBox())!.x).toBeLessThan((await cards.first().boundingBox())!.x);
  await expect(cards.first().getByLabel("날짜")).toHaveValue("2026-12-22");
  await expect(cards.nth(1)).toContainText("원문에서 날짜 표현을 확인하지 못했어요");
  await expect(cards.nth(1).getByRole("button", { name: "내일" })).toHaveCount(0);
  await page.clock.setFixedTime(new Date("2026-12-15T00:01:00+09:00"));
  await input.fill("내일 변경된 원문");
  await expect(panel.getByRole("region")).toHaveText(source);
  await expect(panel).toContainText("추출 기준일 2026-12-14");
  for (const card of [cards.nth(2), cards.nth(3)]) {
    await expect(card.getByLabel("날짜")).toHaveValue("");
    await expect(card).toContainText("날짜 확인 필요");
    await expect(card.getByRole("button", { name: "일정 저장" })).toBeDisabled();
  }
  const corrected = cards.nth(2);
  await cards.first().getByLabel("날짜").fill("");
  await expect(cards.first().getByText("날짜 확인 필요")).toBeVisible();
  await expect(cards.first().getByRole("button", { name: "일정 저장" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "저장 가능한 1건 추가" })).toBeEnabled();
  await corrected.getByLabel("날짜").fill("2027-01-02");
  await corrected.getByLabel("시간").fill("14:30");
  await page.keyboard.press("Tab");
  await expect(corrected.getByRole("button", { name: "복사" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("copy"))).toContain("2027-01-02\n내용: 추후 공지\n시간: 14:30");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(corrected).toContainText("저장되었습니다");
  expect(requests.writes[0]).toMatchObject({ title: "추후 공지", date: "2027-01-02", time: "14:30" });
  await cards.first().getByLabel("날짜").fill("2026-12-24");
  await cards.first().getByLabel("시간").fill("16:00");
  await expect(cards.first()).toContainText("다음 주 화요일 오후 2시");
  await page.getByRole("button", { name: "저장 가능한 2건 추가" }).click();
  await expect(cards.first()).toContainText("저장되었습니다");
  expect(requests.writes.find(event => event.title === "기획 회의")).toMatchObject({ date: "2026-12-24", time: "16:00" });
  await expect(cards.nth(1)).toContainText("저장에 실패했습니다");
  await expect(page.getByText("저장 완료 2건 · 남은 일정 2건")).toBeVisible();
  await expect(cards.nth(1).getByRole("button", { name: "다시 저장" })).toBeEnabled();
  await page.getByRole("button", { name: "저장 가능한 1건 추가" }).click();
  await expect(cards.nth(1)).toContainText("저장되었습니다");
  await expect(cards.first().getByLabel("날짜")).toBeDisabled();
  await expect(page.getByRole("button", { name: "전체 일정 추가" })).toBeDisabled();
  expect(requests.writes.map(item => item.title).sort()).toEqual(["기획 회의", "발표 준비", "발표 준비", "추후 공지"].sort());
  const retries = requests.writes.filter(item => item.title === "발표 준비");
  expect(retries[1]).toEqual(retries[0]);
  expect(new Set(requests.writes.map(item => item.id)).size).toBe(3);
  await cards.last().getByLabel("날짜").fill("2027-02-28");
  await page.getByRole("button", { name: "저장 가능한 1건 추가" }).click();
  await expect(page.getByText("저장 완료 4건 · 남은 일정 0건")).toBeVisible();
  expect(requests.writes).toHaveLength(5);
  expect(requests.writes.at(-1)).toMatchObject({ title: "점검", date: "2027-02-28" });
});

test("전체 저장 중 중복 요청 차단과 같은 날짜 표현의 원문 구분", async ({ page }) => {
  const { writes } = await setup(page, "ko");
  const lines = ["내일 기획 회의", "내일 발표 준비"];
  await page.route("**/api/groq", route => route.fulfill({
    json: { result: JSON.stringify({ schedules: lines.map((line, i) => ({
      content: schedules[i].content, date: "2026-12-15", sourceDate: "내일", sourceText: line,
    })) }) },
  }));
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/rest/v1/calendar_events**", async route => {
    if (route.request().method() === "POST") await pending;
    await route.fallback();
  });
  await page.locator("textarea").fill(lines.join("\n" + "긴 원문입니다.\n".repeat(80)));
  await page.getByRole("button", { name: "일정 추출하기" }).click();
  const cards = page.getByRole("article");
  await expect(page.getByRole("heading", { name: "추출된 일정 2건" })).toBeFocused();
  await expect(page.getByRole("button", { name: "전체 일정 추가" })).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "전체 일정 추가" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("region", { name: "추출 당시 원문" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(cards.first().getByRole("button", { name: "내일" })).toBeFocused();
  await cards.last().getByRole("button", { name: "내일" }).press("Enter");
  await expect(page.locator("aside mark").nth(1)).toHaveAttribute("aria-current", "true");
  await expect(page.locator("aside mark").nth(1)).toBeInViewport();
  await expect(cards.last().getByRole("button", { name: "내일" })).toBeFocused();
  const bulk = page.getByRole("button", { name: "전체 일정 추가" });
  await bulk.dblclick();
  await expect(cards.first().getByRole("button", { name: "저장 중…" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "일정 추출하기" })).toBeDisabled();
  release();
  await expect(cards.last().getByRole("button", { name: "다시 저장" })).toBeEnabled();
  await cards.last().getByRole("button", { name: "다시 저장" }).click();
  await expect(page.getByRole("button", { name: "저장됨!" })).toHaveCount(3);
  expect(writes.filter(item => item.title === "기획 회의")).toHaveLength(1);
  expect(writes.filter(item => item.title === "발표 준비")).toHaveLength(2);
});

for (const order of ["개별→전체", "전체→개별", "개별→개별", "전체→전체"]) {
  test(`렌더링 전 동기 호출 차단 및 부분 실패 재시도: ${order}`, async ({ page }) => {
    const { writes } = await setup(page, "ko");
    await page.locator("textarea").fill(source);
    await page.getByRole("button", { name: "일정 추출하기" }).click();
    const cards = page.getByRole("article");
    await expect(cards).toHaveCount(4);
    const bulk = page.locator("section[aria-labelledby=schedule-results] > div:first-child > button");
    const single = cards.first().getByRole("button", { name: "일정 저장" });
    await expect(single).toBeEnabled();
    await expect(bulk).toBeEnabled();
    const one = await single.elementHandle();
    await bulk.evaluate((all, { one, order }) => {
      // Keep both clicks in one JS task, before React can disable the controls.
      for (const kind of order.split("→")) {
        (kind === "개별" ? one as HTMLButtonElement : all as HTMLButtonElement).click();
      }
    }, { one, order });
    await expect(cards.first()).toContainText("저장되었습니다");
    if (order.startsWith("개별")) {
      expect(writes.map(row => row.title)).toEqual(["기획 회의"]);
      await bulk.click();
    }
    await expect(cards.nth(1)).toContainText("저장에 실패했습니다");
    expect(writes).toHaveLength(2);
    await bulk.click();
    await expect(cards.nth(1)).toContainText("저장되었습니다");
    expect(writes.filter(row => row.title === "기획 회의")).toHaveLength(1);
    const attempts = writes.filter(row => row.title === "발표 준비");
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toEqual(attempts[1]);
  });
}

const foreignKeyViolation = { status: 409, json: { code: "23503", message: "foreign key violation" } };

test("최초 23503 거절 후 본인 행이 없으면 수정하고 새 UUID로 저장", async ({ page }) => {
  await setup(page, "ko");
  const writes: ScheduleAttempt[] = [];
  const reads: URLSearchParams[] = [];
  await page.route("**/rest/v1/calendar_events**", route => {
    const request = route.request();
    if (request.method() === "POST") {
      const event = request.postDataJSON();
      writes.push(event);
      return route.fulfill(writes.length === 1 ? foreignKeyViolation : { json: event });
    }
    expect(request.method()).toBe("GET");
    reads.push(new URL(request.url()).searchParams);
    return route.fulfill({ json: [] });
  });
  await page.locator("textarea").fill(source);
  await page.getByRole("button", { name: "일정 추출하기" }).click();
  const card = page.getByRole("article").first();
  await card.getByRole("button", { name: "일정 저장" }).click();
  await expect(card).toContainText("저장에 실패했습니다");
  expect(reads).toHaveLength(1);
  expect(reads[0].get("id")).toBe("eq." + writes[0].id);
  expect(reads[0].get("user_id")).toBe("eq." + writes[0].user_id);
  await expect(card.getByLabel("날짜")).toBeEnabled();
  await expect(card.getByLabel("시간")).toBeEnabled();
  await card.getByLabel("시간").fill("16:30");
  await card.getByRole("button", { name: "일정 저장" }).click();
  await expect(card).toContainText("저장되었습니다");
  expect(writes).toHaveLength(2);
  expect(writes[1].id).toMatch(/^[0-9a-f-]{36}$/);
  expect(writes[1].id).not.toBe(writes[0].id);
  expect(writes[1]).toEqual({ ...writes[0], id: writes[1].id, time: "16:30" });
});

test("23503 후 조회 실패와 23505 후 빈 조회는 모두 수정 잠금 유지", async ({ page }) => {
  await setup(page, "ko");
  const byId = new Map<string, string>();
  const lookups: string[] = [];
  await page.route("**/rest/v1/calendar_events**", route => {
    const request = route.request();
    if (request.method() === "POST") {
      const event: ScheduleAttempt = request.postDataJSON();
      byId.set("eq." + event.id, event.title);
      if (event.title === "기획 회의") return route.fulfill(foreignKeyViolation);
      return route.fulfill({ status: 409, json: { code: "23505", message: "duplicate key" } });
    }
    const id = new URL(request.url()).searchParams.get("id")!;
    expect(byId.has(id)).toBe(true);
    lookups.push(id);
    return byId.get(id) === "기획 회의"
      ? route.fulfill({ status: 403, json: { message: "Lookup unavailable" } })
      : route.fulfill({ json: [] });
  });
  await page.locator("textarea").fill(source);
  await page.getByRole("button", { name: "일정 추출하기" }).click();
  await page.getByRole("button", { name: "저장 가능한 2건 추가" }).click();
  for (const index of [0, 1]) {
    const card = page.getByRole("article").nth(index);
    await expect(card.getByRole("button", { name: "확인 후 재시도" })).toBeEnabled();
    await expect(card.getByLabel("날짜")).toBeDisabled();
    await expect(card.getByLabel("시간")).toBeDisabled();
  }
  expect(byId.size).toBe(2);
  expect(lookups.sort()).toEqual([...byId.keys()].sort());
});

// In-memory PostgREST double. Commit first, then drop only the HTTP response.
async function lostResponse(page: Page, scenario: "visible" | "offline" | "stale" | "conflict" | "bulk" | "retry-fk") {
  await setup(page, "ko");
  const rows = new Map<string, ScheduleAttempt>();
  const writes: ScheduleAttempt[] = [];
  const reads: URLSearchParams[] = [];
  await page.route("**/rest/v1/calendar_events**", async route => {
    const request = route.request();
    if (request.method() === "POST") {
      const event: ScheduleAttempt = request.postDataJSON();
      writes.push(event);
      if (scenario === "retry-fk" && writes.length === 2) return route.fulfill(foreignKeyViolation);
      if (scenario === "conflict" && !rows.size) rows.set(event.id, { ...event, time: "18:00" });
      if (rows.has(event.id)) {
        return route.fulfill({ status: 409, json: { code: "23505", message: "duplicate key" } });
      }
      rows.set(event.id, event);
      if (scenario === "bulk" && event.title === "발표 준비") return route.fulfill({ json: event });
      return route.abort("connectionreset");
    }
    expect(request.method()).toBe("GET");
    const query = new URL(request.url()).searchParams;
    reads.push(query);
    if (scenario === "retry-fk" && reads.length <= 3) return route.fulfill({ json: [] });
    if (reads.length === 1 && (scenario === "offline" || scenario === "stale" || scenario === "bulk")) {
      return route.fulfill({ status: 403, json: { message: "Lookup unavailable" } });
    }
    if (scenario === "stale" && reads.length === 2) return route.fulfill({ json: [] });
    const visible = [...rows.values()].filter(row =>
      query.get("id") === "eq." + row.id && query.get("user_id") === "eq." + row.user_id);
    return route.fulfill({ json: visible });
  });
  await page.locator("textarea").fill(source);
  await page.getByRole("button", { name: "일정 추출하기" }).click();
  const card = page.getByRole("article").first();
  await card.getByLabel("날짜").fill("2027-02-24");
  await card.getByLabel("시간").fill(" 15:05 ");
  if (scenario === "bulk") {
    await page.getByRole("button", { name: "저장 가능한 2건 추가" }).click();
  } else {
    await card.getByRole("button", { name: "일정 저장" }).click();
  }
  return { card, rows, writes, reads };
}

test("응답 유실 직후 본인 행을 확인해 추가 등록 없이 완료", async ({ page }) => {
  const { card, rows, writes, reads } = await lostResponse(page, "visible");
  await expect(card).toContainText("저장되었습니다");
  expect(rows.size).toBe(1);
  expect(writes).toHaveLength(1);
  expect(reads).toHaveLength(1);
});

test("전체 저장 중 응답이 유실된 카드만 다시 확인하고 성공한 카드는 건너뜀", async ({ page }) => {
  const { card, rows, writes, reads } = await lostResponse(page, "bulk");
  await expect(card).toContainText("저장 여부 확인 필요");
  await expect(page.getByRole("article").nth(1)).toContainText("저장되었습니다");
  await page.getByRole("button", { name: "저장 가능한 1건 추가" }).click();
  await expect(card).toContainText("저장되었습니다");
  expect(rows.size).toBe(2);
  expect(writes.map(row => row.title).sort()).toEqual(["기획 회의", "발표 준비"]);
  const first = writes.find(row => row.title === "기획 회의")!;
  expect(reads.map(query => query.get("id"))).toEqual(["eq." + first.id, "eq." + first.id]);
});

for (const mode of ["offline", "stale"] as const) {
  test(`저장 후 응답 유실과 조회 실패, 재시도 후에도 한 행만 유지: ${mode}`, async ({ page }) => {
    const { card, rows, writes, reads } = await lostResponse(page, mode);
    await expect(card).toContainText("저장 여부 확인 필요");
    expect(rows.size).toBe(1);
    await expect(card.getByLabel("날짜")).toBeDisabled();
    await expect(card.getByLabel("시간")).toBeDisabled();
    await card.getByRole("button", { name: "확인 후 재시도" }).click();
    await expect(card).toContainText("저장되었습니다");
    expect(writes[0].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(writes[0]).toMatchObject({ date: "2027-02-24", time: "15:05", location: "회의실" });
    expect(writes).toEqual(mode === "offline" ? [writes[0]] : [writes[0], writes[0]]);
    expect([...rows.values()]).toEqual([writes[0]]);
    expect(reads).toHaveLength(mode === "offline" ? 2 : 3);
    for (const query of reads) {
      expect(query.get("id")).toBe("eq." + writes[0].id);
      expect(query.get("user_id")).toBe("eq." + writes[0].user_id);
    }
  });
}

test("응답 유실 후 재시도 23503은 최초 저장을 부정하지 않고 원래 행을 다시 확인", async ({ page }) => {
  const { card, rows, writes, reads } = await lostResponse(page, "retry-fk");
  const retry = card.getByRole("button", { name: "확인 후 재시도" });
  await retry.click();
  await expect.poll(() => reads.length).toBe(3);
  await expect(retry).toBeEnabled();
  await expect(card).toContainText("저장 여부 확인 필요");
  await expect(card.getByLabel("날짜")).toBeDisabled();
  await expect(card.getByLabel("시간")).toBeDisabled();
  await retry.click();
  await expect(card).toContainText("저장되었습니다");
  expect(writes).toEqual([writes[0], writes[0]]);
  expect([...rows.values()]).toEqual([writes[0]]);
  expect(reads).toHaveLength(4);
  for (const query of reads) {
    expect(query.get("id")).toBe("eq." + writes[0].id);
    expect(query.get("user_id")).toBe("eq." + writes[0].user_id);
  }
});

test("ID가 같아도 시간이 다른 기존 행을 성공 처리하거나 덮어쓰지 않음", async ({ page }) => {
  const { card, rows, writes, reads } = await lostResponse(page, "conflict");
  await expect(card).toContainText("저장 여부 확인 필요");
  const retry = card.getByRole("button", { name: "확인 후 재시도" });
  await retry.click();
  await expect.poll(() => reads.length).toBe(2);
  await expect(retry).toBeEnabled();
  await expect(card).toContainText("저장 여부 확인 필요");
  expect(writes).toHaveLength(1);
  expect([...rows.values()]).toEqual([{ ...writes[0], time: "18:00" }]);
});

test("잘린 일정명은 근거 없음으로 표시하고 괄호 안의 부분 일치는 무시", async ({ page }) => {
  await setup(page, "ko");
  const lines = [
    "내일 팀 회의 자료 제출", "모레 팀 회의",
    "• 내일 회의 준비", "모레 회의",
    "내일 회의 (장소: 회의실 A)", "내일 점검 (점검표 지참)",
    "2월 30일 점검 " + "Worky".repeat(50),
  ];
  const events = [
    { content: "팀 회의", sourceDate: "내일", sourceText: "내일 팀 회의" },
    { content: "회의", sourceDate: "내일", sourceText: "• 내일 회의" },
    { content: "회의", sourceDate: "내일", sourceText: lines[4] },
    { content: "점검", sourceDate: "내일", sourceText: lines[5] },
    schedules[3],
  ];
  await page.route("**/api/groq", route => route.fulfill({
    json: { result: JSON.stringify({ schedules: events }) },
  }));
  const snapshot = lines.join("\n");
  await page.locator("textarea").fill(snapshot);
  await page.getByRole("button", { name: "일정 추출하기" }).click();
  const cards = page.getByRole("article");
  await expect(cards).toHaveCount(events.length);
  for (const index of [0, 1, 4]) {
    await expect(cards.nth(index)).toContainText("원문에서 날짜 표현을 확인하지 못했어요");
  }
  await expect(page.locator("aside mark")).toHaveText(["내일", "내일"]);
  for (const index of [2, 3]) {
    await cards.nth(index).getByRole("button", { name: "내일" }).click();
    await expect(page.locator("aside mark[aria-current=true]"))
      .toHaveAttribute("id", "source-" + snapshot.indexOf(events[index].sourceText!));
  }
});

test("괄호와 조사를 원문에서 확인하고 근거가 불명확한 일정도 수정 가능", async ({ page }) => {
  await setup(page, "ko");
  const lines = [
    "내일 팀 회의 (자료 제출만 해당)", "모레 팀 회의 (실제 개최)",
    "내일 오전 10시에 팀 회의", "금요일에 점검",
    "내일 회의 (장소: 회의실 A, 준비물: 노트북)", "내일 점검 (점검표, 신분증 지참)",
  ];
  const events = [
    { content: "팀 회의", sourceDate: "내일", sourceText: "내일 팀 회의", date: "2026-12-16" },
    { content: "팀 회의", sourceDate: "내일 오전 10시", sourceText: lines[2] },
    { content: "점검", sourceDate: "금요일", sourceText: lines[3] },
    { content: "회의", sourceDate: "내일", sourceText: lines[4] },
    { content: "점검", sourceDate: "내일", sourceText: "내일 점검" },
  ];
  await page.route("**/api/groq", route => route.fulfill({
    json: { result: JSON.stringify({ schedules: events }) },
  }));
  const snapshot = lines.join("\n");
  await page.locator("textarea").fill(snapshot);
  await page.getByRole("button", { name: "일정 추출하기" }).click();
  const cards = page.getByRole("article");
  await expect(cards).toHaveCount(events.length);
  const marks = page.locator("aside mark");
  await expect(marks).toHaveText(["내일 오전 10시", "금요일", "내일", "내일"]);
  for (const [i, line] of lines.slice(2).entries()) {
    await expect(marks.nth(i)).toHaveAttribute("id", "source-" + snapshot.indexOf(line));
    await expect(cards.nth(i + 1).getByRole("button", { name: events[i + 1].sourceDate })).toBeVisible();
  }
  const card = cards.first();
  await expect(card).toContainText("원문에서 날짜 표현을 확인하지 못했어요");
  await expect(card.getByRole("heading")).toHaveText("팀 회의");
  await expect(card.getByLabel("날짜")).toHaveValue("2026-12-16");
  await card.getByLabel("날짜").fill("2026-12-17");
  await card.getByLabel("시간").fill("14:00");
  await expect(card.getByLabel("날짜")).toHaveValue("2026-12-17");
  await expect(card.getByLabel("시간")).toHaveValue("14:00");
  await expect(card.getByRole("button", { name: "일정 저장" })).toBeEnabled();
});

test("영문, 다크 모드, 길게 이어지는 원문과 키보드 이동", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("worky-theme", "dark"));
  await setup(page, "en");
  const longText = "(준비물: " + "Worky".repeat(50) + ")";
  await page.locator("textarea").fill(source + " " + longText);
  await page.getByRole("button", { name: "Extract Events" }).click();
  const card = page.getByRole("article").last();
  await expect(card).toContainText("Date needs review");
  await expect(page.locator("html")).toHaveClass(/dark/);
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    if (width < 768) {
      const toggle = card.locator("summary");
      await toggle.focus();
      await page.keyboard.press("Enter");
      await expect(card.locator("blockquote")).toHaveText("2월 30일 점검 " + longText);
      await expect(card.locator("mark")).toHaveText("2월 30일");
      await page.keyboard.press("Tab");
      await expect(card.getByLabel("Date", { exact: true })).toBeFocused();
      await expect(card.getByLabel("Date", { exact: true })).toHaveCSS("outline-style", "solid");
    }
    expect(await page.locator("main, article, blockquote, aside [role=region]").evaluateAll(nodes =>
      nodes.every(node => node.scrollWidth <= node.clientWidth)
    )).toBeTruthy();
    if (width < 768) await card.locator("summary").press("Enter");
  }
});
