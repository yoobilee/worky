import { createBrowserClient } from "@supabase/ssr";
import { expect, test as base, type APIResponse, type BrowserContext, type Page, type Response } from "@playwright/test";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import WebSocket from "ws";

import type { Database } from "../../src/types/supabase";
import { workspace, greeting } from "./fixtures/workspace";

const APP_URL = "http://127.0.0.1:3000";
const GUEST_EMAIL = "guest@worky-demo.com";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

type MemoClient = SupabaseClient<Database>;
type MemoRow = Database["public"]["Tables"]["memos"]["Row"];
type AuthenticatedTestUser = {
  supabase: MemoClient;
  user: User;
  accessToken: string;
  anonKey: string;
  supabaseUrl: string;
};

function requiredEnvironment() {
  const names = [
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    "E2E_TEST_EMAIL",
    "E2E_TEST_PASSWORD",
  ] as const;
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  }

  const email = process.env.E2E_TEST_EMAIL!;
  if (email.toLowerCase() === GUEST_EMAIL) {
    throw new Error("E2E_TEST_EMAIL must not use the public guest account.");
  }

  return {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL!,
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    email,
    password: process.env.E2E_TEST_PASSWORD!,
  };
}

async function authenticateTestUser(
  context: BrowserContext,
): Promise<AuthenticatedTestUser> {
  const environment = requiredEnvironment();
  const supabase = createBrowserClient<Database>(environment.url, environment.anonKey, {
    isSingleton: false,
    realtime: { transport: WebSocket as unknown as typeof globalThis.WebSocket },
    cookies: {
      getAll: async () => (await context.cookies(APP_URL)).map(({ name, value }) => ({ name, value })),
      setAll: async (cookiesToSet) => {
        const cookies: Parameters<BrowserContext["addCookies"]>[0] = cookiesToSet.map(
          ({ name, value, options }) => {
            const cookie: Parameters<BrowserContext["addCookies"]>[0][number] = {
              name,
              value,
              url: APP_URL,
            };
            if (typeof options?.httpOnly === "boolean") cookie.httpOnly = options.httpOnly;
            if (typeof options?.secure === "boolean") cookie.secure = options.secure;
            if (typeof options?.maxAge === "number") {
              cookie.expires = options.maxAge <= 0
                ? 0
                : Math.floor(Date.now() / 1000) + options.maxAge;
            }
            if (options?.sameSite) {
              cookie.sameSite = options.sameSite === "strict"
                ? "Strict"
                : options.sameSite === "none"
                  ? "None"
                  : "Lax";
            }
            return cookie;
          },
        );
        await context.addCookies(cookies);
      },
    },
  });

  const { data, error } = await supabase.auth.signInWithPassword({
    email: environment.email,
    password: environment.password,
  });
  if (error || !data.user || !data.session?.access_token) {
    throw error ?? new Error("Supabase signInWithPassword returned no user session.");
  }
  if (data.user.email?.toLowerCase() !== environment.email.toLowerCase()) {
    throw new Error("Authenticated user does not match E2E_TEST_EMAIL.");
  }
  if (data.user.email?.toLowerCase() === GUEST_EMAIL) {
    throw new Error("Authenticated user must not be the public guest account.");
  }

  return {
    supabase,
    user: data.user,
    accessToken: data.session.access_token,
    anonKey: environment.anonKey,
    supabaseUrl: environment.url,
  };
}

async function installExternalRequestMocks(page: Page) {
  await page.route("**/api/groq", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ content: "ok" }),
  }));
  await page.route("**/api/weather?**", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ current_weather: { temperature: 20, weathercode: 0 } }),
  }));
  await page.route("https://nominatim.openstreetmap.org/**", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ address: { city: "Test City" } }),
  }));
}

type MemoFixture = AuthenticatedTestUser & {
  originalExists: boolean;
  originalWorkMemo: string | null;
  originalMeetingMemo: string | null;
  originalPersonalMemo: string | null;
  createdText: string;
  failedText: string;
  updatedText: string;
};

