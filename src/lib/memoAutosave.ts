import { getMemos, upsertMemos, type MemoData } from "./db/memos";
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

// Keep only active queues. An already-sent request can finish after sign-out,
// so a new session for the same user must also wait for that request.
const writeQueues = new Map<string, Promise<void>>();
const stores = new Map<string, MemoAutosave>();

function enqueueWrite(userId: string, write: () => Promise<void>) {
  const request = (writeQueues.get(userId) ?? Promise.resolve()).then(write);
  const tail = request.catch(() => {});
  writeQueues.set(userId, tail);
  void tail.then(() => {
    if (writeQueues.get(userId) === tail) writeQueues.delete(userId);
  });
  return request;
}

export function getMemoAutosave(userId: string): MemoAutosave {
  return stores.get(userId) ?? new MemoAutosave(userId);
}

// A store survives a page transition only while a subscriber or pending edit
// needs it. It keeps the pending values visible when /todo is reopened.
class MemoAutosave {
  readonly ready: Promise<void>;
  private snapshot = EMPTY_MEMOS;
  private readonly listeners = new Set<(snapshot: MemoSnapshot) => void>();
  private readonly attempts: Partial<Record<MemoField, Attempt>> = {};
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
    await writeQueues.get(this.userId);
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
    clearTimeout(this.savedTimers[field]);
    delete this.savedTimers[field];
    this.attempts[field] = attempt;
    this.setField(field, { value: attempt.value, status: "saving" });
    if (delay) {
      attempt.timer = setTimeout(() => { void this.persist(field, attempt); }, delay);
    } else {
      void this.persist(field, attempt);
    }
  }

  private isCurrent(field: MemoField, attempt: Attempt) {
    return !this.disposed && this.attempts[field] === attempt;
  }

  private async persist(field: MemoField, attempt: Attempt) {
    try {
      await enqueueWrite(this.userId, async () => {
        if (!this.isCurrent(field, attempt)) return;
        const { data, error } = await this.client.auth.getSession();
        // Authentication or the latest input can change while the queue waits.
        if (!this.isCurrent(field, attempt)) return;
        if (error || data.session?.user.id !== this.userId) throw new Error("Memo user changed");
        await upsertMemos(this.userId, { [field]: attempt.value });
      });
      if (!this.isCurrent(field, attempt)) return;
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
    if (!this.listeners.size && !Object.keys(this.attempts).length) this.dispose();
  }

  private dispose() {
    if (this.disposed) return;
    this.disposed = true;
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
