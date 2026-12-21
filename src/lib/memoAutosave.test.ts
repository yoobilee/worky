import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { getMemoAutosave } from "./memoAutosave";

const { getMemos, getMemoVersion, upsertMemos, getSession, onAuthStateChange } = vi.hoisted(() => ({
  getMemos: vi.fn(),
  getMemoVersion: vi.fn(),
  upsertMemos: vi.fn(),
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
}));
vi.mock("./db/memos", () => ({ getMemos, getMemoVersion, upsertMemos }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { getSession, onAuthStateChange } }) }));

type AuthListener = (event: AuthChangeEvent, session: Session | null) => void;
const listeners = new Set<AuthListener>();
const releases: (() => void)[] = [];
let currentUser: string | null;
const version = { id: "memo-row", updated_at: "2026-12-21T00:00:00Z" };

function writes() {
  return upsertMemos.mock.calls.map(([userId, patch]) => [userId, patch]);
}

function session(userId: string | null) {
  return userId ? { user: { id: userId } } as Session : null;
}

function changeUser(userId: string | null) {
  currentUser = userId;
  for (const listener of [...listeners]) listener(userId ? "SIGNED_IN" : "SIGNED_OUT", session(userId));
}

function acquire(userId: string) {
  const store = getMemoAutosave(userId);
  const release = store.subscribe(() => {});
  releases.push(release);
  return { store, release };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers();
  currentUser = "user-a";
  getMemos.mockResolvedValue({ work_memo: "existing", meeting_memo: "meeting", personal_memo: "personal" });
  getMemoVersion.mockResolvedValue(version);
  upsertMemos.mockResolvedValue(true);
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
  vi.resetAllMocks();
  vi.useRealTimers();
});

