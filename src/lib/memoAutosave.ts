import { fieldVersion, getMemoRow, MEMO_FIELDS, writeMemoField, type MemoField, type MemoVersion } from "./db/memos";
import { createClient } from "@/lib/supabase/client";

export type { MemoField } from "./db/memos";
type SaveStatus = "idle" | "saving" | "saved" | "failed" | "conflict";
type MemoState = { value: string; status: SaveStatus; loaded: boolean; serverValue?: string };
export type MemoSnapshot = Record<MemoField, MemoState>;

export const EMPTY_MEMOS: MemoSnapshot = {
  work_memo: { value: "", status: "idle", loaded: false },
  meeting_memo: { value: "", status: "idle", loaded: false },
  personal_memo: { value: "", status: "idle", loaded: false },
};

export const MEMO_REQUEST_TIMEOUT = 10_000;
type Timer = ReturnType<typeof setTimeout>;
type Attempt = { value: string; mutation: string; restore?: string; onFailure: () => void; timer?: Timer };
type UncertainWrite = Pick<Attempt, "value" | "mutation">;
type Slot = {
  base?: MemoVersion;
  pending?: Attempt;
  active?: { attempt: Attempt; controller: AbortController };
  uncertain?: UncertainWrite;
  conflict?: MemoVersion;
  savedTimer?: Timer;
  generation: number;
};
type SaveResult = { kind: "saved" | "conflict"; version: MemoVersion };
const stores = new Map<string, MemoAutosave>();

export function getMemoAutosave(userId: string): MemoAutosave {
  return stores.get(userId) ?? new MemoAutosave(userId);
}

export function hasMemoAutosave(userId: string): boolean {
  return stores.has(userId);
}

