import { fieldVersion, getMemoRow, MEMO_FIELDS, MemoWriteError, writeMemoField, type MemoField, type MemoVersion, type MemoWriteResult } from "./db/memos";
import { createClient } from "@/lib/supabase/client";

export type { MemoField } from "./db/memos";
type SaveStatus = "idle" | "saving" | "saved" | "failed" | "conflict";
export type MemoConflict = Readonly<MemoVersion>;
export type MemoState = Readonly<{
  value: string; status: SaveStatus; loaded: boolean; conflict?: MemoConflict;
  base?: Readonly<MemoVersion>; lineage?: symbol;
}>;
export type MemoSnapshot = Readonly<Record<MemoField, MemoState>>;

const EMPTY_MEMO: MemoState = Object.freeze({ value: "", status: "idle", loaded: false });
export const EMPTY_MEMOS: MemoSnapshot = Object.freeze({
  work_memo: EMPTY_MEMO, meeting_memo: EMPTY_MEMO, personal_memo: EMPTY_MEMO,
});

export const MEMO_REQUEST_TIMEOUT = 10_000;
type Timer = ReturnType<typeof setTimeout>;
type Attempt = { value: string; mutation: string; restore?: string; onFailure: () => void; timer?: Timer };
type UncertainWrite = Pick<Attempt, "value" | "mutation">;
type Slot = {
  base?: MemoVersion;
  lineage?: symbol;
  pending?: Attempt;
  active?: { attempt: Attempt; controller: AbortController };
  uncertain?: UncertainWrite;
  conflict?: MemoConflict;
  strictBase?: boolean;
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
  return data.session;
}

function sameVersion(a: MemoVersion, b: MemoVersion) {
  return a.id === b.id && a.revision === b.revision;
}

function confirms(base: MemoVersion, version: MemoVersion, attempt: UncertainWrite | undefined) {
  return (base.id === null || base.id === version.id) && !!attempt &&
    version.mutation === attempt.mutation && version.value === attempt.value;
}

function untouchedNewRow(base: MemoVersion, latest: MemoVersion) {
  return base.id === null && latest.id !== null && latest.revision === null && latest.value === "";
}

function sameConflict(a: MemoConflict, b: MemoConflict) {
  return sameVersion(a, b) && a.value === b.value && a.mutation === b.mutation;
}

function canFollow(base: MemoVersion, latest: MemoVersion, uncertain?: UncertainWrite) {
  // A competing first insert is safe only if this field is demonstrably
  // untouched. Otherwise only a known local predecessor may advance the base.
  return untouchedNewRow(base, latest) || confirms(base, latest, uncertain);
}

