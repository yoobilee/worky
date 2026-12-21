import { expect, type Page } from "@playwright/test";

type Patch = Record<string, string>;
type WriteBehavior = { status: number; json: { message: string } } | { dropResponse: true } | void;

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
  let owner: string | undefined;
  const stamp = () => new Date(Date.UTC(2026, 8, 27) + version).toISOString();
  const completed: { patch: Patch; applied: boolean }[] = [];
  await page.route("**/rest/v1/memos?**", async route => {
    const request = route.request();
    const params = new URL(request.url()).searchParams;
    const userFilter = params.get("user_id");
    const row = () => ({ ...memos, id, updated_at: stamp() });
    if (request.method() === "GET") {
      expect(userFilter).toMatch(/^eq\..+/);
      owner ??= userFilter!.slice(3);
      expect(userFilter).toBe(`eq.${owner}`);
      return route.fulfill({ json: [row()] });
    }

    const { user_id: insertedOwner, ...patch } = request.postDataJSON();
    const conditional = request.method() === "PATCH";
    expect(conditional ? userFilter : insertedOwner).toBe(conditional ? `eq.${owner}` : owner);
    if (conditional) {
      expect(params.get("id")).toBe(`eq.${id}`);
      expect(params.get("updated_at")).toMatch(/^eq\..+/);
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
      ? params.get("updated_at") === `eq.${stamp()}`
      : !request.headers().prefer?.includes("resolution=ignore-duplicates");
    if (applied) {
      Object.assign(memos, patch);
      version += 1;
    }
    completed.push({ patch, applied });
    if (behavior && "dropResponse" in behavior) {
      // The server decision is already recorded; navigation may have canceled the route.
      await route.abort("failed").catch(() => {});
      return;
    }
    return route.fulfill({ status: conditional ? 200 : 201, json: applied ? [row()] : [] });
  });
  return completed;
}
