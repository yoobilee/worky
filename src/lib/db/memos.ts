import { createClient } from "@/lib/supabase/client";
import type { Session } from "@supabase/supabase-js";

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

export type MemoWriteResult = { status: "conflict" } | { status: "saved" | "duplicate"; version: MemoVersion };

export class MemoWriteError extends Error {
  constructor(readonly reason: "auth" | "unavailable" | "invalid") {
    super(`Memo RPC ${reason}`);
  }
}

// The RPC derives the owner from the JWT. Pin the verified session to this
// request so an account switch cannot redirect a first insert to a new user.
export async function writeMemoField(
  userId: string, field: MemoField, value: string, base: MemoVersion, mutation: string, signal: AbortSignal,
  session: Pick<Session, "user" | "access_token">,
): Promise<MemoWriteResult> {
  if (session.user.id !== userId || !session.access_token) throw new MemoWriteError("auth");
  const { data, error, status } = await createClient().rpc("save_memo_field", {
    p_field: field, p_value: value, p_id: base.id, p_version: base.revision, p_mutation: mutation,
  }).setHeader("Authorization", `Bearer ${session.access_token}`).abortSignal(signal);
  if (error) {
    if (status === 401 || error.code === "28000") throw new MemoWriteError("auth");
    if (status === 403 || status === 404 || error.code === "PGRST202" || error.code === "42501") {
      throw new MemoWriteError("unavailable");
    }
    if (error.code === "22023") throw new MemoWriteError("invalid");
    throw new Error("Memo request failed");
  }
  const result = Array.isArray(data) && data.length === 1 ? data[0] : null;
  if (result?.status === "conflict" && result.id === null && result.revision === null &&
      result.mutation === null && result.value === null) return { status: "conflict" };
  if ((result?.status !== "saved" && result?.status !== "duplicate") ||
      typeof result.id !== "string" || !result.id || (base.id !== null && result.id !== base.id) ||
      typeof result.revision !== "string" || !result.revision || result.revision === base.revision ||
      result.mutation !== mutation || result.value !== value) throw new MemoWriteError("invalid");
  return { status: result.status, version: { id: result.id, revision: result.revision, mutation, value } };
}
