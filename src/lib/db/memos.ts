import { createClient } from "@/lib/supabase/client";

export interface MemoData {
  work_memo?: string;
  meeting_memo?: string;
  personal_memo?: string;
}

export type MemoField = keyof MemoData;
export const MEMO_FIELDS = ["work_memo", "meeting_memo", "personal_memo"] as const;
export type MemoVersionColumn = `${MemoField}_version`;
export type MemoMutationColumn = `${MemoField}_mutation`;
export type MemoRow = { id: string } & Record<MemoField | MemoVersionColumn | MemoMutationColumn, string | null>;
export type MemoVersion = { id: string | null; revision: string | null; mutation: string | null; value: string };
const columns = "id, work_memo, meeting_memo, personal_memo, work_memo_version, meeting_memo_version, personal_memo_version, work_memo_mutation, meeting_memo_mutation, personal_memo_mutation";

function checkedRow(data: unknown): MemoRow {
  if (!data || typeof data !== "object" || !("id" in data) || typeof data.id !== "string") {
    throw new Error("Invalid memo row");
  }
  const row = data as MemoRow;
  for (const field of MEMO_FIELDS) {
    if ((row[field] !== null && typeof row[field] !== "string") ||
        (row[`${field}_version`] !== null && typeof row[`${field}_version`] !== "string") ||
        (row[`${field}_mutation`] !== null && typeof row[`${field}_mutation`] !== "string")) {
      throw new Error("Invalid memo field revision");
    }
  }
  return row;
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

export function fieldVersion(row: MemoRow | null, field: MemoField): MemoVersion {
  return { id: row?.id ?? null, revision: row?.[`${field}_version`] ?? null,
    mutation: row?.[`${field}_mutation`] ?? null, value: row?.[field] ?? "" };
}

export async function getMemoRow(userId: string, signal: AbortSignal): Promise<MemoRow | null> {
  const { data, error } = await createClient().from("memos").select(columns)
    .eq("user_id", userId).abortSignal(signal).maybeSingle();
  if (error) throw error;
  return data === null ? null : checkedRow(data);
}

// Compare against the revision observed when the draft was started. The
// mutation UUID is written atomically with the text and identifies this write.
export async function writeMemoField(
  userId: string, field: MemoField, value: string, base: MemoVersion, mutation: string, signal: AbortSignal,
): Promise<MemoVersion | null> {
  const table = createClient().from("memos");
  const revision = `${field}_version` as const;
  const patch = { [field]: value, [`${field}_mutation`]: mutation };
  const query = base.id === null
    ? table.upsert({ user_id: userId, ...patch }, { onConflict: "user_id", ignoreDuplicates: true })
    : base.revision === null
      ? table.update(patch).eq("user_id", userId).eq("id", base.id).is(revision, null)
      : table.update(patch).eq("user_id", userId).eq("id", base.id).eq(revision, base.revision);
  const { data, error } = await query.select(columns).abortSignal(signal);
  if (error) throw error;
  if (!data?.length) return null;
  if (data.length !== 1) throw new Error("Unexpected memo write row count");
  const result = fieldVersion(checkedRow(data[0]), field);
  if (!result.revision || result.mutation !== mutation || result.value !== value) throw new Error("Memo write not confirmed");
  return result;
}
