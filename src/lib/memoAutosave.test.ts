import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { fieldVersion, type MemoField, type MemoRow, type MemoVersion, type MemoWriteResult } from "./db/memos";
import { getMemoAutosave, hasMemoAutosave, MEMO_REQUEST_TIMEOUT } from "./memoAutosave";

const { getMemoRow, writeMemoField, getSession, onAuthStateChange } = vi.hoisted(() => ({
  getMemoRow: vi.fn(), writeMemoField: vi.fn(), getSession: vi.fn(), onAuthStateChange: vi.fn(),
}));
vi.mock("./db/memos", async importOriginal => ({ ...await importOriginal<typeof import("./db/memos")>(), getMemoRow, writeMemoField }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { getSession, onAuthStateChange } }) }));

type AuthListener = (event: AuthChangeEvent, session: Session | null) => void;
const listeners = new Set<AuthListener>();
const releases: (() => void)[] = [];
const rows = new Map<string, MemoRow>();
let currentUser: string | null;

function row(userId: string, work = "existing"): MemoRow {
  return { id: `row-${userId}`, work_memo: work, meeting_memo: "meeting", personal_memo: "personal",
    work_memo_version: "w0", meeting_memo_version: "m0", personal_memo_version: "p0",
    work_memo_mutation: null, meeting_memo_mutation: null, personal_memo_mutation: null };
}
function session(userId: string | null) { return userId ? { user: { id: userId }, access_token: "test-session" } as Session : null; }
function emit(event: AuthChangeEvent, userId: string | null) {
  currentUser = userId;
  for (const listener of [...listeners]) listener(event, session(userId));
}
function changeUser(userId: string | null) { emit(userId ? "SIGNED_IN" : "SIGNED_OUT", userId); }
function acquire(userId = "user-a") {
  const store = getMemoAutosave(userId);
  const release = store.subscribe(() => {});
  releases.push(release);
  return { store, release };
}
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function current(userId: string, field: MemoField) { return fieldVersion(rows.get(userId) ?? null, field); }
function remote(field: MemoField, value: string, userId = "user-a") {
  const record = rows.get(userId)!;
  record[field] = value;
  record[`${field}_version`] = crypto.randomUUID();
  record[`${field}_mutation`] = null;
}
type WriteArgs = [string, MemoField, string, MemoVersion, string, AbortSignal];
function applyWrite(userId: string, field: MemoField, value: string, base: MemoVersion, mutation: string, _signal: AbortSignal): MemoWriteResult {
  let record = rows.get(userId);
  const latest = current(userId, field);
  if ((base.id === null || base.id === latest.id) && latest.mutation === mutation && latest.value === value) {
    return { status: "duplicate", version: latest };
  }
  if (latest.id !== base.id || latest.revision !== base.revision) return { status: "conflict" };
  if (!record) {
    record = { id: `row-${userId}`, work_memo: "", meeting_memo: "", personal_memo: "",
      work_memo_version: null, meeting_memo_version: null, personal_memo_version: null,
      work_memo_mutation: null, meeting_memo_mutation: null, personal_memo_mutation: null };
    rows.set(userId, record);
  }
  record[field] = value;
  record[`${field}_version`] = crypto.randomUUID();
  record[`${field}_mutation`] = mutation;
  return { status: "saved", version: fieldVersion(record, field) };
}
function writes() { return writeMemoField.mock.calls.map(([userId, field, value]) => [userId, field, value]); }
const tick = (ms = 500) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  currentUser = "user-a";
  rows.set("user-a", row("user-a"));
  rows.set("user-b", row("user-b", "private B"));
  getMemoRow.mockImplementation(async (userId: string) => rows.has(userId) ? { ...rows.get(userId)! } : null);
  writeMemoField.mockImplementation(async (...args: WriteArgs) => applyWrite(...args));
  getSession.mockImplementation(async () => ({ data: { session: session(currentUser) }, error: null }));
  onAuthStateChange.mockImplementation((callback: AuthListener) => {
    listeners.add(callback);
    return { data: { subscription: { unsubscribe: () => listeners.delete(callback) } } };
  });
});
afterEach(async () => {
  changeUser(null);
  for (const release of releases.splice(0)) release();
  await vi.runAllTimersAsync();
  expect(listeners.size).toBe(0);
  rows.clear();
  vi.resetAllMocks();
  vi.useRealTimers();
});

