import { createClient } from "@/lib/supabase/client";
import { getClients } from "./clients";
import { getEventQueryStartDate, getPastEvents, getUpcomingEvents } from "./calendar";
import { getMemos } from "./memos";
import { getGlossary } from "./glossary";

export async function fetchWorkData(userId: string, tables: string[]): Promise<string> {
  const result: Record<string, unknown> = {};

  if (tables.includes("clients")) {
    result.clients = await getClients(userId);
  }

  if (tables.includes("calendar_events")) {
    const today = getEventQueryStartDate();
    const [upcoming, past] = await Promise.all([
      getUpcomingEvents(userId, today, 400),
      getPastEvents(userId, today, 100),
    ]);
    result.calendar_events = [...past.reverse(), ...upcoming];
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
