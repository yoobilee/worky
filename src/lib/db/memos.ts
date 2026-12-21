import { createClient } from "@/lib/supabase/client";

export interface MemoData {
  work_memo?:     string;
  meeting_memo?:  string;
  personal_memo?: string;
}

export async function getMemos(userId: string): Promise<MemoData> {
  const supabase = createClient();
  const { data } = await supabase
    .from("memos")
    .select("work_memo, meeting_memo, personal_memo")
    .eq("user_id", userId)
    .maybeSingle();
  return (data as MemoData) ?? {};
}

export type MemoVersion = { id: string; updated_at: string | null };

export async function getMemoVersion(userId: string): Promise<MemoVersion | null> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("memos")
    .select("id, updated_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (data && (typeof data.id !== "string" || (data.updated_at !== null && typeof data.updated_at !== "string"))) {
    throw new Error("Invalid memo version");
  }
  return data ?? null;
}

// The database checks the version at write time, including after document
// replacement. A missing row may be inserted, never unconditionally replaced.
export async function upsertMemos(userId: string, patch: MemoData, version: MemoVersion | null): Promise<boolean> {
  const supabase = createClient();
  const table = supabase.from("memos");
  if (!version) {
    const { data, error } = await table
      .upsert({ user_id: userId, ...patch }, { onConflict: "user_id", ignoreDuplicates: true })
      .select("id");
    if (error) throw error;
    return data?.length === 1;
  }

  const update = table.update(patch).eq("user_id", userId).eq("id", version.id);
  const { data, error } = await (version.updated_at === null
    ? update.is("updated_at", null)
    : update.eq("updated_at", version.updated_at)).select("id");
  if (error) throw error;
  return data?.length === 1;
}
