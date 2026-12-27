import { createBrowserClient } from "@supabase/ssr";
import { expect, test as base, type BrowserContext, type Page, type Response } from "@playwright/test";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import WebSocket from "ws";

import type { Database } from "../../src/types/supabase";
import { workspace, greeting } from "./fixtures/workspace";
import { memoReceipt, safeMemoErrorCode, safeMemoRequest } from "./fixtures/safeMemoRequest";

const memoRpc = "/rest/v1/rpc/save_memo_field";
type MemoRpcArgs = Database["public"]["Functions"]["save_memo_field"]["Args"];
const APP_URL = "http://127.0.0.1:3000";
const GUEST_EMAIL = "guest@worky-demo.com";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

if (process.env.WORKY_LOCAL_SECURITY_E2E !== "1" || process.env.NEXT_PUBLIC_SUPABASE_URL !== "http://127.0.0.1:55321") {
  throw new Error("Memo CRUD requires the migrated disposable local Auth/API fixture.");
}

type MemoClient = SupabaseClient<Database>;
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
        getAll: async () => (await context.cookies(APP_URL).catch(() => { throw new Error("Test session cookie read failed"); }))
          .map(({ name, value }) => ({ name, value })),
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
          await context.addCookies(cookies).catch(() => { throw new Error("Test session cookie setup failed"); });
      },
    },
  });

  const { data, error } = await supabase.auth.signInWithPassword({
    email: environment.email,
    password: environment.password,
  }).catch(() => { throw new Error("Supabase test account authentication failed."); });
  if (error || !data.user || !data.session?.access_token) {
    throw new Error("Supabase test account authentication failed.");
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

async function readMemo(fixture: Pick<AuthenticatedTestUser, "supabase" | "user">) {
  const { data, error } = await fixture.supabase.from("memos")
    .select("id, updated_at, user_id, work_memo, meeting_memo, personal_memo, work_memo_version, meeting_memo_version, personal_memo_version, work_memo_mutation, meeting_memo_mutation, personal_memo_mutation")
    .eq("user_id", fixture.user.id)
    .maybeSingle();
  if (error) throw new Error(`Memo read failed${safeMemoErrorCode(error)}`);
  return data;
}

async function saveField(fixture: AuthenticatedTestUser, args: MemoRpcArgs) {
  return memoReceipt(await safeMemoRequest(new URL(memoRpc, fixture.supabaseUrl).href, {
    method: "POST", headers: { apikey: fixture.anonKey, authorization: `Bearer ${fixture.accessToken}`,
      "content-type": "application/json" },
    body: JSON.stringify(args),
  }));
}

async function restoreOriginalMemo(fixture: MemoFixture) {
  const expected = {
    work_memo: fixture.originalExists ? fixture.originalWorkMemo : "",
    meeting_memo: fixture.originalExists ? fixture.originalMeetingMemo : "",
    personal_memo: fixture.originalExists ? fixture.originalPersonalMemo : "",
  };
  for (const field of ["work_memo", "meeting_memo", "personal_memo"] as const) {
    const row = await readMemo(fixture);
    if (row && row[field] === expected[field]) continue;
    const value = expected[field];
    if (value === null) throw new Error("Cannot restore a changed legacy null through the memo RPC");
    const result = await saveField(fixture, {
      p_field: field, p_value: value, p_id: row?.id ?? null, p_version: row?.[`${field}_version`] ?? null,
      p_mutation: crypto.randomUUID(),
    });
    expect(result.status).toBe("saved");
  }
  expect(await readMemo(fixture)).toMatchObject({ user_id: fixture.user.id, ...expected });
}

const test = base.extend<{ memo: MemoFixture }>({
  memo: [async ({ context, page }, use) => {
    const authenticated = await authenticateTestUser(context);
    const originalClient = authenticated.supabase;
    const { data: original, error } = await originalClient.from("memos")
      .select("work_memo, meeting_memo, personal_memo")
      .eq("user_id", authenticated.user.id)
      .maybeSingle();
    if (error) throw new Error("Original memo read failed.");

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
    const writes: Promise<Awaited<ReturnType<typeof safeMemoRequest>>>[] = [];
    const errors: unknown[] = [];

    try {
      await installExternalRequestMocks(page);
      const supabaseOrigin = new URL(authenticated.supabaseUrl).origin;
      await page.route("**/rest/v1/**", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const mutating = MUTATING_METHODS.has(request.method());

        if ((url.pathname.startsWith("/rest/v1/rpc/") && url.pathname !== memoRpc) ||
          (mutating && (url.origin !== supabaseOrigin || url.pathname !== memoRpc || request.method() !== "POST"))) {
          await route.abort("blockedbyclient");
          return;
        }
        if (url.origin !== supabaseOrigin) {
          await route.continue();
          return;
        }

        if (mutating) {
          const payload = request.postDataJSON() as MemoRpcArgs;
          expect(Object.keys(payload).sort()).toEqual(["p_field", "p_id", "p_mutation", "p_value", "p_version"]);
          expect(payload.p_field).toBe("work_memo");
          expect(payload.p_id === null || /^[0-9a-f-]{36}$/.test(payload.p_id)).toBe(true);
          expect(payload.p_version === null || /^[0-9a-f-]{36}$/.test(payload.p_version)).toBe(true);
          if (!payload.p_id) expect(payload.p_version).toBeNull();
          expect(payload.p_mutation).toMatch(/^[0-9a-f-]{36}$/);
          expect([fixture.createdText, fixture.failedText, fixture.updatedText, ""]).toContain(payload.p_value);
          expect(request.headers().authorization === `Bearer ${authenticated.accessToken}`).toBe(true);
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
        try {
          if (mutating) {
            const pending = safeMemoRequest(request.url(), {
              method: request.method(), body: request.postData(),
              headers: { apikey: headers.apikey, authorization: headers.authorization,
                prefer: requestHeaders.prefer ?? "return=representation", "content-type": "application/json" },
            });
            writes.push(pending);
            const response = await pending;
            await route.fulfill({ status: response.status, contentType: response.contentType, body: response.body });
          } else {
            await route.continue({ headers });
          }
        } catch {
          // Playwright's route errors can contain raw headers. Keep them out
          // of the reporter and let the test/cleanup report a safe stage.
          errors.push(new Error("Memo REST route failed"));
          await route.abort("failed").catch(() => {});
        }
      });

      await use(fixture);
    } catch {
      errors.push(new Error("Memo fixture execution failed"));
    } finally {
      try {
        await page.close();
        const results = await Promise.allSettled(writes);
        for (const result of results) {
          if (result.status === "rejected") errors.push(new Error("Memo write transport failed"));
          else if (result.value.status < 200 || result.value.status >= 300) {
            errors.push(new Error(`Memo write returned HTTP ${result.value.status}`));
          }
        }
      } catch {
        errors.push(new Error("Memo fixture request cleanup failed"));
      }
      try {
        await restoreOriginalMemo(fixture);
      } catch {
        errors.push(new Error("Memo fixture original-value cleanup failed"));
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
  if (url.origin !== new URL(fixture.supabaseUrl).origin) return false;
  if (method === "GET") {
    return url.pathname === "/rest/v1/memos" && request.method() === "GET" &&
      url.searchParams.get("user_id") === `eq.${fixture.user.id}`;
  }
  if (url.pathname !== memoRpc || request.method() !== "POST") return false;
  const payload = request.postDataJSON() as MemoRpcArgs;
  return payload.p_field === "work_memo" && payload.p_value === value;
}

async function expectSuccessfulResponse(pending: Promise<Response>, stage: string) {
  const response = await pending;
  if (!response.ok()) {
    const body: unknown = await response.json().catch(() => null);
    throw new Error(`${stage}: HTTP ${response.status()}${safeMemoErrorCode(body)}`);
  }
  expect((await response.finished()) === null, `${stage}: response must finish`).toBe(true);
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

async function freshAccount(): Promise<AuthenticatedTestUser> {
  // Use a fresh Auth user so retries and a different test order cannot leave
  // an existing row behind. The isolated stack removes this account on exit.
  const { url: supabaseUrl, anonKey } = requiredEnvironment();
  const supabase = createClient<Database>(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { transport: WebSocket as unknown as typeof globalThis.WebSocket },
  });
  const { data, error } = await supabase.auth.signUp({
    email: `first-memo-${crypto.randomUUID()}@example.test`, password: crypto.randomUUID(),
  });
  if (error || !data.user || !data.session) throw new Error("Fresh isolated memo account creation failed");
  return { supabase, user: data.user, accessToken: data.session.access_token, anonKey, supabaseUrl };
}

base("격리 PostgREST 최초 메모 행 동시 삽입에서 서로 다른 필드를 보존한다", async () => {
  const memo = await freshAccount();
  expect(await readMemo(memo)).toBeNull();
  const fields = ["work_memo", "meeting_memo"] as const;
  const attempts = fields.map(field => saveField(memo, {
    p_field: field, p_value: field, p_id: null, p_version: null, p_mutation: crypto.randomUUID(),
  }));
  const results = await Promise.all(attempts);
  expect(results.map(result => result.status).sort()).toEqual(["conflict", "saved"]);
  const initial = (await readMemo(memo))!;
  const loser = fields[results[0].status === "saved" ? 1 : 0];
  expect(initial[loser]).toBe("");
  expect(initial[`${loser}_version`]).toBeNull();
  expect(await saveField(memo, {
    p_field: loser, p_value: loser, p_id: initial.id, p_version: null, p_mutation: crypto.randomUUID(),
  })).toMatchObject({ status: "saved", id: initial.id });
  expect(await readMemo(memo)).toMatchObject({ work_memo: "work_memo", meeting_memo: "meeting_memo" });
});

base("동일 필드 최초 삽입 경합과 중복 요청은 한 번만 저장된다", async () => {
  const memo = await freshAccount();
  const attempts = ["first", "second"].map(p_value => ({
    p_field: "work_memo", p_value, p_id: null, p_version: null, p_mutation: crypto.randomUUID(),
  }));
  const results = await Promise.all(attempts.map(args => saveField(memo, args)));
  expect(results.map(result => result.status).sort()).toEqual(["conflict", "saved"]);
  const winner = attempts[results[0].status === "saved" ? 0 : 1];
  const row = await readMemo(memo);
  expect(row).toMatchObject({ work_memo: winner.p_value, work_memo_mutation: winner.p_mutation });
  expect(await saveField(memo, winner)).toMatchObject({ status: "duplicate", revision: row?.work_memo_version });
  expect(await readMemo(memo)).toEqual(row);
});

test("격리 API에서 직접 쓰기와 다른 계정의 메모 접근을 거부한다", async ({ memo }) => {
  const other = await freshAccount();
  const created = await saveField(other, {
    p_field: "work_memo", p_value: "other account", p_id: null, p_version: null, p_mutation: crypto.randomUUID(),
  });
  expect(created.status).toBe("saved");
  const foreign = (await readMemo(other))!;
  const before = await readMemo(memo);
  const headers = { apikey: memo.anonKey, authorization: `Bearer ${memo.accessToken}`, "content-type": "application/json" };
  const table = new URL("/rest/v1/memos", memo.supabaseUrl);
  const own = `?user_id=eq.${memo.user.id}`;
  const foreignPath = `?id=eq.${foreign.id}`;
  const legacy = JSON.stringify({ user_id: memo.user.id, work_memo: "legacy" });
  for (const [method, query, body, prefer] of [
    ["POST", "", legacy, ""], ["POST", "?on_conflict=user_id", legacy, "resolution=merge-duplicates"],
    ["PATCH", own, JSON.stringify({ work_memo: "legacy" }), ""],
    ["PATCH", foreignPath, JSON.stringify({ work_memo: "foreign" }), ""],
    ["DELETE", own, undefined, ""], ["DELETE", foreignPath, undefined, ""],
  ] as const) {
    const denied = await safeMemoRequest(table.href + query, { method, headers: { ...headers, prefer }, body });
    expect(denied.status).toBe(403);
    expect(safeMemoErrorCode(JSON.parse(denied.body))).toBe(" (42501)");
  }
  const read = await safeMemoRequest(table.href + foreignPath, { headers });
  expect(read.status).toBe(200);
  expect(JSON.parse(read.body)).toEqual([]);
  const args = { p_field: "work_memo", p_value: "foreign", p_id: foreign.id,
    p_version: foreign.work_memo_version, p_mutation: crypto.randomUUID() };
  expect((await saveField(memo, args)).status).toBe("conflict");
  const url = new URL(memoRpc, memo.supabaseUrl).href;
  const invoke = (payload: object, authenticated = true) => safeMemoRequest(url, {
    method: "POST", headers: authenticated ? headers : { apikey: memo.anonKey, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  expect((await invoke({ ...args, p_user_id: other.user.id })).status).toBe(404);
  expect((await invoke({ ...args, p_field: "user_id" })).status).toBe(400);
  expect([401, 403]).toContain((await invoke(args, false)).status);
  expect(await readMemo(other)).toEqual(foreign);
  expect(await readMemo(memo)).toEqual(before);
});

for (const [status, code] of [[404, "PGRST202"], [403, "42501"], [401, "28000"]] as const) {
  test(`RPC 미지원·권한·인증 오류 시 직접 쓰기 없이 실패 표시 및 재시도 (${status})`, async ({ page, memo }) => {
    const textarea = await openWorkMemo(page, memo);
    let directWrites = 0;
    await page.route("**/rest/v1/memos?**", route => {
      if (route.request().method() !== "GET") directWrites++;
      return route.fallback();
    });
    await page.route("**/rest/v1/rpc/save_memo_field", route => route.fulfill({ status, json: { code } }));
    await textarea.fill(memo.failedText);
    await expect(page.getByText(/^(저장 실패|Save failed)$/)).toBeVisible();
    await expect(page.getByText(/^(방금 저장됨 ✓|Saved ✓)$/)).toHaveCount(0);
    await expect(textarea).toHaveValue(memo.failedText);
    await expectStoredWorkMemo(memo, memo.originalWorkMemo ?? "");
    expect(directWrites).toBe(0);
    await page.unroute("**/rest/v1/rpc/save_memo_field");
    await page.getByRole("button", { name: /^(다시 저장|Retry save)$/ }).click();
    await expect(page.getByText(/^(방금 저장됨 ✓|Saved ✓)$/)).toBeVisible();
    await expectStoredWorkMemo(memo, memo.failedText);
    expect(directWrites).toBe(0);
  });
}

test("다른 문서의 실제 계정 전환이 이전 계정의 대기 메모를 격리한다", async ({ page, context, memo }) => {
  const editor = await openWorkMemo(page, memo);
  const original = await readMemo(memo);
  const other = await context.newPage();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let captured = false;
  try {
    await page.route("**/rest/v1/rpc/save_memo_field", async route => {
      captured = true;
      await gate;
      await route.abort("failed").catch(() => {});
    });
    await editor.fill(memo.failedText);
    await expect.poll(() => captured).toBe(true);
    const foreignRead = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.origin === memo.supabaseUrl && url.pathname === "/rest/v1/memos" &&
        response.request().method() === "GET" && url.searchParams.has("user_id") &&
        url.searchParams.get("user_id") !== `eq.${memo.user.id}`;
    });
    await workspace(other);
    await expectSuccessfulResponse(foreignRead, "Other account memo read");
    await expect(editor).toBeEnabled();
    await expect(editor).not.toHaveValue(memo.failedText);
    release();
    expect(await readMemo(memo)).toEqual(original);
  } finally {
    release();
    await other.close();
  }
});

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
  await page.route("**/rest/v1/rpc/save_memo_field", async (route) => {
    const request = route.request();
    const payload = request.method() === "POST"
      ? request.postDataJSON() as MemoRpcArgs
      : null;
    if (payload?.p_value === memo.failedText) {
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
  expect((await failedResponse.finished()) === null).toBe(true);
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
    let oldRequest: { url: string; patch: MemoRpcArgs } | undefined;
    await page.route("**/rest/v1/rpc/save_memo_field", async route => {
      const request = route.request();
      if (request.method() === "POST" && request.postDataJSON().p_value === memo.failedText) {
        const url = new URL(request.url());
        expect(url.origin).toBe(new URL(memo.supabaseUrl).origin);
        expect(request.postDataJSON().p_id).toBe(initial?.id);
        expect(request.postDataJSON().p_version).toBe(initial?.work_memo_version);
        expect(request.postDataJSON().p_field).toBe("work_memo");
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
      const response = await safeMemoRequest(delayed.url, {
        method: "POST",
        headers: {
          apikey: memo.anonKey,
          authorization: `Bearer ${memo.accessToken}`,
          prefer: "return=representation",
          "content-type": "application/json",
        },
        body: JSON.stringify(delayed.patch),
      });
      return memoReceipt(response);
    };

    await page.reload();
    await expect(textarea).toHaveValue(memo.createdText);
    let latestRequests = 0;
    await page.route("**/rest/v1/rpc/save_memo_field", async route => {
      const request = route.request();
      if (request.method() === "POST" && request.postDataJSON().p_value === memo.updatedText) {
        latestRequests += 1;
        if (oldFinishesFirst && latestRequests === 1) {
          expect(await replayOldWrite()).toMatchObject({ status: "saved", id: initial?.id });
        }
      }
      await route.fallback();
    });
    await textarea.fill(memo.updatedText);
    if (oldFinishesFirst) {
      await expect(page.getByRole("button", { name: /^(내 입력으로 다시 저장|Save my draft)$/ })).toBeVisible();
      await expect(textarea).toHaveValue(memo.updatedText);
      expect((await readMemo(memo))?.work_memo).toBe(memo.failedText);
      expect(latestRequests).toBe(1);
      await page.getByRole("button", { name: /^(내 입력으로 다시 저장|Save my draft)$/ }).click();
    }
    await expect(saved).toBeVisible();
    if (!oldFinishesFirst) expect((await replayOldWrite()).status).toBe("conflict");
    expect(latestRequests).toBe(oldFinishesFirst ? 2 : 1);
    await expectStoredWorkMemo(memo, memo.updatedText);
    await page.reload();
    await expect(textarea).toHaveValue(memo.updatedText);
  });
}

base("격리된 Supabase에서 실제 로그아웃·재로그인 후 지연된 이전 메모 요청을 거부한다", async ({ page }) => {
  await workspace(page);
  const older = `local older ${crypto.randomUUID()}`;
  const latest = `local latest ${crypto.randomUUID()}`;
  let delayed: { url: string; headers: Record<string, string>; patch: MemoRpcArgs } | undefined;
  // Allow the real isolated memo read and RPC through the workspace mocks.
  await page.route("**/rest/v1/memos?**", route => {
    expect(new URL(route.request().url()).origin).toBe("http://127.0.0.1:55321");
    expect(route.request().method()).toBe("GET");
    return route.continue();
  });
  await page.route("**/rest/v1/rpc/save_memo_field", async route => {
    const request = route.request();
    const url = new URL(request.url());
    expect(url.origin).toBe("http://127.0.0.1:55321");
    if (request.method() === "POST" && request.postDataJSON().p_value === older) {
      expect(request.postDataJSON().p_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(request.postDataJSON().p_version).toMatch(/^[0-9a-f-]{36}$/);
      const headers = request.headers();
      delayed = {
        url: request.url(), patch: request.postDataJSON(),
        headers: { apikey: headers.apikey, authorization: headers.authorization, prefer: "return=representation", "content-type": "application/json" },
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
  const response = await safeMemoRequest(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(request.patch) });
  expect(memoReceipt(response).status).toBe("conflict");
  await page.reload();
  await expect(textarea).toHaveValue(latest);
});

base("메모 인증값이 포함된 요청 실패를 안전한 오류로 변환한다", async () => {
  const syntheticToken = `synthetic-${crypto.randomUUID()}`;
  let received = "";
  const transport: typeof fetch = async (_url, init) => {
    received = new Headers(init?.headers).get("authorization") ?? "";
    throw new Error(`Raw failure ${received}; cookie=${syntheticToken}`);
  };
  const result = await safeMemoRequest("http://127.0.0.1:1", { headers: { authorization: `Bearer ${syntheticToken}` } }, transport)
    .then(() => null, (error: Error) => ({ message: error.message, hasCause: error.cause !== undefined, safe: !String(error).includes(syntheticToken) }));
  expect(received === `Bearer ${syntheticToken}`).toBe(true);
  expect(result).toEqual({ message: "Memo HTTP request failed (network or timeout)", hasCause: false, safe: true });
  const actualFailure = await safeMemoRequest("http://127.0.0.1:1", {
    headers: { authorization: `Bearer ${syntheticToken}` },
  }).then(() => false, (error: Error) => error.message === "Memo HTTP request failed (network or timeout)" && !error.cause);
  expect(actualFailure).toBe(true);
  expect(safeMemoErrorCode({ code: "42703", message: `column memos.work_memo_version does not exist ${syntheticToken}` })).toBe(" (42703, missing column work_memo_version)");
  expect(safeMemoErrorCode({ code: syntheticToken, message: syntheticToken })).toBe("");
});

test.describe("격리된 메모 동시성 검증", () => {
  test("격리 Auth/API의 두 활성 문서에서 같은 메모 충돌과 다른 필드의 동시 저장을 검증한다", async ({ page, context, memo }) => {
    const first = await openWorkMemo(page, memo);
    const saved = page.getByText(/^(방금 저장됨 ✓|Saved ✓)$/);
    await first.fill(memo.createdText);
    await expect(saved).toBeVisible();
    const secondPage = await context.newPage();
    await installExternalRequestMocks(secondPage);
    await secondPage.route("**/rest/v1/**", route => {
      const request = route.request();
      return MUTATING_METHODS.has(request.method()) && new URL(request.url()).pathname !== memoRpc
        ? route.abort("blockedbyclient") : route.continue();
    });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let captured = false;
    try {
      await secondPage.goto("/todo");
      const second = secondPage.getByPlaceholder(/^(자유롭게 메모를 입력하세요\.\.\.|Write freely\.\.\.)$/);
      await expect(second).toHaveValue(memo.createdText);
      await page.route("**/rest/v1/rpc/save_memo_field", async route => {
        if (route.request().method() === "POST" && route.request().postDataJSON().p_value === memo.failedText) {
          captured = true;
          await gate;
        }
        await route.fallback();
      });
      await first.fill(memo.failedText);
      await expect.poll(() => captured).toBe(true);
      await second.fill(memo.updatedText);
      await expect(secondPage.getByText(/^(방금 저장됨 ✓|Saved ✓)$/)).toBeVisible();
      release();
      await expect(page.getByRole("button", { name: /^(내 입력으로 다시 저장|Save my draft)$/ })).toBeVisible();
      await expect(first).toHaveValue(memo.failedText);
      expect(await readMemo(memo)).toMatchObject({ work_memo: memo.updatedText });
      const current = (await readMemo(memo))!;
      const third = `third write ${crypto.randomUUID()}`;
      expect((await saveField(memo, {
        p_field: "work_memo", p_value: third, p_id: current.id,
        p_version: current.work_memo_version, p_mutation: crypto.randomUUID(),
      })).status).toBe("saved");
      await page.getByRole("button", { name: /^(내 입력으로 다시 저장|Save my draft)$/ }).click();
      await expect(page.getByText(third, { exact: true })).toBeVisible();
      await expect(first).toHaveValue(memo.failedText);
      expect((await readMemo(memo))?.work_memo).toBe(third);
      await page.getByRole("button", { name: /^(서버 내용 사용|Use server text)$/ }).click();
      await expect(first).toHaveValue(third);

      // Both active clients now have the same row, and can edit independent fields.
      await secondPage.getByRole("button", { name: /^(회의 메모|Meeting Memo)$/ }).click();
      const meeting = `local concurrent meeting ${crypto.randomUUID()}`;
      await Promise.all([first.fill(memo.createdText), second.fill(meeting)]);
      await expect(saved).toBeVisible();
      await expect(secondPage.getByText(/^(방금 저장됨 ✓|Saved ✓)$/)).toBeVisible();
      expect(await readMemo(memo)).toMatchObject({ work_memo: memo.createdText, meeting_memo: meeting });
    } finally {
      release();
      await secondPage.close();
    }
  });

  test("격리 PostgREST에서 동시 조건부 갱신과 중복 요청을 원자적으로 처리한다", async ({ memo }) => {
    const before = await readMemo(memo);
    expect((await saveField(memo, {
      p_field: "work_memo", p_value: memo.createdText, p_id: before?.id ?? null,
      p_version: before?.work_memo_version ?? null, p_mutation: crypto.randomUUID(),
    })).status).toBe("saved");
    const initial = (await readMemo(memo))!;
    const patch = (field: "work_memo" | "meeting_memo", value: string, version: string | null, mutation: string) =>
      saveField(memo, { p_field: field, p_value: value, p_id: initial.id, p_version: version, p_mutation: mutation });
    const olderId = crypto.randomUUID(), laterId = crypto.randomUUID();
    const results = await Promise.all([
      patch("work_memo", memo.failedText, initial.work_memo_version, olderId),
      patch("work_memo", memo.updatedText, initial.work_memo_version, laterId),
    ]);
    expect(results.map(result => result.status).sort()).toEqual(["conflict", "saved"]);
    const winner = (await readMemo(memo))!;
    expect(winner.work_memo).toBe(results[0].status === "saved" ? memo.failedText : memo.updatedText);
    const retry = await patch("work_memo", memo.failedText, initial.work_memo_version, olderId);
    expect(retry.status).toBe(results[0].status === "saved" ? "duplicate" : "conflict");
    expect((await readMemo(memo))?.work_memo_version).toBe(winner.work_memo_version);
    const meeting = `local concurrent ${crypto.randomUUID()}`;
    const separate = await Promise.all([
      patch("work_memo", memo.createdText, winner.work_memo_version, crypto.randomUUID()),
      patch("meeting_memo", meeting, winner.meeting_memo_version, crypto.randomUUID()),
    ]);
    expect(separate.map(result => result.status)).toEqual(["saved", "saved"]);
    expect(await readMemo(memo)).toMatchObject({ work_memo: memo.createdText, meeting_memo: meeting });
  });

  test("격리 API에서 타임아웃 후 저장을 복구하고 늦은 이전 요청을 거부한다", async ({ page, memo }) => {
    const textarea = await openWorkMemo(page, memo);
    const saved = page.getByText(/^(방금 저장됨 ✓|Saved ✓)$/);
    await textarea.fill(memo.createdText);
    await expect(saved).toBeVisible();
    let delayed: { url: string; body: string } | undefined;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/rest/v1/rpc/save_memo_field", async route => {
      const request = route.request();
      if (request.method() === "POST" && request.postDataJSON().p_value === memo.failedText) {
        delayed = { url: request.url(), body: request.postData()! };
        await gate;
        await route.abort("failed").catch(() => {});
        return;
      }
      await route.fallback();
    });
    try {
      await textarea.fill(memo.failedText);
      await expect.poll(() => delayed !== undefined).toBe(true);
      await expect(page.getByText(/^(저장 실패|Save failed)$/)).toBeVisible({ timeout: 20_000 });
      await expect(textarea).toHaveValue(memo.failedText);
      expect((await readMemo(memo))?.work_memo).toBe(memo.createdText);
      await textarea.fill(memo.updatedText);
      await expect(saved).toBeVisible();
      const stale = delayed!;
      const response = await safeMemoRequest(stale.url, { method: "POST", body: stale.body, headers: {
        apikey: memo.anonKey, authorization: `Bearer ${memo.accessToken}`, prefer: "return=representation", "content-type": "application/json",
      } });
      expect(memoReceipt(response).status).toBe("conflict");
      expect((await readMemo(memo))?.work_memo).toBe(memo.updatedText);
    } finally { release(); }
  });

  test("실제 저장 응답 유실을 확인하고 중복 요청을 거부한다", async ({ page, memo }) => {
    const textarea = await openWorkMemo(page, memo);
    const saved = page.getByText(/^(방금 저장됨 ✓|Saved ✓)$/);
    await textarea.fill(memo.createdText);
    await expect(saved).toBeVisible();
    const initial = (await readMemo(memo))!;
    let captured: { url: string; body: string; mutation: string } | undefined;
    const replay = (request: { url: string; body: string }) => safeMemoRequest(request.url, {
      method: "POST", body: request.body, headers: { apikey: memo.anonKey, authorization: `Bearer ${memo.accessToken}`,
        prefer: "return=representation", "content-type": "application/json" },
    }).then(memoReceipt);
    await page.route("**/rest/v1/rpc/save_memo_field", async route => {
      const request = route.request();
      if (request.method() === "POST" && request.postDataJSON().p_value === memo.failedText) {
        const url = new URL(request.url());
        expect(url.origin).toBe(new URL(memo.supabaseUrl).origin);
        expect(request.postDataJSON().p_id).toBe(initial.id);
        expect(request.postDataJSON().p_version).toBe(initial.work_memo_version);
        captured = { url: request.url(), body: request.postData()!, mutation: request.postDataJSON().p_mutation };
        // Commit the actual PostgreSQL update, then lose only its browser response.
        expect(await replay(captured)).toMatchObject({ status: "saved", id: initial.id });
        await route.abort("failed");
        return;
      }
      await route.fallback();
    });
    await textarea.fill(memo.failedText);
    await expect(saved).toBeVisible();
    expect(captured !== undefined).toBe(true);
    const confirmed = (await readMemo(memo))!;
    expect(confirmed.work_memo).toBe(memo.failedText);
    expect(confirmed.work_memo_mutation).toBe(captured!.mutation);
    expect(confirmed.work_memo_version).not.toBe(initial.work_memo_version);
    expect(confirmed.work_memo_version).not.toBe(captured!.mutation);
    expect(await replay(captured!)).toMatchObject({ status: "duplicate", id: initial.id, revision: confirmed.work_memo_version });
    await textarea.fill(memo.updatedText);
    await expect(saved).toBeVisible();
    expect((await readMemo(memo))?.work_memo).toBe(memo.updatedText);
    expect((await replay(captured!)).status).toBe("conflict");
  });
});
