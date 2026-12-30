import { createClient } from "@/lib/supabase/client";
import { getClients } from "./clients";
import { toLocalDateKey } from "../dateKey";
import { getPastEvents, getUpcomingEvents } from "./calendar";
import { getMemos } from "./memos";
import { getGlossary } from "./glossary";

export async function fetchWorkData(userId: string, tables: string[]): Promise<string> {
  const result: Record<string, unknown> = {};

  if (tables.includes("clients")) {
    result.clients = await getClients(userId);
  }

  if (tables.includes("calendar_events")) {
    const today = toLocalDateKey();
    const [upcoming, past] = await Promise.all([
      getUpcomingEvents(userId, today, 500),
      getPastEvents(userId, today, 500),
    ]);
    // 합쳐서 최대 500건. 과거는 최소 100건을 확보하고, 예정이 적으면 남는 몫을 더 쓴다.
    const pastCount = Math.min(past.length, Math.max(100, 500 - upcoming.length));
    result.calendar_events = [
      ...past.slice(0, pastCount).reverse(),
      ...upcoming.slice(0, 500 - pastCount),
    ];
  }

  if (tables.includes("todos")) {
    const supabase = createClient();
    const { data } = await supabase
      .from("todos")
      .select("date, todos")
      .eq("user_id", userId)
      .order("date");
    result.todos = data ?? [];
  }

  if (tables.includes("memos")) {
    result.memos = await getMemos(userId);
  }

  if (tables.includes("glossary")) {
    result.glossary = await getGlossary(userId);
  }

  return JSON.stringify(result);
}
