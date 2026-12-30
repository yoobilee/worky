import { createClient } from "@/lib/supabase/client";
import type { Database } from "@/types/supabase";

type DbEventRow = Database["public"]["Tables"]["calendar_events"]["Row"];
type DbEventInsert = Database["public"]["Tables"]["calendar_events"]["Insert"];
type DbEventUpdate = Database["public"]["Tables"]["calendar_events"]["Update"];

export type DbEvent = Pick<DbEventRow,
  "id" | "date" | "title" | "time" | "location" | "location_url" | "description"
> & { recurrence_group_id?: string | null };

type DbMutationEvent = DbEvent & Pick<DbEventRow, "user_id">;

const READ_COLS = "id, date, title, time, location, location_url, description, recurrence_group_id";
const MUTATION_COLS = `${READ_COLS}, user_id`;

function requireMutationRow<T>(
  data: T | null,
  error: { message?: string } | null,
  operation: "create" | "update" | "delete",
): T {
  if (error) throw error;
  if (!data) {
    throw new Error(`Calendar event ${operation} affected no rows.`);
  }
  return data;
}

// 로컬 날짜와 UTC 날짜 중 이른 쪽. 화면과 알림이 서로 다른 기준의 "오늘"을 써도 누락되지 않게 한다.
export function getEventQueryStartDate(now: Date = new Date()): string {
  const local = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const utc = now.toISOString().slice(0, 10);
  return local < utc ? local : utc;
}

// fromDate를 포함해 가까운 순(날짜 오름차순)으로 조회한다.
export async function getUpcomingEvents(userId: string, fromDate: string, limit: number): Promise<DbEvent[]> {
  const supabase = createClient();
  const { data } = await supabase
    .from("calendar_events")
    .select(READ_COLS)
    .eq("user_id", userId)
    .gte("date", fromDate)
    .order("date")
    .limit(limit);
  return (data ?? []) as DbEvent[];
}

// beforeDate 이전 일정을 최근 순(날짜 내림차순)으로 조회한다.
export async function getPastEvents(userId: string, beforeDate: string, limit: number): Promise<DbEvent[]> {
  const supabase = createClient();
  const { data } = await supabase
    .from("calendar_events")
    .select(READ_COLS)
    .eq("user_id", userId)
    .lt("date", beforeDate)
    .order("date", { ascending: false })
    .limit(limit);
  return (data ?? []) as DbEvent[];
}

export async function getEventsInRange(
  userId: string, startDate: string, endDate: string
): Promise<DbEvent[]> {
  const supabase = createClient();
  const { data } = await supabase
    .from("calendar_events")
    .select(READ_COLS)
    .eq("user_id", userId)
    .gte("date", startDate)
    .lte("date", endDate)
    .order("date");
  return (data ?? []) as DbEvent[];
}

export async function addEvent(
  userId: string,
  event: Omit<DbEventInsert, "id" | "created_at" | "updated_at" | "user_id"> & { recurrence_group_id?: string | null }
): Promise<DbEvent> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("calendar_events")
    .insert({ user_id: userId, ...event })
    .select(MUTATION_COLS)
    .single();
  return requireMutationRow(data as DbMutationEvent | null, error, "create");
}

export async function addEvents(
  userId: string,
  events: Array<Omit<DbEventInsert, "id" | "created_at" | "updated_at" | "user_id"> & { recurrence_group_id?: string | null }>
): Promise<DbEvent[]> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("calendar_events")
    .insert(events.map(e => ({ user_id: userId, ...e })))
    .select(MUTATION_COLS);
  if (error) throw error;
  const rows = (data ?? []) as DbMutationEvent[];
  if (events.length > 0 && rows.length !== events.length) {
    throw new Error("Calendar event create affected an unexpected number of rows.");
  }
  return rows;
}

export async function updateEvent(userId: string, id: string, patch: DbEventUpdate): Promise<DbEvent> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("calendar_events")
    .update(patch)
    .eq("id", id)
    .eq("user_id", userId)
    .select(MUTATION_COLS)
    .maybeSingle();
  return requireMutationRow(data as DbMutationEvent | null, error, "update");
}

export async function deleteEvent(userId: string, id: string): Promise<Pick<DbEventRow, "id" | "user_id">> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("calendar_events")
    .delete()
    .eq("id", id)
    .eq("user_id", userId)
    .select("id, user_id")
    .maybeSingle();
  return requireMutationRow(
    data as Pick<DbEventRow, "id" | "user_id"> | null,
    error,
    "delete",
  );
}