async function readMemo(fixture: MemoFixture) {
  const { data, error } = await fixture.supabase.from("memos")
    .select("id, updated_at, user_id, work_memo, meeting_memo, personal_memo")
    .eq("user_id", fixture.user.id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function restoreOriginalMemo(fixture: MemoFixture) {
  const restoredWorkMemo = fixture.originalExists ? fixture.originalWorkMemo : "";
  const { data, error } = await fixture.supabase.from("memos")
    .upsert(
      { user_id: fixture.user.id, work_memo: restoredWorkMemo },
      { onConflict: "user_id" },
    )
    .select("user_id, work_memo, meeting_memo, personal_memo")
    .single();
  if (error) throw error;

  expect(data.user_id).toBe(fixture.user.id);
  expect(data.work_memo).toBe(restoredWorkMemo);
  expect(data.meeting_memo).toBe(fixture.originalExists ? fixture.originalMeetingMemo : "");
  expect(data.personal_memo).toBe(fixture.originalExists ? fixture.originalPersonalMemo : "");
}

const test = base.extend<{ memo: MemoFixture }>({
  memo: [async ({ context, page }, use) => {
    const authenticated = await authenticateTestUser(context);
    const originalClient = authenticated.supabase;
    const { data: original, error } = await originalClient.from("memos")
      .select("work_memo, meeting_memo, personal_memo")
      .eq("user_id", authenticated.user.id)
      .maybeSingle();
    if (error) throw error;

    const fixture: MemoFixture = {
      ...authenticated,
      // Cleanup must remain authenticated after a failed test closes the browser.
      supabase: createClient<Database>(authenticated.supabaseUrl, authenticated.anonKey, {
        accessToken: async () => authenticated.accessToken,
        realtime: { transport: WebSocket as unknown as typeof globalThis.WebSocket },
      }),
      originalExists: original !== null,
      originalWorkMemo: original?.work_memo ?? null,
      originalMeetingMemo: original?.meeting_memo ?? null,
      originalPersonalMemo: original?.personal_memo ?? null,
      createdText: `E2E work memo created ${crypto.randomUUID()}`,
      failedText: `E2E work memo failed ${crypto.randomUUID()}`,
      updatedText: `E2E work memo updated ${crypto.randomUUID()}`,
    };
    const writes: Promise<APIResponse>[] = [];
    const errors: unknown[] = [];

    try {
      await installExternalRequestMocks(page);
      const supabaseOrigin = new URL(authenticated.supabaseUrl).origin;
      await page.route("**/rest/v1/**", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const mutating = MUTATING_METHODS.has(request.method());

        if (url.pathname.startsWith("/rest/v1/rpc/") ||
          (mutating && (url.origin !== supabaseOrigin || url.pathname !== "/rest/v1/memos"))) {
          await route.abort("blockedbyclient");
          return;
        }
        if (url.origin !== supabaseOrigin) {
          await route.continue();
          return;
        }

        if (mutating) {
          const payload = request.postDataJSON() as Partial<MemoRow>;
          if (request.method() === "PATCH") {
            expect(Object.keys(payload)).toEqual(["work_memo"]);
            expect(url.searchParams.get("user_id")).toBe(`eq.${authenticated.user.id}`);
            expect(url.searchParams.get("id")).toMatch(/^eq\.[0-9a-f-]{36}$/);
            expect(url.searchParams.get("updated_at")).toMatch(/^(eq\..+|is\.null)$/);
          } else {
            expect(request.method()).toBe("POST");
            expect(Object.keys(payload).sort()).toEqual(["user_id", "work_memo"]);
            expect(payload.user_id).toBe(authenticated.user.id);
            expect(request.headers().prefer).toContain("resolution=ignore-duplicates");
          }
          expect([
            fixture.createdText,
            fixture.failedText,
            fixture.updatedText,
            "",
          ]).toContain(payload.work_memo);
        }

        // Reuse the refreshed-token-aware auth header pattern from CRUD E2E.
        const requestHeaders = request.headers();
        const headers = {
          ...requestHeaders,
          apikey: authenticated.anonKey,
          authorization: requestHeaders.authorization &&
            requestHeaders.authorization !== `Bearer ${authenticated.anonKey}`
            ? requestHeaders.authorization
            : `Bearer ${authenticated.accessToken}`,
        };
        if (mutating) {
          const pending = route.fetch({ headers });
          writes.push(pending);
          const response = await pending;
          await route.fulfill({ response });
        } else {
          await route.continue({ headers });
        }
      });

      await use(fixture);
    } catch (error) {
      errors.push(error);
    } finally {
      try {
        await page.close();
        const results = await Promise.allSettled(writes);
        for (const result of results) {
          if (result.status === "rejected") errors.push(result.reason);
          else if (!result.value.ok()) {
            errors.push(new Error(`Memo write returned HTTP ${result.value.status()}`));
          }
        }
      } catch (error) {
        errors.push(error);
      }
      try {
        await restoreOriginalMemo(fixture);
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length > 0) {
      throw new AggregateError(errors, "Memo E2E or original-value restoration failed.");
    }
  }, { timeout: 120_000 }],
});

function isMemoResponse(response: Response, fixture: MemoFixture, method: "GET" | "WRITE", value?: string) {
  const request = response.request();
  const url = new URL(response.url());
  if (url.origin !== new URL(fixture.supabaseUrl).origin ||
    url.pathname !== "/rest/v1/memos") {
    return false;
  }
  if (method === "GET") {
    return request.method() === "GET" && url.searchParams.get("user_id") === `eq.${fixture.user.id}`;
  }

  if (request.method() !== "POST" && request.method() !== "PATCH") return false;
  const payload = request.postDataJSON() as Partial<MemoRow>;
  const ownerMatches = request.method() === "PATCH"
    ? url.searchParams.get("user_id") === `eq.${fixture.user.id}`
    : payload.user_id === fixture.user.id;
  return ownerMatches && payload.work_memo === value;
}

async function expectSuccessfulResponse(pending: Promise<Response>, stage: string) {
  const response = await pending;
  expect(response.ok(), `${stage}: HTTP ${response.status()}`).toBeTruthy();
  expect(await response.finished(), `${stage}: response must finish`).toBeNull();
  return response;
}

async function expectStoredWorkMemo(fixture: MemoFixture, expected: string) {
  const row = await readMemo(fixture);
  expect(row?.work_memo).toBe(expected);
  expect(row?.meeting_memo).toBe(fixture.originalExists ? fixture.originalMeetingMemo : "");
  expect(row?.personal_memo).toBe(fixture.originalExists ? fixture.originalPersonalMemo : "");
}

async function openWorkMemo(page: Page, memo: MemoFixture) {
  const initialRead = page.waitForResponse((response) => isMemoResponse(response, memo, "GET"));
  await Promise.all([
    page.goto("/todo"),
    expectSuccessfulResponse(initialRead, "Initial memo read"),
  ]);

  const workTab = page.getByRole("button", { name: /^(업무 메모|Work Memo)$/ });
  await expect(workTab).toBeVisible();
  await workTab.click();
  const textarea = page.getByPlaceholder(/^(자유롭게 메모를 입력하세요\.\.\.|Write freely\.\.\.)$/);
  await expect(textarea).toHaveValue(memo.originalWorkMemo ?? "");
  return textarea;
}

test("테스트 계정이 업무 메모를 저장·수정·초기화하고 새로고침 결과를 확인한다", async ({ page, memo }) => {
  const textarea = await openWorkMemo(page, memo);

  const createResponse = page.waitForResponse(
    (response) => isMemoResponse(response, memo, "WRITE", memo.createdText),
  );
  await textarea.fill(memo.createdText);
  await expect(page.getByText(/^(저장 중\.\.\.|Saving\.\.\.)$/)).toBeVisible();
  await expectSuccessfulResponse(createResponse, "Initial work memo save");
  await expect(page.getByText(/^(방금 저장됨 ✓|Saved ✓)$/)).toBeVisible();
  await expect(textarea).toHaveValue(memo.createdText);
  await expectStoredWorkMemo(memo, memo.createdText);

  const updateResponse = page.waitForResponse(
    (response) => isMemoResponse(response, memo, "WRITE", memo.updatedText),
  );
  await textarea.fill(memo.updatedText);
  await expectSuccessfulResponse(updateResponse, "Updated work memo save");
  await expect(page.getByText(/^(방금 저장됨 ✓|Saved ✓)$/)).toBeVisible();
  await expect(textarea).toHaveValue(memo.updatedText);
  await expectStoredWorkMemo(memo, memo.updatedText);

  const reloadRead = page.waitForResponse((response) => isMemoResponse(response, memo, "GET"));
  await Promise.all([
    page.reload(),
    expectSuccessfulResponse(reloadRead, "Reloaded updated memo read"),
  ]);
  await expect(textarea).toHaveValue(memo.updatedText);

  await page.getByRole("button", { name: /^(메모 전체 삭제|Clear all memos)$/ }).click();
  const confirmModal = page.locator("div.fixed.inset-0")
    .filter({ hasText: /^(?=.*(?:메모를 모두 삭제하시겠습니까\?|Delete all memos\?))/ });
  await expect(confirmModal).toBeVisible();
  const clearResponse = page.waitForResponse(
    (response) => isMemoResponse(response, memo, "WRITE", ""),
  );
  await confirmModal.getByRole("button", { name: "삭제", exact: true }).click();
  await expectSuccessfulResponse(clearResponse, "Work memo clear");
  await expect(confirmModal).toHaveCount(0);
  await expect(textarea).toHaveValue("");
  await expectStoredWorkMemo(memo, "");

  const clearedReloadRead = page.waitForResponse(
    (response) => isMemoResponse(response, memo, "GET"),
  );
  await Promise.all([
    page.reload(),
    expectSuccessfulResponse(clearedReloadRead, "Reloaded cleared memo read"),
  ]);
  await expect(textarea).toHaveValue("");
  await expectStoredWorkMemo(memo, "");
});

test("업무 메모 저장 실패 시 완료 표시 없이 오류를 보여주고 다음 입력을 저장한다", async ({ page, memo }) => {
  const textarea = await openWorkMemo(page, memo);
  await page.route("**/rest/v1/memos?**", async (route) => {
    const request = route.request();
    const payload = request.method() === "POST" || request.method() === "PATCH"
      ? request.postDataJSON() as Partial<MemoRow>
      : null;
    if (payload?.work_memo === memo.failedText) {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ message: "forced memo save failure" }),
      });
      return;
    }
    await route.fallback();
  });

  const failedResponsePromise = page.waitForResponse(
    (response) => isMemoResponse(response, memo, "WRITE", memo.failedText),
  );
  await textarea.fill(memo.failedText);
  await expect(page.getByText(/^(저장 중\.\.\.|Saving\.\.\.)$/)).toBeVisible();
  const failedResponse = await failedResponsePromise;
  expect(failedResponse.status()).toBe(503);
  expect(await failedResponse.finished()).toBeNull();
  await expect(page.getByText(/^(메모 저장에 실패했습니다\.|Failed to save memo\.)$/)).toBeVisible();
  await expect(page.getByText(/^(방금 저장됨 ✓|Saved ✓)$/)).toHaveCount(0);
  await expect(page.getByText(/^(저장 중\.\.\.|Saving\.\.\.)$/)).toHaveCount(0);
  await expect(textarea).toHaveValue(memo.failedText);

  const storedAfterFailure = await readMemo(memo);
  expect(storedAfterFailure?.work_memo ?? "").toBe(memo.originalWorkMemo ?? "");
  expect(storedAfterFailure?.meeting_memo ?? "").toBe(memo.originalMeetingMemo ?? "");
  expect(storedAfterFailure?.personal_memo ?? "").toBe(memo.originalPersonalMemo ?? "");

  const retryResponse = page.waitForResponse(
    (response) => isMemoResponse(response, memo, "WRITE", memo.updatedText),
  );
  await textarea.fill(memo.updatedText);
  await expectSuccessfulResponse(retryResponse, "Retried work memo save");
  await expect(page.getByText(/^(방금 저장됨 ✓|Saved ✓)$/)).toBeVisible();
  await expect(textarea).toHaveValue(memo.updatedText);
  await expectStoredWorkMemo(memo, memo.updatedText);
});

