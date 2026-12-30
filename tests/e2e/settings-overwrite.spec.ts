import { expect, test, type Page } from "@playwright/test";
import { workspace } from "./fixtures/workspace";

// 설정과 거래처 요청은 아래 대역이 응답하므로 실제 DB에 쓰지 않는다.
const SAVED_KEYS = ["결제일", "사업자번호"];
const settingsFail = "설정 저장에 실패했습니다.";
const clientAdded = "거래처가 추가됐습니다.";
const onboardingTitle = "내 정보를 입력해 주세요";

// read: 전체 설정 조회의 결과. 언어·바로가기처럼 일부 열만 읽는 조회는 건드리지 않는다.
async function mockSettings(page: Page, initial: "ok" | "empty" | "fail") {
  const state = { read: initial, reads: 0, writes: [] as Record<string, unknown>[] };
  await page.route("**/rest/v1/user_settings**", async route => {
    const request = route.request();
    if (request.method() !== "GET") {
      state.writes.push(request.postDataJSON());
      return route.fulfill({ status: 201, body: "" });
    }
    if (!new URL(request.url()).searchParams.get("select")?.includes("custom_field_keys")) return route.fallback();
    state.reads += 1;
    if (state.read === "fail") return route.fulfill({ status: 500, json: { message: "forced failure" } });
    return route.fulfill({ json: state.read === "empty" ? [] : [{ custom_field_keys: SAVED_KEYS, sender_info: { name: "Worky" } }] });
  });
  return state;
}

async function addClientWithField(page: Page, key: string) {
  await page.getByRole("button", { name: "거래처 추가" }).click();
  await page.getByPlaceholder("(주)워키코퍼레이션").fill("테스트 거래처");
  await page.getByRole("button", { name: "속성 추가" }).click();
  await page.getByPlaceholder("속성명").fill(key);
  await page.getByRole("button", { name: "추가", exact: true }).click();
}

async function openClients(page: Page) {
  const inserts: unknown[] = [];
  await page.route("**/rest/v1/clients**", async route => {
    const request = route.request();
    if (request.method() !== "POST") return route.fulfill({ json: [] });
    const body = request.postDataJSON();
    inserts.push(body);
    return route.fulfill({ status: 201, json: { ...body, id: `client-${inserts.length}`, created_at: "2026-09-27T00:00:00Z" } });
  });
  await page.goto("/clients");
  await expect(page.getByRole("button", { name: "거래처 추가" })).toBeVisible();
  return inserts;
}

test("홈은 설정 조회만 실패하면 온보딩을 열지 않고 나머지 정보를 보여 준다", async ({ page }) => {
  await workspace(page);
  const settings = await mockSettings(page, "fail");
  await page.reload();

  await expect(page.getByRole("region", { name: "다가오는 일정" }).getByText("제품 개편 방향 검토")).toBeVisible();
  await expect(page.getByRole("region", { name: "오늘의 할 일" }).getByText("신규 서비스 제안서 검토 의견 정리하기")).toBeVisible();
  await expect(page.getByRole("heading", { name: onboardingTitle })).toHaveCount(0);
  await expect(page.getByText("업무를 불러오지 못했어요")).toHaveCount(0);
  expect(settings.writes).toEqual([]);
});

test("설정이 없는 신규 사용자에게는 온보딩을 표시하고 입력한 값만 저장한다", async ({ page }) => {
  await workspace(page);
  const settings = await mockSettings(page, "empty");
  await page.reload();

  await expect(page.getByRole("heading", { name: onboardingTitle })).toBeVisible();
  await page.getByPlaceholder(/홍길동/).fill("신규 사용자");
  await page.getByRole("button", { name: "다음" }).click();
  await page.getByRole("button", { name: "다음" }).click();
  await page.getByRole("button", { name: "완료" }).click();

  await expect.poll(() => settings.writes).toEqual([
    { user_id: expect.any(String), sender_info: { org: "", name: "신규 사용자", title: "" } },
  ]);
});

test("거래처는 설정 조회에 계속 실패하면 거래처만 저장하고 속성 목록을 덮어쓰지 않는다", async ({ page }) => {
  await workspace(page);
  const settings = await mockSettings(page, "fail");
  const inserts = await openClients(page);
  await addClientWithField(page, "담당 부서");

  await expect(page.getByText(clientAdded)).toBeVisible();
  await expect(page.getByText(settingsFail)).toBeVisible();
  expect(inserts).toHaveLength(1);
  expect(settings.writes).toEqual([]);
});

test("거래처는 저장할 때 설정 재조회에 성공하면 기존 속성을 유지하고 새 속성을 더한다", async ({ page }) => {
  await workspace(page);
  const settings = await mockSettings(page, "fail");
  await openClients(page);
  const failedReads = settings.reads;
  settings.read = "ok";
  await addClientWithField(page, "담당 부서");

  await expect.poll(() => settings.writes).toEqual([
    { user_id: expect.any(String), custom_field_keys: [...SAVED_KEYS, "담당 부서"] },
  ]);
  expect(settings.reads).toBeGreaterThan(failedReads);
  await expect(page.getByText(settingsFail)).toHaveCount(0);
});
