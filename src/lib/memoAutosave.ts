import { getMemos, getMemoVersion, upsertMemos, type MemoData } from "./db/memos";
import { createClient } from "@/lib/supabase/client";

export type MemoField = keyof MemoData;
type SaveStatus = "idle" | "saving" | "saved" | "failed";
type MemoState = { value: string; status: SaveStatus };
export type MemoSnapshot = Record<MemoField, MemoState>;

export const EMPTY_MEMOS: MemoSnapshot = {
  work_memo: { value: "", status: "idle" },
  meeting_memo: { value: "", status: "idle" },
  personal_memo: { value: "", status: "idle" },
};

type Timer = ReturnType<typeof setTimeout>;
type Attempt = { value: string; restore?: string; onFailure: () => void; timer?: Timer };

// Keep one active write per user, including an already-sent request that
// finishes after sign-out. New documents additionally use database versions.
const activeWrites = new Map<string, Promise<void>>();
const stores = new Map<string, MemoAutosave>();

export function getMemoAutosave(userId: string): MemoAutosave {
  return stores.get(userId) ?? new MemoAutosave(userId);
}

// A store survives a page transition while a subscriber, pending edit or
// failed draft needs it. Authentication changes discard account-specific data.
class MemoAutosave {
  readonly ready: Promise<void>;
  private snapshot = EMPTY_MEMOS;
  private readonly listeners = new Set<(snapshot: MemoSnapshot) => void>();
  private readonly attempts: Partial<Record<MemoField, Attempt>> = {};
  private readonly readyWrites = new Map<MemoField, Attempt>();
  private readonly savedTimers: Partial<Record<MemoField, Timer>> = {};
  private readonly client = createClient();
  private unsubscribeAuth = () => {};
  private disposed = false;

  constructor(private readonly userId: string) {
    stores.set(userId, this);
    const { data: { subscription } } = this.client.auth.onAuthStateChange((_event, session) => {
      if (session?.user.id !== userId) this.dispose();
    });
    this.unsubscribeAuth = () => subscription.unsubscribe();
    if (this.disposed) this.unsubscribeAuth();

    this.ready = this.load();
  }

  private async load() {
    await activeWrites.get(this.userId)?.catch(() => {});
    if (this.disposed) return;
    const data = await getMemos(this.userId);
    if (this.disposed) return;
    this.snapshot = {
      work_memo: { value: data.work_memo ?? "", status: "idle" },
      meeting_memo: { value: data.meeting_memo ?? "", status: "idle" },
      personal_memo: { value: data.personal_memo ?? "", status: "idle" },
    };
    this.publish();
  }

  getSnapshot() {
    return this.snapshot;
  }

  subscribe(listener: (snapshot: MemoSnapshot) => void) {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
      this.releaseIfIdle();
    };
  }

  edit(field: MemoField, value: string, onFailure: () => void) {
    this.schedule(field, { value, onFailure }, 500);
  }

  clear(field: MemoField, onFailure: () => void) {
    // Repeated confirmation of a pending clear must keep its original restore value.
    if (this.attempts[field]?.restore !== undefined) return;
    this.schedule(field, { value: "", restore: this.snapshot[field].value, onFailure }, 0);
  }

  private schedule(field: MemoField, attempt: Attempt, delay: number) {
    if (this.disposed) return;
    clearTimeout(this.attempts[field]?.timer);
    this.readyWrites.delete(field);
    clearTimeout(this.savedTimers[field]);
    delete this.savedTimers[field];
    this.attempts[field] = attempt;
    this.setField(field, { value: attempt.value, status: "saving" });
    if (delay) {
      attempt.timer = setTimeout(() => this.markReady(field, attempt), delay);
    } else {
      this.markReady(field, attempt);
    }
  }

  private isCurrent(field: MemoField, attempt: Attempt) {
    return !this.disposed && this.attempts[field] === attempt;
  }

  private markReady(field: MemoField, attempt: Attempt) {
    if (!this.isCurrent(field, attempt)) return;
    this.readyWrites.set(field, attempt);
    this.pump();
  }

  // Ready fields are ordered by debounce completion. Replacing a pending field
  // removes it immediately; no Promise or callback is chained for obsolete work.
  private pump() {
    if (this.disposed || activeWrites.has(this.userId)) return;
    const next = this.readyWrites.entries().next();
    if (next.done) return;
    const [field, attempt] = next.value;
    this.readyWrites.delete(field);
    const request = this.persist(field, attempt);
    activeWrites.set(this.userId, request);
    const finish = () => {
      if (activeWrites.get(this.userId) === request) activeWrites.delete(this.userId);
      stores.get(this.userId)?.pump();
    };
    void request.then(finish, finish);
  }

  private async hasCurrentSession(field: MemoField, attempt: Attempt) {
    if (!this.isCurrent(field, attempt)) return false;
    const { data, error } = await this.client.auth.getSession();
    if (!this.isCurrent(field, attempt)) return false;
    if (error) throw error;
    if (data.session?.user.id !== this.userId) {
      this.dispose();
      return false;
    }
    return true;
  }

  private async persist(field: MemoField, attempt: Attempt) {
    try {
      let written = false;
      // A conflict can mean a previously dispatched request committed since our
      // read. Only the current authenticated attempt may read and retry it.
      for (let retry = 0; retry < 3; retry += 1) {
        if (!await this.hasCurrentSession(field, attempt)) return;
        const version = await getMemoVersion(this.userId);
        if (!await this.hasCurrentSession(field, attempt)) return;
        written = await upsertMemos(this.userId, { [field]: attempt.value }, version);
        if (written) break;
      }
      if (!this.isCurrent(field, attempt)) return;
      if (!written) throw new Error("Memo version changed repeatedly");
      this.setField(field, { value: attempt.value, status: "saved" });
      this.savedTimers[field] = setTimeout(() => {
        delete this.savedTimers[field];
        this.setField(field, { ...this.snapshot[field], status: "idle" });
      }, 2000);
    } catch {
      if (!this.isCurrent(field, attempt)) return;
      this.setField(field, { value: attempt.restore ?? attempt.value, status: "failed" });
      attempt.onFailure();
    } finally {
      if (this.isCurrent(field, attempt)) {
        delete this.attempts[field];
        this.releaseIfIdle();
      }
    }
  }

  private publish() {
    for (const listener of this.listeners) listener(this.snapshot);
  }

  private setField(field: MemoField, state: MemoState) {
    this.snapshot = { ...this.snapshot, [field]: state };
    this.publish();
  }

  private releaseIfIdle() {
    const hasFailedDraft = Object.values(this.snapshot).some(state => state.status === "failed");
    if (!this.listeners.size && !Object.keys(this.attempts).length && !hasFailedDraft) this.dispose();
  }

  private dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.readyWrites.clear();
    for (const field of Object.keys(EMPTY_MEMOS) as MemoField[]) {
      clearTimeout(this.attempts[field]?.timer);
      clearTimeout(this.savedTimers[field]);
      delete this.attempts[field];
      delete this.savedTimers[field];
    }
    this.unsubscribeAuth();
    if (stores.get(this.userId) === this) stores.delete(this.userId);
    this.snapshot = EMPTY_MEMOS;
    this.publish();
    this.listeners.clear();
  }
}
