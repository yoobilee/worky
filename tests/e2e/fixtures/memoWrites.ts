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
  await page.route("**/rest/v1/memos?**", async route => {
    const request = route.request();
    const params = new URL(request.url()).searchParams;
    const userFilter = params.get("user_id");
    const row = () => ({ ...memos, ...revisions, ...mutations, id, updated_at: stamp() });
    if (request.method() === "GET") {
      expect(userFilter).toMatch(/^eq\..+/);
      owner ??= userFilter!.slice(3);
      expect(userFilter).toBe(`eq.${owner}`);
      return route.fulfill({ json: [row()] });
    }

    const { user_id: insertedOwner, ...payload } = request.postDataJSON();
    const field = Object.keys(payload).find(key => !key.endsWith("_mutation"))!;
    const revision = `${field}_version`;
    const mutation = `${field}_mutation`;
    const patch = { [field]: payload[field] };
    expect(Object.keys(payload).sort()).toEqual([field, mutation].sort());
    expect(payload[mutation]).toMatch(/^[0-9a-f-]{36}$/);
    const conditional = request.method() === "PATCH";
    expect(conditional ? userFilter : insertedOwner).toBe(conditional ? `eq.${owner}` : owner);
    if (conditional) {
      expect(params.get("id")).toBe(`eq.${id}`);
      expect(params.get(revision)).toMatch(/^(eq\..+|is\.null)$/);
    } else {
      expect(request.method()).toBe("POST");
    }
    writes.push(patch);
    const behavior = await beforeWrite?.(patch);
    if (behavior && "status" in behavior) {
      completed.push({ patch, applied: false });
      return route.fulfill(behavior);
    }
    const applied = conditional
      ? params.get(revision) === `eq.${revisions[revision]}`
      : !request.headers().prefer?.includes("resolution=ignore-duplicates");
    if (applied) {
      Object.assign(memos, patch);
      revisions[revision] = crypto.randomUUID();
      mutations[mutation] = payload[mutation];
      version += 1;
    }
    completed.push({ patch, applied });
    if (behavior && "dropResponse" in behavior) {
      // The server decision is already recorded; navigation may have canceled the route.
      await route.abort("failed").catch(() => {});
      return;
    }
    if (behavior && "delayResponse" in behavior) {
      const response = applied ? [row()] : [];
      await behavior.delayResponse;
      return route.fulfill({ status: conditional ? 200 : 201, json: response }).catch(() => {});
    }
    return route.fulfill({ status: conditional ? 200 : 201, json: applied ? [row()] : [] });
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
