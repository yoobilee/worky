import { createClient } from "@/lib/supabase/client";
import type { Database } from "@/types/supabase";

type CalendarRow = Database["public"]["Tables"]["calendar_events"]["Row"];
export type ScheduleAttempt = Readonly<Pick<CalendarRow,
  "id" | "user_id" | "title" | "date" | "time" | "location"
>>;
type Outcome = "saved" | "failed" | "unconfirmed";
const columns = "id, user_id, title, date, time, location";

function matches(row: ScheduleAttempt | null, attempt: ScheduleAttempt) {
  return row?.id === attempt.id && row.user_id === attempt.user_id &&
    row.title === attempt.title && row.date === attempt.date &&
    row.time === attempt.time && row.location === attempt.location;
}

// Never update an existing event, including one edited elsewhere after a lost response.
export async function saveSchedule(attempt: ScheduleAttempt, recheck: boolean): Promise<Outcome> {
  const db = createClient();
  async function lookup() {
    const { data, error } = await db.from("calendar_events").select(columns)
      .eq("user_id", attempt.user_id).eq("id", attempt.id).maybeSingle();
    if (error) return "unconfirmed";
    if (!data) return "absent";
    return matches(data, attempt) ? "saved" : "unconfirmed";
  }

  let freshForeignKeyRejection = false;
  try {
    if (recheck) {
      const existing = await lookup();
      if (existing !== "absent") return existing;
    }
    const { data, error, status } = await db.from("calendar_events")
      .insert(attempt).select(columns).single();
    if (!error && matches(data, attempt)) return "saved";
    // Only allow edits after a definite rejection of a fresh request.
    if (!recheck && error && error.code !== "23505" && [400, 401, 403, 422].includes(status)) {
      return "failed";
    }
    // A rejected retry says nothing about a prior INSERT whose response was lost.
    freshForeignKeyRejection = !recheck && status === 409 && error?.code === "23503";
  } catch {
    // A transport error can happen after the transaction committed.
  }
  const result = await lookup().catch(() => "unconfirmed" as const);
  if (freshForeignKeyRejection && result === "absent") return "failed";
  return result === "saved" ? "saved" : "unconfirmed";
}