for (const oldFinishesFirst of [false, true]) {
  test(`실제 DB에서 문서 교체 전 지연된 조건부 메모 저장을 검증한다 (${oldFinishesFirst ? "이전 요청 먼저" : "최신 요청 먼저"})`, async ({ page, memo }) => {
    const textarea = await openWorkMemo(page, memo);
    await textarea.fill(memo.createdText);
    const saved = page.getByText(/^(방금 저장됨 ✓|Saved ✓)$/);
    await expect(saved).toBeVisible();
    const initial = await readMemo(memo);
    expect(initial?.work_memo).toBe(memo.createdText);

    // Capture the real conditional request before handing it to the server.
    // Its browser response is lost when the document is replaced. Replay the
    // identical request independently so the real database decides the result.
    let oldRequest: { url: string; patch: Partial<MemoRow> } | undefined;
    await page.route("**/rest/v1/memos?**", async route => {
      const request = route.request();
      if (request.method() === "PATCH" && request.postDataJSON().work_memo === memo.failedText) {
        const url = new URL(request.url());
        expect(url.origin).toBe(new URL(memo.supabaseUrl).origin);
        expect(url.searchParams.get("user_id")).toBe(`eq.${memo.user.id}`);
        expect(url.searchParams.get("id")).toBe(`eq.${initial?.id}`);
        expect(url.searchParams.get("updated_at")).toBe(initial?.updated_at === null ? "is.null" : `eq.${initial?.updated_at}`);
        oldRequest = { url: request.url(), patch: request.postDataJSON() };
        await route.abort("failed");
        return;
      }
      await route.fallback();
    });
    await textarea.fill(memo.failedText);
    await expect.poll(() => oldRequest !== undefined).toBe(true);
    const delayed = oldRequest!;
    const replayOldWrite = async () => {
      const response = await page.request.patch(delayed.url, {
        headers: {
          apikey: memo.anonKey,
          authorization: `Bearer ${memo.accessToken}`,
          prefer: "return=representation",
        },
        data: delayed.patch,
      });
      expect(response.ok()).toBeTruthy();
      return response.json();
    };

    await page.reload();
    await expect(textarea).toHaveValue(memo.createdText);
    let latestRequests = 0;
    await page.route("**/rest/v1/memos?**", async route => {
      const request = route.request();
      if (request.method() === "PATCH" && request.postDataJSON().work_memo === memo.updatedText) {
        latestRequests += 1;
        if (oldFinishesFirst && latestRequests === 1) {
          expect(await replayOldWrite()).toEqual([{ id: initial?.id }]);
        }
      }
      await route.fallback();
    });
    await textarea.fill(memo.updatedText);
    await expect(saved).toBeVisible();
    if (!oldFinishesFirst) expect(await replayOldWrite()).toEqual([]);
    expect(latestRequests).toBe(oldFinishesFirst ? 2 : 1);
    await expectStoredWorkMemo(memo, memo.updatedText);
    await page.reload();
    await expect(textarea).toHaveValue(memo.updatedText);
  });
}