async function saveField(userId: string, field: MemoField, base: MemoVersion, attempt: UncertainWrite,
  uncertain: UncertainWrite | undefined, strictBase: boolean, signal: AbortSignal): Promise<SaveResult> {
  for (let index = 0; index < 2; index += 1) {
    const session = await verifySession(userId, signal);
    let written: MemoWriteResult;
    try {
      written = await writeMemoField(userId, field, attempt.value, base, attempt.mutation, signal, session);
    } catch (error) {
      if (error instanceof MemoWriteError) throw error;
      // A lost response may conceal a committed write. Confirm its UUID, never
      // resend just because the transport failed.
      signal.throwIfAborted();
      await verifySession(userId, signal);
      const latest = fieldVersion(await getMemoRow(userId, signal), field);
      signal.throwIfAborted();
      if (confirms(base, latest, attempt)) return { kind: "saved", version: latest };
      if (!sameVersion(base, latest) && (strictBase || !canFollow(base, latest, uncertain))) return { kind: "conflict", version: latest };
      throw error;
    }
    signal.throwIfAborted();
    if (written.status !== "conflict") return { kind: "saved", version: written.version };
    await verifySession(userId, signal);
    const latest = fieldVersion(await getMemoRow(userId, signal), field);
    signal.throwIfAborted();
    if (confirms(base, latest, attempt)) return { kind: "saved", version: latest };
    if (index === 0 && !strictBase && canFollow(base, latest, uncertain)) {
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
  ready: Promise<boolean> = Promise.resolve(false);
  private snapshot = EMPTY_MEMOS;
  private readonly slots: Record<MemoField, Slot> = {
    work_memo: { generation: 0 }, meeting_memo: { generation: 0 }, personal_memo: { generation: 0 },
  };
  private readonly listeners = new Set<(snapshot: MemoSnapshot, disposed: boolean) => void>();
  private refreshController?: AbortController;
  private refreshRequested = false;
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
        queueMicrotask(() => {
          if (this.disposed || !this.listeners.size) return;
          if (this.refreshController) this.refreshRequested = true;
          else void this.refresh();
        });
      }
    });
    this.unsubscribeAuth = () => subscription.unsubscribe();
    if (this.disposed) this.unsubscribeAuth();
  }

  getSnapshot() { return this.snapshot; }

  subscribe(listener: (snapshot: MemoSnapshot, disposed: boolean) => void) {
    if (this.disposed) {
      listener(this.snapshot, true);
      return () => {};
    }
    const first = this.listeners.size === 0;
    this.listeners.add(listener);
    listener(this.snapshot, this.disposed);
    if (first) void this.refresh();
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        // A new subscriber may start a fresh read; the abandoned read cannot
        // keep a chain of component hydration continuations.
        this.refreshController?.abort();
        this.refreshController = undefined;
        this.refreshRequested = false;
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
      if (this.disposed || this.refreshController !== controller) return false;
      MEMO_FIELDS.forEach((field, index) => {
        const slot = this.slots[field];
        if (slot.active || slot.generation !== generation[index]) return;
        const latest = fieldVersion(row, field);
        const state = this.snapshot[field];
        if (slot.base && (slot.pending || state.status === "failed" || state.status === "conflict")) {
          if (slot.conflict) {
            if (!sameConflict(slot.conflict, latest)) this.markConflict(field, latest, state.value);
          } else if (confirms(slot.base, latest, slot.uncertain)) {
            slot.base = latest;
            slot.uncertain = undefined;
            slot.strictBase = false;
            // The failed clear may temporarily display its restored text. A
            // confirmed mutation still represents the latest attempt when
            // there is no newer pending or active operation.
            if (!slot.pending) this.markSaved(field, latest);
          } else if (!slot.strictBase && untouchedNewRow(slot.base, latest)) {
            // Another field created the row. Keep this field's draft and timer.
            slot.base = latest;
          } else if (!sameVersion(slot.base, latest)) {
            const value = slot.pending?.restore ?? state.value;
            this.markConflict(field, latest, value);
          }
          return;
        }
        if (slot.base && sameVersion(slot.base, latest) && state.loaded) return;
        // Only an untouched field in a newly created row can inherit the
        // previous lineage from a read. All other server changes require a
        // new rendered snapshot before an edit may follow them.
        if (!slot.base || !untouchedNewRow(slot.base, latest)) slot.lineage = Symbol();
        slot.base = latest;
        this.setField(field, { value: latest.value, loaded: true, status: "idle" });
      });
      return true;
    }).catch(error => {
      if (this.disposed || this.refreshController !== controller) return false;
      if (error instanceof AccountChanged) { this.dispose(); return false; }
      for (const field of MEMO_FIELDS) {
        if (!this.slots[field].base) this.setField(field, { value: "", loaded: false, status: "failed" });
      }
      return false;
    }).finally(() => {
      if (this.refreshController === controller) {
        this.refreshController = undefined;
        if (this.refreshRequested) {
          this.refreshRequested = false;
          if (!this.disposed && this.listeners.size) void this.refresh();
        }
      }
      this.releaseIfIdle();
    });
    return this.ready;
  }

  edit(field: MemoField, value: string, onFailure: () => void, displayed: MemoState) {
    const slot = this.slots[field];
    if (this.disposed || !slot.base || !displayed.base) return;
    if (slot.conflict) {
      slot.generation += 1;
      this.setField(field, { ...this.snapshot[field], value });
      return;
    }
    if (!this.acceptDisplayed(field, displayed, value)) return;
    this.schedule(field, value, onFailure, 500);
  }

  clear(field: MemoField, onFailure: () => void, displayed: MemoState) {
    const slot = this.slots[field];
    if (this.disposed || !slot.base || slot.conflict || (slot.pending ?? slot.active?.attempt)?.restore !== undefined) return;
    if (!this.acceptDisplayed(field, displayed, displayed.value)) return;
    this.schedule(field, "", onFailure, 0, displayed.value);
  }

  retry(field: MemoField, onFailure: () => void, displayed: MemoState) {
    if (!this.slots[field].base) { void this.refresh(); return; }
    // A retry may be overtaken by a newer draft, conflict or confirmation.
    if (displayed.status !== "failed" || this.snapshot[field] !== displayed) return;
    this.edit(field, displayed.value, onFailure, displayed);
  }

  private acceptDisplayed(field: MemoField, displayed: MemoState, value: string) {
    const slot = this.slots[field];
    if (!displayed.base || !slot.base) return false;
    // A lineage advances only through this coordinator's confirmed writes
    // and through first inserts which demonstrably left this field untouched.
    // A server refresh may publish before React commits its next render.
    if (displayed.lineage === slot.lineage) return true;
    this.markConflict(field, slot.base, value);
    return false;
  }

  reapply(field: MemoField, onFailure: () => void, displayed: MemoState) {
    const slot = this.slots[field];
    if (this.disposed || slot.active || !displayed.conflict || this.snapshot[field] !== displayed) return false;
    slot.base = displayed.conflict;
    slot.lineage = Symbol();
    slot.conflict = undefined;
    slot.uncertain = undefined;
    slot.strictBase = true;
    this.schedule(field, displayed.value, onFailure, 0);
    return true;
  }

  async useServer(field: MemoField, displayed: MemoState) {
    const slot = this.slots[field];
    const choice = displayed.conflict;
    if (this.disposed || slot.active || !choice || this.snapshot[field] !== displayed) return;
    const draft = displayed.value;
    const generation = slot.generation;
    // Discard the draft only after confirming the server choice still refers
    // to the displayed version; a failed read or new conflict keeps it intact.
    if (this.refreshController) await this.ready;
    if (this.disposed || !slot.conflict || !sameConflict(slot.conflict, choice)) return;
    if (!await this.refresh() || this.disposed || !slot.conflict ||
      !sameConflict(slot.conflict, choice) || slot.generation !== generation || this.snapshot[field].value !== draft) return;
    slot.generation += 1;
    slot.base = choice;
    slot.lineage = Symbol();
    slot.conflict = undefined;
    slot.uncertain = undefined;
    slot.strictBase = false;
    this.setField(field, { value: slot.base.value, loaded: true, status: "idle" });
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
    const strictBase = slot.strictBase === true;
    void bounded(controller, signal => saveField(userId, field, base, mutation, uncertain, strictBase, signal)).then(result => {
      if (this.disposed) return;
      if (result.kind === "conflict") {
        const value = slot.conflict ? this.snapshot[field].value : slot.pending?.restore ?? slot.pending?.value ?? attempt.restore ?? attempt.value;
        this.markConflict(field, result.version, value);
      } else {
        slot.base = result.version;
        slot.uncertain = undefined;
        slot.strictBase = false;
        if (slot.conflict) this.markConflict(field, result.version, this.snapshot[field].value);
        else if (!slot.pending) this.markSaved(field, result.version);
      }
    }).catch(error => {
      if (this.disposed) return;
      if (error instanceof AccountChanged) { this.dispose(); return; }
      // Aborting a client request does not roll back a server write. Remember
      // its UUID so a subsequent conditional attempt can recognize it.
      slot.uncertain = mutation;
      if (!slot.pending && !slot.conflict) {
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
    slot.generation += 1;
    this.cancelPending(slot);
    clearTimeout(slot.savedTimer);
    slot.strictBase = false;
    slot.conflict = Object.freeze({ ...latest });
    this.setField(field, { value, loaded: true, status: "conflict", conflict: slot.conflict });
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

  private publish() { for (const listener of this.listeners) listener(this.snapshot, this.disposed); }

  private setField(field: MemoField, state: MemoState) {
    const { base, lineage } = this.slots[field];
    this.snapshot = Object.freeze({ ...this.snapshot, [field]: Object.freeze({
      ...state, base: base && Object.freeze({ ...base }), lineage,
    }) });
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