describe("memo autosave lifecycle", () => {
  it("keeps pending values and ordering on remount, then releases the idle store", async () => {
    const delayed = deferred();
    upsertMemos.mockImplementationOnce(async () => { await delayed.promise; return true; });
    const { store, release } = acquire("user-a");
    await store.ready;
    store.edit("work_memo", "slow work", vi.fn());
    await vi.advanceTimersByTimeAsync(500);
    store.edit("meeting_memo", "old meeting", vi.fn());
    await vi.advanceTimersByTimeAsync(500);
    release();
    const next = acquire("user-a");
    expect(next.store).toBe(store);
    expect(next.store.getSnapshot().meeting_memo).toMatchObject({ value: "old meeting", status: "saving" });
    next.store.edit("meeting_memo", "new meeting", vi.fn());
    await vi.advanceTimersByTimeAsync(500);
    expect(writes()).toEqual([["user-a", { work_memo: "slow work" }]]);
    delayed.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes()).toEqual([
      ["user-a", { work_memo: "slow work" }],
      ["user-a", { meeting_memo: "new meeting" }],
    ]);
    expect(next.store.getSnapshot().meeting_memo).toMatchObject({ value: "new meeting", status: "saved" });
    next.release();
    expect(listeners.size).toBe(0);
    const fresh = acquire("user-a");
    expect(fresh.store).not.toBe(store);
    await fresh.store.ready;
  });

  it("cancels a pending debounce when the same field is cleared after remount", async () => {
    const { store, release } = acquire("user-a");
    await store.ready;
    store.edit("work_memo", "pending", vi.fn());
    release();
    const next = acquire("user-a");
    next.store.clear("work_memo", vi.fn());
    await vi.advanceTimersByTimeAsync(500);
    expect(writes()).toEqual([["user-a", { work_memo: "" }]]);
    expect(next.store.getSnapshot().work_memo).toMatchObject({ value: "", status: "saved" });
  });

  it("cancels unsent work on logout even when the page is unmounted", async () => {
    const failure = vi.fn();
    const { store, release } = acquire("user-a");
    await store.ready;
    store.edit("work_memo", "logged out draft", failure);
    release();
    changeUser(null);
    await vi.advanceTimersByTimeAsync(500);
    expect(upsertMemos).not.toHaveBeenCalled();
    expect(failure).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });

  it("isolates another user and retains ordering if the original user signs back in", async () => {
    getMemos.mockImplementation(async (userId: string) => ({ work_memo: `stored ${userId}` }));
    const delayed = deferred();
    upsertMemos.mockImplementationOnce(async () => { await delayed.promise; return true; });
    const oldFailure = vi.fn();
    const { store } = acquire("user-a");
    await store.ready;
    store.edit("work_memo", "in flight", oldFailure);
    await vi.advanceTimersByTimeAsync(500);
    store.edit("meeting_memo", "queued old account", oldFailure);
    await vi.advanceTimersByTimeAsync(500);
    changeUser("user-b");
    expect(store.getSnapshot().work_memo.value).toBe("");
    const { store: other } = acquire("user-b");
    await other.ready;
    expect(other.getSnapshot().work_memo.value).toBe("stored user-b");
    other.edit("meeting_memo", "other account", vi.fn());
    await vi.advanceTimersByTimeAsync(500);
    expect(writes()).toEqual([
      ["user-a", { work_memo: "in flight" }],
      ["user-b", { meeting_memo: "other account" }],
    ]);
    changeUser("user-a");
    const { store: signedBackIn } = acquire("user-a");
    expect(signedBackIn).not.toBe(store);
    delayed.resolve();
    await signedBackIn.ready;
    signedBackIn.edit("meeting_memo", "fresh account input", vi.fn());
    await vi.advanceTimersByTimeAsync(500);
    expect(writes()).toEqual([
      ["user-a", { work_memo: "in flight" }],
      ["user-b", { meeting_memo: "other account" }],
      ["user-a", { meeting_memo: "fresh account input" }],
    ]);
    expect(oldFailure).not.toHaveBeenCalled();
  });

  it("does not dispatch an old request if authentication changed without a notification", async () => {
    const failure = vi.fn();
    const { store } = acquire("user-a");
    await store.ready;
    currentUser = "user-b";
    store.edit("work_memo", "wrong account", failure);
    await vi.advanceTimersByTimeAsync(500);
    expect(upsertMemos).not.toHaveBeenCalled();
    expect(failure).not.toHaveBeenCalled();
    expect(store.getSnapshot().work_memo).toMatchObject({ value: "", status: "idle" });
  });

  it("cancels a request if logout occurs while session verification is pending", async () => {
    const checked = deferred();
    getSession.mockImplementationOnce(async () => {
      await checked.promise;
      return { data: { session: session("user-a") }, error: null };
    });
    const failure = vi.fn();
    const { store } = acquire("user-a");
    await store.ready;
    store.edit("work_memo", "pending verification", failure);
    await vi.advanceTimersByTimeAsync(500);
    expect(getSession).toHaveBeenCalledOnce();
    changeUser(null);
    checked.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(upsertMemos).not.toHaveBeenCalled();
    expect(failure).not.toHaveBeenCalled();
  });

  it("retains the original restore value when a pending clear is confirmed twice", async () => {
    const delayed = deferred();
    upsertMemos.mockImplementationOnce(async () => {
      await delayed.promise;
      throw new Error("clear failed");
    });
    const failure = vi.fn();
    const { store } = acquire("user-a");
    await store.ready;
    store.clear("work_memo", failure);
    await vi.advanceTimersByTimeAsync(0);
    store.clear("work_memo", failure);
    delayed.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes()).toEqual([["user-a", { work_memo: "" }]]);
    expect(store.getSnapshot().work_memo).toMatchObject({ value: "existing", status: "failed" });
    expect(failure).toHaveBeenCalledOnce();
  });

  it("skips a queued clear when a later edit replaces it", async () => {
    const delayed = deferred();
    upsertMemos.mockImplementationOnce(async () => { await delayed.promise; return true; });
    const clearFailure = vi.fn();
    const { store } = acquire("user-a");
    await store.ready;
    store.edit("work_memo", "slow work", vi.fn());
    await vi.advanceTimersByTimeAsync(500);
    store.clear("meeting_memo", clearFailure);
    store.edit("meeting_memo", "after clear", vi.fn());
    await vi.advanceTimersByTimeAsync(500);
    expect(store.getSnapshot().meeting_memo.status).toBe("saving");
    delayed.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes()).toEqual([
      ["user-a", { work_memo: "slow work" }],
      ["user-a", { meeting_memo: "after clear" }],
    ]);
    expect(store.getSnapshot().meeting_memo).toMatchObject({ value: "after clear", status: "saved" });
    expect(clearFailure).not.toHaveBeenCalled();
  });

  it("preserves an unsaved restore value and failed state on remount after a clear fails", async () => {
    const delayed = deferred();
    upsertMemos.mockImplementationOnce(async () => {
      await delayed.promise;
      throw new Error("clear failed while away");
    });
    const { store, release } = acquire("user-a");
    await store.ready;
    store.edit("work_memo", "unsaved draft", vi.fn());
    store.clear("work_memo", vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    release();
    delayed.resolve();
    await vi.advanceTimersByTimeAsync(0);
    const next = acquire("user-a");
    expect(next.store.getSnapshot().work_memo).toMatchObject({ value: "unsaved draft", status: "failed" });
    next.store.edit("work_memo", "unsaved draft", vi.fn());
    await vi.advanceTimersByTimeAsync(500);
    expect(next.store.getSnapshot().work_memo).toMatchObject({ value: "unsaved draft", status: "saved" });
    next.release();
    expect(listeners.size).toBe(0);
  });

  it("rereads the version after a conflict while the latest authenticated attempt is current", async () => {
    const changedVersion = { ...version, updated_at: "2026-12-21T00:00:01Z" };
    getMemoVersion.mockResolvedValueOnce(version).mockResolvedValueOnce(changedVersion);
    upsertMemos.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const failure = vi.fn();
    const { store } = acquire("user-a");
    await store.ready;
    store.edit("work_memo", "latest", failure);
    await vi.advanceTimersByTimeAsync(500);
    expect(upsertMemos.mock.calls).toEqual([
      ["user-a", { work_memo: "latest" }, version],
      ["user-a", { work_memo: "latest" }, changedVersion],
    ]);
    expect(store.getSnapshot().work_memo).toMatchObject({ value: "latest", status: "saved" });
    expect(failure).not.toHaveBeenCalled();
  });

  it("retries the latest edit against the row created by a competing first insert", async () => {
    getMemoVersion.mockResolvedValueOnce(null).mockResolvedValueOnce(version);
    upsertMemos.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { store } = acquire("user-a");
    await store.ready;
    store.edit("work_memo", "latest first save", vi.fn());
    await vi.advanceTimersByTimeAsync(500);
    expect(upsertMemos.mock.calls).toEqual([
      ["user-a", { work_memo: "latest first save" }, null],
      ["user-a", { work_memo: "latest first save" }, version],
    ]);
    expect(store.getSnapshot().work_memo).toMatchObject({ value: "latest first save", status: "saved" });
  });

  it("does not retry a conflicted write after logout", async () => {
    const delayed = deferred();
    upsertMemos.mockImplementationOnce(async () => { await delayed.promise; return false; });
    const failure = vi.fn();
    const { store } = acquire("user-a");
    await store.ready;
    store.edit("work_memo", "old session", failure);
    await vi.advanceTimersByTimeAsync(500);
    changeUser(null);
    delayed.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(upsertMemos).toHaveBeenCalledOnce();
    expect(getMemoVersion).toHaveBeenCalledOnce();
    expect(failure).not.toHaveBeenCalled();
  });

  it("bounds conflict retries and preserves the latest draft instead of reporting a false save", async () => {
    upsertMemos.mockResolvedValue(false);
    const failure = vi.fn();
    const { store } = acquire("user-a");
    await store.ready;
    store.edit("work_memo", "latest", failure);
    await vi.advanceTimersByTimeAsync(500);
    expect(upsertMemos).toHaveBeenCalledTimes(3);
    expect(store.getSnapshot().work_memo).toMatchObject({ value: "latest", status: "failed" });
    expect(failure).toHaveBeenCalledOnce();
    upsertMemos.mockResolvedValue(true);
    store.edit("work_memo", "latest", vi.fn());
    await vi.advanceTimersByTimeAsync(500);
    expect(store.getSnapshot().work_memo.status).toBe("saved");
  });

  it("keeps at most one ready operation per memo during a long stalled request", async () => {
    const delayed = deferred();
    upsertMemos.mockImplementationOnce(async () => { await delayed.promise; return true; });
    const { store } = acquire("user-a");
    await store.ready;
    store.edit("work_memo", "stalled", vi.fn());
    await vi.advanceTimersByTimeAsync(500);
    // Inspect the internal queue deliberately: counting actual network writes
    // alone cannot detect retained superseded promises or failure callbacks.
    const ready = Reflect.get(store, "readyWrites") as Map<string, { value: string; onFailure: () => void }>;
    for (let index = 0; index < 50; index += 1) {
      const failure = vi.fn();
      store.edit("meeting_memo", `meeting ${index}`, failure);
      expect(ready.size).toBe(0);
      await vi.advanceTimersByTimeAsync(500);
      expect(ready.size).toBe(1);
      expect(ready.get("meeting_memo")).toMatchObject({ value: `meeting ${index}`, onFailure: failure });
    }
    store.edit("personal_memo", "personal latest", vi.fn());
    await vi.advanceTimersByTimeAsync(500);
    expect(ready.size).toBe(2);
    expect(upsertMemos).toHaveBeenCalledOnce();
    delayed.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes()).toEqual([
      ["user-a", { work_memo: "stalled" }],
      ["user-a", { meeting_memo: "meeting 49" }],
      ["user-a", { personal_memo: "personal latest" }],
    ]);
    expect(ready.size).toBe(0);
  });

  it("discards an unmounted failed draft on account change", async () => {
    upsertMemos.mockRejectedValueOnce(new Error("clear failed"));
    const { store, release } = acquire("user-a");
    await store.ready;
    store.edit("work_memo", "private unsaved draft", vi.fn());
    store.clear("work_memo", vi.fn());
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getSnapshot().work_memo).toMatchObject({ value: "private unsaved draft", status: "failed" });
    changeUser("user-b");
    expect(store.getSnapshot().work_memo.value).toBe("");
    expect(listeners.size).toBe(0);
    const { store: other } = acquire("user-b");
    await other.ready;
    expect(other.getSnapshot().work_memo).toMatchObject({ value: "existing", status: "idle" });
  });
});
