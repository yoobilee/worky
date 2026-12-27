import { expect, type Page } from "@playwright/test";

type Patch = Record<string, string>;
type WriteBehavior = { status: number; json: { message: string } } | { dropResponse: true } | { delayResponse: Promise<void> } | void;

// Model PostgREST conditional updates at server completion time, even if the
// browser has since replaced its document and lost the HTTP response.
export async function mockMemoWrites(
  page: Page,
  memos: Patch,
  writes: Patch[],
  beforeWrite?: (patch: Patch) => WriteBehavior | Promise<WriteBehavior>,
) {
  const id = "00000000-0000-4000-8000-000000000001";
  let version = 0;
  const revisions: Record<string, string> = Object.fromEntries(Object.keys(memos).map(field => [`${field}_version`, crypto.randomUUID()]));
  const mutations: Record<string, string | null> = Object.fromEntries(Object.keys(memos).map(field => [`${field}_mutation`, null]));
  let owner: string | undefined;
  const stamp = () => new Date(Date.UTC(2026, 8, 27) + version).toISOString();
  const completed: { patch: Patch; applied: boolean }[] = [];
  const row = () => ({ ...memos, ...revisions, ...mutations, id, updated_at: stamp() });
  await page.route("**/rest/v1/memos?**", async route => {
    const request = route.request();
    expect(request.method()).toBe("GET");
    const userFilter = new URL(request.url()).searchParams.get("user_id");
    expect(userFilter).toMatch(/^eq\..+/);
    owner ??= userFilter!.slice(3);
    expect(userFilter).toBe(`eq.${owner}`);
    return route.fulfill({ json: [row()] });
  });
  await page.route("**/rest/v1/rpc/save_memo_field", async route => {
    const request = route.request();
    expect(request.method()).toBe("POST");
    const payload = request.postDataJSON();
    expect(Object.keys(payload).sort()).toEqual(["p_field", "p_id", "p_mutation", "p_value", "p_version"]);
    const field = payload.p_field;
    expect(Object.keys(memos)).toContain(field);
    const revision = `${field}_version`;
    const mutation = `${field}_mutation`;
    const patch = { [field]: payload.p_value };
    expect(payload.p_mutation).toMatch(/^[0-9a-f-]{36}$/);
    expect(payload.p_id).toBe(id);
    expect(payload.p_version).toMatch(/^[0-9a-f-]{36}$/);
    expect(Boolean(owner && request.headers().authorization)).toBe(true);
    writes.push(patch);
    const behavior = await beforeWrite?.(patch);
    if (behavior && "status" in behavior) {
      completed.push({ patch, applied: false });
      return route.fulfill(behavior);
    }
    const applied = payload.p_version === revisions[revision] && payload.p_mutation !== mutations[mutation];
    if (applied) {
      Object.assign(memos, patch);
      revisions[revision] = crypto.randomUUID();
      mutations[mutation] = payload.p_mutation;
      version += 1;
    }
    completed.push({ patch, applied });
    if (behavior && "dropResponse" in behavior) {
      // The server decision is already recorded; navigation may have canceled the route.
      await route.abort("failed").catch(() => {});
      return;
    }
    const duplicate = mutations[mutation] === payload.p_mutation && memos[field] === payload.p_value;
    const response = applied || duplicate
      ? [{ status: applied ? "saved" : "duplicate", id, revision: revisions[revision], mutation: mutations[mutation], value: memos[field] }]
      : [{ status: "conflict", id: null, revision: null, mutation: null, value: null }];
    if (behavior && "delayResponse" in behavior) {
      await behavior.delayResponse;
      return route.fulfill({ status: 200, json: response }).catch(() => {});
    }
    return route.fulfill({ status: 200, json: response });
  });
  return {
    completed,
    remoteEdit(field: string, value: string) {
      memos[field] = value;
      revisions[`${field}_version`] = crypto.randomUUID();
      mutations[`${field}_mutation`] = null;
      version += 1;
    },
  };
}