base("격리된 Supabase에서 실제 로그아웃·재로그인 후 지연된 이전 메모 요청을 거부한다", async ({ page }) => {
  base.skip(process.env.WORKY_LOCAL_SECURITY_E2E !== "1" || process.env.NEXT_PUBLIC_SUPABASE_URL !== "http://127.0.0.1:55321",
    "Only the disposable local Auth/API fixture may revoke guest sessions or write guest memos.");
  await workspace(page);
  const older = `local older ${crypto.randomUUID()}`;
  const latest = `local latest ${crypto.randomUUID()}`;
  let delayed: { url: string; headers: Record<string, string>; patch: Partial<MemoRow> } | undefined;
  // Bypass the workspace's mock REST routes only for real local memo writes.
  await page.route("**/rest/v1/memos?**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    expect(url.origin).toBe("http://127.0.0.1:55321");
    if (request.method() === "PATCH" && request.postDataJSON().work_memo === older) {
      expect(url.searchParams.get("user_id")).toMatch(/^eq\.[0-9a-f-]{36}$/);
      expect(url.searchParams.get("updated_at")).toMatch(/^eq\..+/);
      const headers = request.headers();
      delayed = {
        url: request.url(), patch: request.postDataJSON(),
        headers: { apikey: headers.apikey, authorization: headers.authorization, prefer: "return=representation" },
      };
      return route.abort("failed");
    }
    return route.continue();
  });
  await page.goto("/todo");
  const textarea = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
  await expect(textarea).toBeVisible({ timeout: 20_000 });
  await textarea.fill(`local initial ${crypto.randomUUID()}`);
  const saved = page.getByText("방금 저장됨 ✓", { exact: true });
  await expect(saved).toBeVisible();
  await page.evaluate(() => { document.documentElement.dataset.memoDocument = "old"; });
  await textarea.fill(older);
  await expect.poll(() => delayed !== undefined).toBe(true);
  const logout = page.waitForResponse(response => new URL(response.url()).pathname === "/auth/v1/logout");
  await page.getByRole("button", { name: "로그아웃", exact: true }).click();
  expect((await logout).ok()).toBeTruthy();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole("button", { name: "게스트로 체험하기" }).click();
  await expect(page.locator("#worky-greeting")).toHaveText(greeting, { timeout: 20_000 });
  expect(await page.evaluate(() => document.documentElement.dataset.memoDocument)).toBeUndefined();
  await page.locator('nav a[href="/todo"]').first().click();
  await textarea.fill(latest);
  await expect(saved).toBeVisible();
  const request = delayed!;
  const response = await page.request.patch(request.url, { headers: request.headers, data: request.patch });
  expect(response.ok()).toBeTruthy();
  expect(await response.json()).toEqual([]);
  await page.reload();
  await expect(textarea).toHaveValue(latest);
});