describe("memo autosave lifecycle and field conflicts", () => {
  it("keeps a normal edit from the displayed A render after the store reads B and C", async () => {
    const { store } = acquire(); await store.ready;
    const displayed = store.getSnapshot().work_memo;
    remote("work_memo", "B"); await store.refresh();
    remote("work_memo", "C"); await store.refresh();
    store.edit("work_memo", "draft from A", vi.fn(), displayed);
    await tick();
    expect(current("user-a", "work_memo").value).toBe("C");
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "conflict", value: "draft from A", conflict: { value: "C" } });
    expect(Object.isFrozen(displayed)).toBe(true);
    expect(Object.isFrozen(displayed.base)).toBe(true);
    expect(displayed.base?.value).toBe("existing");
    expect(writeMemoField).not.toHaveBeenCalled();
  });

  it("uses the snapshot from when a clear confirmation was opened", async () => {
    const { store } = acquire(); await store.ready;
    const displayed = store.getSnapshot().work_memo;
    remote("work_memo", "remote B"); await store.refresh();
    store.clear("work_memo", vi.fn(), displayed); await tick();
    expect(writeMemoField).not.toHaveBeenCalled();
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "conflict", value: "existing", conflict: { value: "remote B" } });
    expect(current("user-a", "work_memo").value).toBe("remote B");
  });

  it("keeps stale input conflicted even if a write based on a newer render is active", async () => {
    const { store } = acquire(); await store.ready;
    const displayed = store.getSnapshot().work_memo;
    remote("work_memo", "remote B"); await store.refresh();
    const stalled = deferred();
    writeMemoField.mockImplementationOnce(async (...args: WriteArgs) => { await stalled.promise; return applyWrite(...args); });
    store.edit("work_memo", "valid B edit", vi.fn(), store.getSnapshot().work_memo); await tick();
    store.edit("work_memo", "stale A edit", vi.fn(), displayed);
    expect(store.reapply("work_memo", vi.fn(), store.getSnapshot().work_memo)).toBe(false);
    stalled.resolve(); await tick(0);
    expect(current("user-a", "work_memo").value).toBe("valid B edit");
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "conflict", value: "stale A edit", conflict: { value: "valid B edit" } });
  });

  it("can follow its own confirmed predecessor without adopting an external revision", async () => {
    const { store } = acquire(); await store.ready;
    store.edit("work_memo", "first", vi.fn(), store.getSnapshot().work_memo);
    const displayed = store.getSnapshot().work_memo;
    await tick();
    store.edit("work_memo", "next", vi.fn(), displayed); await tick();
    expect(current("user-a", "work_memo").value).toBe("next");
    remote("work_memo", "foreign"); await store.refresh();
    store.edit("work_memo", "stale next", vi.fn(), displayed); await tick();
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "conflict", value: "stale next", conflict: { value: "foreign" } });
    expect(current("user-a", "work_memo").value).toBe("foreign");
  });

  it("keeps a stale retry from replacing a remote value or resending a confirmed clear", async () => {
    const { store } = acquire(); await store.ready;
    writeMemoField.mockRejectedValueOnce(Error("failed"));
    store.edit("work_memo", "draft", vi.fn(), store.getSnapshot().work_memo); await tick();
    const failed = store.getSnapshot().work_memo;
    remote("work_memo", "remote B"); await store.refresh();
    store.retry("work_memo", vi.fn(), failed); await tick();
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "conflict", value: "draft", conflict: { value: "remote B" } });
    expect(writeMemoField).toHaveBeenCalledOnce();
    await store.useServer("work_memo", store.getSnapshot().work_memo);
    const stalled = deferred<MemoVersion | null>();
    writeMemoField.mockImplementationOnce(async (...args: WriteArgs) => { applyWrite(...args); return stalled.promise; });
    store.clear("work_memo", vi.fn(), store.getSnapshot().work_memo); await tick(MEMO_REQUEST_TIMEOUT);
    const failedClear = store.getSnapshot().work_memo;
    await store.refresh();
    store.retry("work_memo", vi.fn(), failedClear); await tick();
    expect(current("user-a", "work_memo").value).toBe("");
    expect(writeMemoField).toHaveBeenCalledTimes(2);
    stalled.resolve(null);
  });

  it("does not retry an earlier failed render over a newer failed draft", async () => {
    const { store } = acquire(); await store.ready;
    writeMemoField.mockRejectedValueOnce(Error("first failed"));
    store.edit("work_memo", "first draft", vi.fn(), store.getSnapshot().work_memo); await tick();
    const displayed = store.getSnapshot().work_memo;
    writeMemoField.mockRejectedValueOnce(Error("second failed"));
    store.edit("work_memo", "second draft", vi.fn(), displayed); await tick();
    store.retry("work_memo", vi.fn(), displayed); await tick();
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "failed", value: "second draft" });
    expect(writeMemoField).toHaveBeenCalledTimes(2);
    expect(current("user-a", "work_memo").value).toBe("existing");
  });
  it("keeps same-field ordering on remount and releases an idle store", async () => {
    const stalled = deferred();
    writeMemoField.mockImplementationOnce(async (...args: WriteArgs) => { await stalled.promise; return applyWrite(...args); });
    const { store, release } = acquire(); await store.ready;
    store.edit("work_memo", "first", vi.fn(), store.getSnapshot().work_memo); await tick();
    store.edit("work_memo", "obsolete", vi.fn(), store.getSnapshot().work_memo); await tick();
    release();
    const next = acquire(); expect(next.store).toBe(store);
    expect(store.getSnapshot().work_memo).toMatchObject({ value: "obsolete", status: "saving" });
    store.edit("work_memo", "latest", vi.fn(), store.getSnapshot().work_memo); await tick();
    expect(writes()).toEqual([["user-a", "work_memo", "first"]]);
    stalled.resolve(); await tick(0);
    expect(writes()).toEqual([["user-a", "work_memo", "first"], ["user-a", "work_memo", "latest"]]);
    expect(current("user-a", "work_memo").value).toBe("latest");
    expect(store.getSnapshot().work_memo.status).toBe("saved");
    next.release(); expect(listeners.size).toBe(0);
    expect(acquire().store).not.toBe(store);
  });

  it("cancels a pending edit when the same field is cleared after remount", async () => {
    const { store, release } = acquire(); await store.ready;
    store.edit("work_memo", "pending", vi.fn(), store.getSnapshot().work_memo); release();
    const next = acquire().store; next.clear("work_memo", vi.fn(), next.getSnapshot().work_memo); await tick();
    expect(writes()).toEqual([["user-a", "work_memo", ""]]);
    expect(store.getSnapshot().work_memo).toMatchObject({ value: "", status: "saved" });
  });

  it("cancels unsent work and discards failed drafts on actual logout", async () => {
    const failure = vi.fn();
    const { store, release } = acquire(); await store.ready;
    store.edit("work_memo", "logged out draft", failure, store.getSnapshot().work_memo); release();
    changeUser(null); await tick();
    expect(writeMemoField).not.toHaveBeenCalled(); expect(failure).not.toHaveBeenCalled();
    expect(store.getSnapshot().work_memo.value).toBe(""); expect(listeners.size).toBe(0);
  });

  it("isolates accounts and a late old session cannot overwrite a re-login save", async () => {
    const stalled = deferred();
    writeMemoField.mockImplementationOnce(async (...args: WriteArgs) => { await stalled.promise; return applyWrite(...args); });
    const { store } = acquire(); await store.ready;
    store.edit("work_memo", "old session", vi.fn(), store.getSnapshot().work_memo); await tick();
    store.edit("meeting_memo", "unsent private", vi.fn(), store.getSnapshot().meeting_memo);
    changeUser("user-b"); const other = acquire("user-b").store; await other.ready;
    expect(other.getSnapshot().work_memo.value).toBe("private B");
    other.edit("meeting_memo", "other account", vi.fn(), other.getSnapshot().meeting_memo); await tick();
    changeUser("user-a"); const fresh = acquire().store; await fresh.ready;
    fresh.edit("work_memo", "new login", vi.fn(), fresh.getSnapshot().work_memo); await tick();
    stalled.resolve(); await tick(0);
    expect(current("user-a", "work_memo").value).toBe("new login");
    expect(current("user-a", "meeting_memo").value).toBe("meeting");
    expect(current("user-b", "meeting_memo").value).toBe("other account");
    expect(store.getSnapshot().work_memo.value).toBe("");
  });

  it("does not dispatch if authentication changed without notification", async () => {
    const { store } = acquire(); await store.ready;
    currentUser = "user-b";
    const failure = vi.fn(); store.edit("work_memo", "wrong account", failure, store.getSnapshot().work_memo); await tick();
    expect(writeMemoField).not.toHaveBeenCalled(); expect(failure).not.toHaveBeenCalled();
    expect(store.getSnapshot().work_memo.value).toBe("");
    expect(hasMemoAutosave("user-a")).toBe(false);
    changeUser("user-a");
    const recovered = acquire().store; await recovered.ready;
    expect(recovered).not.toBe(store);
    recovered.edit("work_memo", "reconnected", vi.fn(), recovered.getSnapshot().work_memo); await tick();
    expect(recovered.getSnapshot().work_memo.status).toBe("saved");
  });

  it("does not dispatch if logout occurs during session verification", async () => {
    const { store } = acquire(); await store.ready;
    const checked = deferred();
    getSession.mockImplementationOnce(async () => { await checked.promise; return { data: { session: session("user-a") }, error: null }; });
    store.edit("work_memo", "pending verification", vi.fn(), store.getSnapshot().work_memo); await tick();
    changeUser(null); checked.resolve(); await tick(0);
    expect(writeMemoField).not.toHaveBeenCalled();
  });

  it("retains the original restore value when a pending clear is confirmed twice", async () => {
    const stalled = deferred();
    writeMemoField.mockImplementationOnce(async () => { await stalled.promise; throw Error("clear failed"); });
    const { store } = acquire(); await store.ready;
    const failure = vi.fn(); store.clear("work_memo", failure, store.getSnapshot().work_memo); await tick(0);
    store.clear("work_memo", failure, store.getSnapshot().work_memo); stalled.resolve(); await tick(0);
    expect(writes()).toEqual([["user-a", "work_memo", ""]]);
    expect(store.getSnapshot().work_memo).toMatchObject({ value: "existing", status: "failed" });
    expect(failure).toHaveBeenCalledOnce();
  });

  it("a later edit supersedes a delayed clear without restoring obsolete text", async () => {
    const stalled = deferred();
    writeMemoField.mockImplementationOnce(async () => { await stalled.promise; throw Error("clear failed"); });
    const { store } = acquire(); await store.ready;
    const failure = vi.fn(); store.clear("work_memo", failure, store.getSnapshot().work_memo); await tick(0);
    store.edit("work_memo", "after clear", vi.fn(), store.getSnapshot().work_memo); await tick(); stalled.resolve(); await tick(0);
    expect(current("user-a", "work_memo").value).toBe("after clear");
    expect(store.getSnapshot().work_memo).toMatchObject({ value: "after clear", status: "saved" });
    expect(failure).not.toHaveBeenCalled();
  });

  it("preserves unsaved restore text after failure while away and allows retry", async () => {
    const { store, release } = acquire(); await store.ready;
    writeMemoField.mockRejectedValueOnce(Error("clear failed"));
    store.edit("work_memo", "unsaved draft", vi.fn(), store.getSnapshot().work_memo); store.clear("work_memo", vi.fn(), store.getSnapshot().work_memo); release(); await tick();
    const next = acquire(); await store.ready;
    expect(store.getSnapshot().work_memo).toMatchObject({ value: "unsaved draft", status: "failed" });
    store.retry("work_memo", vi.fn(), store.getSnapshot().work_memo); await tick();
    expect(current("user-a", "work_memo").value).toBe("unsaved draft");
    next.release(); expect(listeners.size).toBe(0);
  });

  it("does not rebase an older active draft over a remote same-field update", async () => {
    const stalled = deferred();
    writeMemoField.mockImplementationOnce(async (...args: WriteArgs) => { await stalled.promise; return applyWrite(...args); });
    const { store } = acquire(); await store.ready;
    store.edit("work_memo", "older draft", vi.fn(), store.getSnapshot().work_memo); await tick();
    remote("work_memo", "newer remote"); stalled.resolve(); await tick(0);
    expect(writeMemoField).toHaveBeenCalledOnce();
    expect(current("user-a", "work_memo").value).toBe("newer remote");
    expect(store.getSnapshot().work_memo).toMatchObject({ value: "older draft", status: "conflict", conflict: { value: "newer remote" } });
    store.edit("work_memo", "edited draft", vi.fn(), store.getSnapshot().work_memo); await tick();
    expect(writeMemoField).toHaveBeenCalledOnce();
    store.reapply("work_memo", vi.fn(), store.getSnapshot().work_memo); await tick(0);
    expect(current("user-a", "work_memo").value).toBe("edited draft");
  });

  it("uses the version seen before debounce even if a remote field changes back to the same text", async () => {
    const { store } = acquire(); await store.ready;
    store.edit("work_memo", "older draft", vi.fn(), store.getSnapshot().work_memo);
    remote("work_memo", "changed"); remote("work_memo", "existing"); await tick();
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "conflict", conflict: { value: "existing" }, value: "older draft" });
    const shown = store.getSnapshot().work_memo;
    remote("work_memo", "changed again"); store.reapply("work_memo", vi.fn(), shown); await tick(0);
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "conflict", conflict: { value: "changed again" }, value: "older draft" });
    await store.useServer("work_memo", store.getSnapshot().work_memo);
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "idle", value: "changed again" });
  });

  it("rejects a choice from an earlier conflict render after consecutive refreshes", async () => {
    const { store } = acquire(); await store.ready;
    store.edit("work_memo", "local draft", vi.fn(), store.getSnapshot().work_memo);
    remote("work_memo", "shown A"); await tick();
    const shown = store.getSnapshot().work_memo;
    expect(Object.isFrozen(shown) && Object.isFrozen(shown.conflict)).toBe(true);
    remote("work_memo", "B"); await store.refresh();
    remote("work_memo", "C"); await store.refresh();
    const count = writeMemoField.mock.calls.length;
    // Simulate the click handler from the still-displayed React render.
    store.reapply("work_memo", vi.fn(), shown); await tick(0);
    await store.useServer("work_memo", shown);
    store.reapply("work_memo", vi.fn(), shown); await tick(0);
    expect(writeMemoField).toHaveBeenCalledTimes(count);
    expect(current("user-a", "work_memo").value).toBe("C");
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "conflict", value: "local draft" });
    const latest = store.getSnapshot().work_memo;
    expect(shown.conflict!.value).toBe("shown A");
    expect(latest.conflict!.value).toBe("C");
    store.reapply("work_memo", vi.fn(), latest);
    store.reapply("work_memo", vi.fn(), latest);
    await tick(0);
    expect(writeMemoField).toHaveBeenCalledTimes(count + 1);
    expect(current("user-a", "work_memo").value).toBe("local draft");
  });

  it("keeps the local draft if the server choice is stale or its confirming read fails", async () => {
    const { store } = acquire(); await store.ready;
    store.edit("work_memo", "local draft", vi.fn(), store.getSnapshot().work_memo);
    remote("work_memo", "shown A"); await tick();
    const shown = store.getSnapshot().work_memo;
    getMemoRow.mockRejectedValueOnce(new Error("offline"));
    await store.useServer("work_memo", shown);
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "conflict", value: "local draft" });
    remote("work_memo", "server B");
    await store.useServer("work_memo", shown);
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "conflict", value: "local draft", conflict: { value: "server B" } });
    await store.useServer("work_memo", store.getSnapshot().work_memo);
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "idle", value: "server B" });
  });

  it.each([ ["work_memo", "meeting_memo"], ["meeting_memo", "work_memo"] ] as const)(
    "keeps the pending %s/%s draft when refresh sees the first insert", async (first, second) => {
      rows.delete("user-a");
      const { store } = acquire(); await store.ready;
      store.edit(first, "first", vi.fn(), store.getSnapshot()[first]); await tick(250);
      store.edit(second, "second", vi.fn(), store.getSnapshot()[second]); await tick(250);
      expect(current("user-a", first).value).toBe("first");
      await store.refresh();
      expect(store.getSnapshot()[second]).toMatchObject({ status: "saving", value: "second" });
      await tick(249); expect(current("user-a", second).value).toBe("");
      await tick(1); expect(current("user-a", second).value).toBe("second");
    },
  );

  it("allows independent fields including competing first inserts without overriding the winner", async () => {
    rows.delete("user-a");
    const { store } = acquire(); await store.ready;
    store.edit("work_memo", "first work", vi.fn(), store.getSnapshot().work_memo); store.edit("meeting_memo", "first meeting", vi.fn(), store.getSnapshot().meeting_memo); await tick();
    expect(current("user-a", "work_memo").value).toBe("first work");
    expect(current("user-a", "meeting_memo").value).toBe("first meeting");
    expect(store.getSnapshot().meeting_memo.status).toBe("saved");
  });

  it("rejects a competing first insert of the same field", async () => {
    rows.delete("user-a");
    const { store } = acquire(); await store.ready;
    store.edit("work_memo", "older first", vi.fn(), store.getSnapshot().work_memo);
    rows.set("user-a", row("user-a", "winner")); await tick();
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "conflict", value: "older first", conflict: { value: "winner" } });
    expect(writeMemoField).toHaveBeenCalledOnce();
  });

  it("confirms a lost response by mutation UUID without resending it", async () => {
    writeMemoField.mockImplementationOnce(async (...args: WriteArgs) => { applyWrite(...args); throw Error("lost response"); });
    const { store } = acquire(); await store.ready;
    store.edit("work_memo", "committed", vi.fn(), store.getSnapshot().work_memo); await tick();
    expect(writeMemoField).toHaveBeenCalledOnce();
    expect(store.getSnapshot().work_memo.status).toBe("saved");
    const original = writeMemoField.mock.calls[0] as WriteArgs;
    expect(applyWrite(...original).status).toBe("duplicate");
    store.edit("work_memo", "later", vi.fn(), store.getSnapshot().work_memo); await tick();
    expect(current("user-a", "work_memo").value).toBe("later");
    expect(applyWrite(...original).status).toBe("conflict");
  });

  it("a stalled request does not block other fields and a late write cannot clobber the next save", async () => {
    const stalled = deferred();
    writeMemoField.mockImplementationOnce(async (...args: WriteArgs) => { await stalled.promise; return applyWrite(...args); });
    const { store } = acquire(); await store.ready;
    store.edit("work_memo", "stalled", vi.fn(), store.getSnapshot().work_memo); await tick();
    store.edit("meeting_memo", "independent", vi.fn(), store.getSnapshot().meeting_memo); await tick();
    expect(store.getSnapshot().meeting_memo.status).toBe("saved");
    await tick(MEMO_REQUEST_TIMEOUT);
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "failed", value: "stalled" });
    expect((writeMemoField.mock.calls[0] as WriteArgs)[5].aborted).toBe(true);
    store.edit("work_memo", "recovered", vi.fn(), store.getSnapshot().work_memo); await tick();
    stalled.resolve(); await tick(0);
    expect(current("user-a", "work_memo").value).toBe("recovered");
    expect(store.getSnapshot().work_memo.status).toBe("saved");
  });

  it("can follow its own timed-out predecessor already committed", async () => {
    const stalled = deferred();
    writeMemoField.mockImplementationOnce(async (...args: WriteArgs) => { applyWrite(...args); await stalled.promise; return null; });
    const { store } = acquire(); await store.ready;
    store.edit("work_memo", "uncertain", vi.fn(), store.getSnapshot().work_memo); await tick();
    store.edit("work_memo", "newer local", vi.fn(), store.getSnapshot().work_memo); await tick(MEMO_REQUEST_TIMEOUT + 500);
    expect(current("user-a", "work_memo").value).toBe("newer local");
    expect(store.getSnapshot().work_memo.status).toBe("saved");
    stalled.resolve(); await tick(0);
  });

  it("confirms a timed-out clear even while showing the restored draft", async () => {
    const stalled = deferred<MemoVersion | null>();
    writeMemoField.mockImplementationOnce(async (...args: WriteArgs) => {
      applyWrite(...args);
      return stalled.promise;
    });
    const { store } = acquire(); await store.ready;
    store.clear("work_memo", vi.fn(), store.getSnapshot().work_memo); await tick(MEMO_REQUEST_TIMEOUT);
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "failed", value: "existing" });
    await store.refresh();
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "saved", value: "" });
    stalled.resolve(null);
  });

  it("does not follow a lost-response mutation after an intervening remote edit", async () => {
    writeMemoField.mockImplementationOnce(async (...args: WriteArgs) => {
      applyWrite(...args);
      remote("work_memo", "remote latest");
      throw Error("response lost");
    });
    const { store } = acquire(); await store.ready;
    store.edit("work_memo", "older local", vi.fn(), store.getSnapshot().work_memo); await tick();
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "conflict", conflict: { value: "remote latest" }, value: "older local" });
    expect(writeMemoField).toHaveBeenCalledOnce();
  });

  it("recovers an initially unavailable session without creating another stale store", async () => {
    currentUser = null;
    const { store } = acquire(); await store.ready;
    expect(store.getSnapshot().work_memo).toMatchObject({ loaded: false, status: "failed" });
    changeUser("user-a"); await tick(0); await store.ready;
    expect(store.getSnapshot().work_memo).toMatchObject({ loaded: true, value: "existing" });
    store.edit("work_memo", "recovered", vi.fn(), store.getSnapshot().work_memo); await tick();
    expect(store.getSnapshot().work_memo.status).toBe("saved");
  });

  it("rechecks authentication when recovery arrives during a failing initial read", async () => {
    const stale = deferred<{ data: { session: null }; error: null }>();
    getSession.mockImplementationOnce(() => stale.promise);
    const { store } = acquire();
    changeUser("user-a");
    await tick(0);
    stale.resolve({ data: { session: null }, error: null });
    await tick(0);
    expect(store.getSnapshot().work_memo).toMatchObject({ loaded: true, value: "existing" });
    store.edit("work_memo", "recovered", vi.fn(), store.getSnapshot().work_memo); await tick();
    expect(current("user-a", "work_memo").value).toBe("recovered");
  });

  it("keeps an explicit conflict resolution version fixed across a timeout and first-row creation", async () => {
    const { store } = acquire(); await store.ready;
    store.edit("work_memo", "local draft", vi.fn(), store.getSnapshot().work_memo);
    rows.delete("user-a"); await tick();
    const displayed = store.getSnapshot().work_memo;
    expect(displayed.conflict!.id).toBeNull();
    // The server choice was an absent row. A timed-out resolution must not
    // silently adopt a row created after that choice, even if its field is blank.
    const stalled = deferred<MemoVersion | null>();
    writeMemoField.mockImplementationOnce(() => stalled.promise);
    store.reapply("work_memo", vi.fn(), displayed);
    await tick(MEMO_REQUEST_TIMEOUT);
    applyWrite("user-a", "meeting_memo", "new row", current("user-a", "meeting_memo"), crypto.randomUUID(), new AbortController().signal);
    await store.refresh();
    expect(store.getSnapshot().work_memo).toMatchObject({ status: "conflict", value: "local draft", conflict: { id: "row-user-a", value: "" } });
    stalled.resolve(null);
  });

  it("bounds pending callbacks and cancels abandoned refreshes during repeated navigation", async () => {
    const stalled = deferred();
    writeMemoField.mockImplementationOnce(async (...args: WriteArgs) => { await stalled.promise; return applyWrite(...args); });
    const { store, release } = acquire(); await store.ready;
    store.edit("work_memo", "stalled", vi.fn(), store.getSnapshot().work_memo); await tick(); release();
    const readSignals: AbortSignal[] = [];
    getMemoRow.mockImplementation(async (_user: string, signal: AbortSignal) => {
      readSignals.push(signal); return new Promise<MemoRow>(() => {});
    });
    for (let index = 0; index < 30; index += 1) {
      const next = acquire(); await tick(0);
      store.edit("work_memo", `draft ${index}`, vi.fn(), store.getSnapshot().work_memo);
      next.release(); await tick(0);
      expect(listeners.size).toBe(1);
      expect((Reflect.get(store, "listeners") as Set<unknown>).size).toBe(0);
    }
    expect(readSignals).toHaveLength(30); expect(readSignals.every(signal => signal.aborted)).toBe(true);
    const slots = Reflect.get(store, "slots");
    expect(slots.work_memo.pending.value).toBe("draft 29");
    expect(slots.work_memo.active.attempt.value).toBe("stalled");
    expect(writeMemoField).toHaveBeenCalledOnce();
    changeUser(null); stalled.resolve(); await tick(0);
    expect(slots.work_memo.pending).toBeUndefined(); expect(slots.work_memo.active).toBeUndefined();
  });

  it("preserves the mounted editor through transient auth error and recovery", async () => {
    const { store } = acquire(); await store.ready;
    emit("INITIAL_SESSION", null);
    const failure = vi.fn(); store.edit("work_memo", "retained during auth error", failure, store.getSnapshot().work_memo); await tick();
    expect(store.getSnapshot().work_memo).toMatchObject({ value: "retained during auth error", status: "failed" });
    expect(failure).toHaveBeenCalledOnce(); expect(writeMemoField).not.toHaveBeenCalled();
    changeUser("user-a"); await tick(0); store.retry("work_memo", vi.fn(), store.getSnapshot().work_memo); await tick();
    expect(store.getSnapshot().work_memo.status).toBe("saved");
  });

  it("refreshes clean fields and exposes a conflict for a retained failed draft", async () => {
    const { store, release } = acquire(); await store.ready;
    writeMemoField.mockRejectedValueOnce(Error("request failed"));
    store.edit("work_memo", "retained", vi.fn(), store.getSnapshot().work_memo); await tick(); release();
    remote("meeting_memo", "remote meeting"); remote("work_memo", "remote work");
    const next = acquire(); await next.store.ready;
    expect(next.store.getSnapshot().meeting_memo.value).toBe("remote meeting");
    expect(next.store.getSnapshot().work_memo).toMatchObject({ value: "retained", status: "conflict", conflict: { value: "remote work" } });
    next.release(); changeUser("user-b"); expect(store.getSnapshot().work_memo.value).toBe("");
  });

  it("does not enable writes if the initial read failed and can retry loading", async () => {
    getMemoRow.mockRejectedValueOnce(Error("read unavailable"));
    const { store } = acquire(); await store.ready;
    expect(store.getSnapshot().work_memo).toMatchObject({ loaded: false, status: "failed" });
    store.edit("work_memo", "unbased", vi.fn(), store.getSnapshot().work_memo); await tick(); expect(writeMemoField).not.toHaveBeenCalled();
    store.retry("work_memo", vi.fn(), store.getSnapshot().work_memo); await store.ready;
    expect(store.getSnapshot().work_memo).toMatchObject({ loaded: true, value: "existing" });
  });
});
