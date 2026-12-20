import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { getMemoAutosave } from "./memoAutosave";

const { getMemos, upsertMemos, getSession, onAuthStateChange } = vi.hoisted(() => ({
  getMemos: vi.fn(),
  upsertMemos: vi.fn(),
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
}));
vi.mock("./db/memos", () => ({ getMemos, upsertMemos }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { getSession, onAuthStateChange } }) }));

type AuthListener = (event: AuthChangeEvent, session: Session | null) => void;
const listeners = new Set<AuthListener>();
const releases: (() => void)[] = [];
let currentUser: string | null;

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
  upsertMemos.mockResolvedValue(undefined);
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
    upsertMemos.mockImplementationOnce(() => delayed.promise);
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
    expect(upsertMemos.mock.calls).toEqual([["user-a", { work_memo: "slow work" }]]);
    delayed.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(upsertMemos.mock.calls).toEqual([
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
    expect(upsertMemos.mock.calls).toEqual([["user-a", { work_memo: "" }]]);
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
    upsertMemos.mockImplementationOnce(() => delayed.promise);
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
    expect(upsertMemos.mock.calls).toEqual([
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
    expect(upsertMemos.mock.calls).toEqual([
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
    expect(failure).toHaveBeenCalledOnce();
    expect(store.getSnapshot().work_memo.status).toBe("failed");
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
    expect(upsertMemos.mock.calls).toEqual([["user-a", { work_memo: "" }]]);
    expect(store.getSnapshot().work_memo).toMatchObject({ value: "existing", status: "failed" });
    expect(failure).toHaveBeenCalledOnce();
  });

  it("skips a queued clear when a later edit replaces it", async () => {
    const delayed = deferred();
    upsertMemos.mockImplementationOnce(() => delayed.promise);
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
    expect(upsertMemos.mock.calls).toEqual([
      ["user-a", { work_memo: "slow work" }],
      ["user-a", { meeting_memo: "after clear" }],
    ]);
    expect(store.getSnapshot().meeting_memo).toMatchObject({ value: "after clear", status: "saved" });
    expect(clearFailure).not.toHaveBeenCalled();
  });
});
