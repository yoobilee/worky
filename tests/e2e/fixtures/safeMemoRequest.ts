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

export function memoResponseIds(response: Awaited<ReturnType<typeof safeMemoRequest>>): string[] {
  if (response.status < 200 || response.status >= 300) throw new Error(`Memo HTTP response status ${response.status}`);
  try {
    const rows: unknown = JSON.parse(response.body);
    if (!Array.isArray(rows) || rows.some(row => typeof row?.id !== "string" || !/^[0-9a-f-]{36}$/.test(row.id))) throw Error();
    return rows.map(row => row.id);
  } catch {
    throw new Error("Memo HTTP response had an invalid row representation");
  }
}