// Bound the coordinator's lifetime even if a transport or auth refresh ignores
// cancellation. The work receives only request data, never store/listener state.
async function bounded<T>(controller: AbortController, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const { signal } = controller;
  let rejectAbort!: (reason: Error) => void;
  const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
  const onAbort = () => rejectAbort(new Error("Memo request canceled or timed out"));
  signal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), MEMO_REQUEST_TIMEOUT);
  try {
    signal.throwIfAborted();
    return await Promise.race([work(signal), aborted]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

class AccountChanged extends Error {}
async function verifySession(userId: string, signal: AbortSignal) {
  const { data, error } = await createClient().auth.getSession();
  signal.throwIfAborted();
  if (data.session && data.session.user.id !== userId) throw new AccountChanged();
  if (error || !data.session) throw new Error("Memo session unavailable");
}

function sameVersion(a: MemoVersion, b: MemoVersion) {
  return a.id === b.id && a.revision === b.revision;
}

function confirms(base: MemoVersion, version: MemoVersion, attempt: UncertainWrite | undefined) {
  return (base.id === null || base.id === version.id) && !!attempt &&
    version.mutation === attempt.mutation && version.value === attempt.value;
}

function canFollow(base: MemoVersion, latest: MemoVersion, uncertain?: UncertainWrite) {
  // A competing first insert is safe only if this field is demonstrably
  // untouched. Otherwise only a known local predecessor may advance the base.
  return (base.id === null && latest.id !== null && latest.revision === null && latest.value === "") ||
    confirms(base, latest, uncertain);
}

async function saveField(userId: string, field: MemoField, base: MemoVersion, attempt: UncertainWrite,
  uncertain: UncertainWrite | undefined, signal: AbortSignal): Promise<SaveResult> {
  for (let index = 0; index < 2; index += 1) {
    await verifySession(userId, signal);
    let written: MemoVersion | null;
    try {
      written = await writeMemoField(userId, field, attempt.value, base, attempt.mutation, signal);
    } catch (error) {
      // A lost response may conceal a committed write. Confirm its UUID, never
      // resend just because the transport failed.
      signal.throwIfAborted();
      await verifySession(userId, signal);
      const latest = fieldVersion(await getMemoRow(userId, signal), field);
      signal.throwIfAborted();
      if (confirms(base, latest, attempt)) return { kind: "saved", version: latest };
      if (!sameVersion(base, latest) && !canFollow(base, latest, uncertain)) return { kind: "conflict", version: latest };
      throw error;
    }
    signal.throwIfAborted();
    if (written) return { kind: "saved", version: written };
    await verifySession(userId, signal);
    const latest = fieldVersion(await getMemoRow(userId, signal), field);
    signal.throwIfAborted();
    if (confirms(base, latest, attempt)) return { kind: "saved", version: latest };
    if (index === 0 && canFollow(base, latest, uncertain)) {
      base = latest;
      continue;
    }
    return { kind: "conflict", version: latest };
  }
  throw new Error("Memo conflict retry exhausted");
}

// Each field has one active request and one replaceable debounced draft. A
// retained store can refresh other fields without awaiting any active write.
class MemoAutosave {
  ready: Promise<void> = Promise.resolve();
  private snapshot = EMPTY_MEMOS;
  private readonly slots: Record<MemoField, Slot> = {
    work_memo: { generation: 0 }, meeting_memo: { generation: 0 }, personal_memo: { generation: 0 },
  };
  private readonly listeners = new Set<(snapshot: MemoSnapshot) => void>();
  private refreshController?: AbortController;
  private unsubscribeAuth = () => {};
  private disposed = false;

  constructor(private readonly userId: string) {
    stores.set(userId, this);
    const { data: { subscription } } = createClient().auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || (session && session.user.id !== userId)) this.dispose();
      // A failed INITIAL_SESSION/refresh can report null without a logout.
      // Keep the draft and bound actual auth checks when a write is requested.
      else if (session?.user.id === userId && this.listeners.size && event !== "INITIAL_SESSION") {
        // Supabase auth callbacks must not await/reenter auth inside its lock.
        queueMicrotask(() => { if (!this.disposed && this.listeners.size) void this.refresh(); });
      }
    });
    this.unsubscribeAuth = () => subscription.unsubscribe();
    if (this.disposed) this.unsubscribeAuth();
  }

  getSnapshot() { return this.snapshot; }

  subscribe(listener: (snapshot: MemoSnapshot) => void) {
    const first = this.listeners.size === 0;
    this.listeners.add(listener);
    listener(this.snapshot);
    if (first) void this.refresh();
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        // A new subscriber may start a fresh read; the abandoned read cannot
        // keep a chain of component hydration continuations.
        this.refreshController?.abort();
        this.refreshController = undefined;
      }
      this.releaseIfIdle();
    };
  }

  refresh() {
    if (this.disposed || this.refreshController) return this.ready;
    const controller = new AbortController();
    this.refreshController = controller;
    const generation = MEMO_FIELDS.map(field => this.slots[field].generation);
    const userId = this.userId;
    this.ready = bounded(controller, async signal => {
      await verifySession(userId, signal);
      return getMemoRow(userId, signal);
    }).then(row => {
      if (this.disposed || this.refreshController !== controller) return;
      MEMO_FIELDS.forEach((field, index) => {
        const slot = this.slots[field];
        if (slot.active || slot.generation !== generation[index]) return;
        const latest = fieldVersion(row, field);
        const state = this.snapshot[field];
        if (slot.base && (slot.pending || state.status === "failed" || state.status === "conflict")) {
          if (confirms(slot.base, latest, slot.uncertain)) {
            slot.base = latest;
            slot.uncertain = undefined;
            if (!slot.pending && state.value === latest.value) this.markSaved(field, latest);
          } else if (!sameVersion(slot.base, latest)) {
            const value = slot.pending?.restore ?? state.value;
            this.markConflict(field, latest, value);
          } else if (slot.conflict) {
            this.markConflict(field, latest, state.value);
          }
          return;
        }
        if (slot.base && sameVersion(slot.base, latest) && state.loaded) return;
        slot.base = latest;
        this.setField(field, { value: latest.value, loaded: true, status: "idle" });
      });
    }).catch(error => {
      if (this.disposed || this.refreshController !== controller) return;
      if (error instanceof AccountChanged) { this.dispose(); return; }
      for (const field of MEMO_FIELDS) {
        if (!this.slots[field].base) this.setField(field, { value: "", loaded: false, status: "failed" });
      }
    }).finally(() => {
      if (this.refreshController === controller) this.refreshController = undefined;
      this.releaseIfIdle();
    });
    return this.ready;
  }

  edit(field: MemoField, value: string, onFailure: () => void) {
    const slot = this.slots[field];
    if (this.disposed || !slot.base) return;
    if (slot.conflict) {
      this.setField(field, { ...this.snapshot[field], value });
      return;
    }
    this.schedule(field, value, onFailure, 500);
  }

  clear(field: MemoField, onFailure: () => void) {
    const slot = this.slots[field];
    if (this.disposed || !slot.base || slot.conflict || (slot.pending ?? slot.active?.attempt)?.restore !== undefined) return;
    this.schedule(field, "", onFailure, 0, this.snapshot[field].value);
  }

  retry(field: MemoField, onFailure: () => void) {
    if (!this.slots[field].base) { void this.refresh(); return; }
    this.edit(field, this.snapshot[field].value, onFailure);
  }

  reapply(field: MemoField, onFailure: () => void) {
    const slot = this.slots[field];
    if (this.disposed || !slot.conflict) return;
    slot.base = slot.conflict;
    slot.conflict = undefined;
    slot.uncertain = undefined;
    this.schedule(field, this.snapshot[field].value, onFailure, 0);
  }

  useServer(field: MemoField) {
    const slot = this.slots[field];
    if (this.disposed || !slot.conflict) return;
    slot.generation += 1;
    slot.base = slot.conflict;
    slot.conflict = undefined;
    slot.uncertain = undefined;
    this.setField(field, { value: slot.base.value, loaded: true, status: "idle" });
    void this.refresh();
  }

  private schedule(field: MemoField, value: string, onFailure: () => void, delay: number, restore?: string) {
    const slot = this.slots[field];
    slot.generation += 1;
    this.cancelPending(slot);
    clearTimeout(slot.savedTimer);
    const attempt: Attempt = { value, restore, mutation: crypto.randomUUID(), onFailure };
    slot.pending = attempt;
    this.setField(field, { value, status: "saving", loaded: true });
    if (delay) attempt.timer = setTimeout(() => { attempt.timer = undefined; this.pump(field); }, delay);
    else this.pump(field);
  }

  private cancelPending(slot: Slot) {
    clearTimeout(slot.pending?.timer);
    slot.pending = undefined;
  }

  private pump(field: MemoField) {
    const slot = this.slots[field];
    if (this.disposed || slot.active || !slot.base || !slot.pending || slot.pending.timer !== undefined) return;
    const attempt = slot.pending;
    slot.pending = undefined;
    slot.generation += 1;
    const controller = new AbortController();
    slot.active = { attempt, controller };
    const { userId } = this;
    const { base, uncertain } = slot;
    // The bounded operation captures only immutable request data.
    const mutation = { value: attempt.value, mutation: attempt.mutation };
    void bounded(controller, signal => saveField(userId, field, base, mutation, uncertain, signal)).then(result => {
      if (this.disposed) return;
      if (result.kind === "conflict") {
        const value = slot.pending?.restore ?? slot.pending?.value ?? attempt.restore ?? attempt.value;
        this.markConflict(field, result.version, value);
      } else {
        slot.base = result.version;
        slot.uncertain = undefined;
        if (!slot.pending) this.markSaved(field, result.version);
      }
    }).catch(error => {
      if (this.disposed) return;
      if (error instanceof AccountChanged) { this.dispose(); return; }
      // Aborting a client request does not roll back a server write. Remember
      // its UUID so a subsequent conditional attempt can recognize it.
      slot.uncertain = mutation;
      if (!slot.pending) {
        this.setField(field, { value: attempt.restore ?? attempt.value, loaded: true, status: "failed" });
        attempt.onFailure();
      }
    }).finally(() => {
      slot.active = undefined;
      slot.generation += 1;
      this.pump(field);
      this.releaseIfIdle();
    });
  }

  private markConflict(field: MemoField, latest: MemoVersion, value: string) {
    const slot = this.slots[field];
    this.cancelPending(slot);
    clearTimeout(slot.savedTimer);
    slot.conflict = latest;
    this.setField(field, { value, loaded: true, status: "conflict", serverValue: latest.value });
  }

  private markSaved(field: MemoField, version: MemoVersion) {
    const slot = this.slots[field];
    slot.conflict = undefined;
    clearTimeout(slot.savedTimer);
    this.setField(field, { value: version.value, loaded: true, status: "saved" });
    slot.savedTimer = setTimeout(() => {
      this.setField(field, { ...this.snapshot[field], status: "idle" });
    }, 2000);
  }

  private publish() { for (const listener of this.listeners) listener(this.snapshot); }

  private setField(field: MemoField, state: MemoState) {
    this.snapshot = { ...this.snapshot, [field]: state };
    this.publish();
  }

  private releaseIfIdle() {
    if (this.listeners.size) return;
    const retained = MEMO_FIELDS.some(field => {
      const slot = this.slots[field];
      return slot.pending || slot.active || (slot.base && ["failed", "conflict"].includes(this.snapshot[field].status));
    });
    if (!retained) this.dispose();
  }

  private dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.refreshController?.abort();
    this.refreshController = undefined;
    for (const slot of Object.values(this.slots)) {
      this.cancelPending(slot);
      slot.active?.controller.abort();
      clearTimeout(slot.savedTimer);
      slot.base = undefined;
      slot.uncertain = undefined;
      slot.conflict = undefined;
    }
    this.unsubscribeAuth();
    if (stores.get(this.userId) === this) stores.delete(this.userId);
    this.snapshot = EMPTY_MEMOS;
    this.publish();
    this.listeners.clear();
  }
}
