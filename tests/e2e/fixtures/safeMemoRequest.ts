// Native fetch keeps authenticated headers outside Playwright's API call log.
// Never propagate a transport exception, request, response, or raw error body.
export async function safeMemoRequest(url: string, init: RequestInit, transport: typeof fetch = fetch) {
  try {
    const response = await transport(url, { ...init, signal: AbortSignal.timeout(15_000), redirect: "error" });
    return { status: response.status, body: await response.text(), contentType: response.headers.get("content-type") ?? "application/json" };
  } catch {
    throw new Error("Memo HTTP request failed (network or timeout)");
  }
}

// Report only well-formed error codes and known schema column names. Never
// include arbitrary PostgREST messages, details, hints or response payloads.
export function safeMemoErrorCode(body: unknown): string {
  if (!body || typeof body !== "object" || !("code" in body) || typeof body.code !== "string" ||
    !/^(?:[0-9A-Z]{5}|PGRST\d{3})$/.test(body.code)) return "";
  const column = body.code === "42703" && "message" in body && typeof body.message === "string"
    ? body.message.match(/\b(?:work|meeting|personal)_memo_(?:version|mutation)\b/)?.[0] : undefined;
  return ` (${body.code}${column ? `, missing column ${column}` : ""})`;
}

export function memoReceipt(response: Awaited<ReturnType<typeof safeMemoRequest>>) {
  if (response.status < 200 || response.status >= 300) {
    let code = "";
    try { code = safeMemoErrorCode(JSON.parse(response.body)); } catch { /* no raw response data */ }
    throw new Error(`Memo HTTP response status ${response.status}${code}`);
  }
  try {
    const rows: unknown = JSON.parse(response.body);
    if (!Array.isArray(rows) || rows.length !== 1) throw Error();
    const row = rows[0];
    if (row?.status === "conflict" && row.id === null && row.revision === null &&
        row.mutation === null && row.value === null) return { status: "conflict" as const, id: null };
    const uuid = /^[0-9a-f-]{36}$/;
    if (!["saved", "duplicate"].includes(row?.status) || !uuid.test(row.id) ||
        !uuid.test(row.revision) || !uuid.test(row.mutation) || typeof row.value !== "string") throw Error();
    return { status: row.status as "saved" | "duplicate", id: row.id as string, revision: row.revision as string };
  } catch {
    throw new Error("Memo HTTP response had an invalid row representation");
  }
}
