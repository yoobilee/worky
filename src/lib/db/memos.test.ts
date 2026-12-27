import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@supabase/supabase-js";
import { writeMemoField } from "./memos";

const { rpc, setHeader, abortSignal, from } = vi.hoisted(() => ({
  rpc: vi.fn(), setHeader: vi.fn(), abortSignal: vi.fn(), from: vi.fn(),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ rpc, from }) }));

const base = { id: null, revision: null, mutation: null, value: "" };
const session = { user: { id: "owner" } as User, access_token: "synthetic-session" };
const mutation = crypto.randomUUID();
const signal = new AbortController().signal;
const receipt = { id: crypto.randomUUID(), revision: crypto.randomUUID(), mutation, value: "draft" };
const write = () => writeMemoField("owner", "work_memo", "draft", base, mutation, signal, session);

beforeEach(() => {
  vi.resetAllMocks();
  rpc.mockReturnValue({ setHeader });
  setHeader.mockReturnValue({ abortSignal });
});

describe("conditional memo RPC contract", () => {
  it.each(["saved", "duplicate"])("confirms a %s receipt using the verified session", async status => {
    abortSignal.mockResolvedValue({ data: [{ status, ...receipt }], error: null });
    await expect(write()).resolves.toEqual({ status, version: receipt });
    expect(rpc).toHaveBeenCalledWith("save_memo_field", {
      p_field: "work_memo", p_value: "draft", p_id: null, p_version: null, p_mutation: mutation,
    });
    expect(setHeader).toHaveBeenCalledWith("Authorization", "Bearer synthetic-session");
    expect(abortSignal).toHaveBeenCalledWith(signal);
    expect(from).not.toHaveBeenCalled();
  });

  it("refuses to send a draft with a different user's session", async () => {
    await expect(writeMemoField("other", "work_memo", "draft", base, mutation, signal, session))
      .rejects.toMatchObject({ reason: "auth" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([[401, "auth"], [403, "unavailable"], [404, "unavailable"]] as const)(
    "distinguishes HTTP %i from a conflict without falling back to direct writes", async (status, reason) => {
      abortSignal.mockResolvedValue({ error: { code: status === 404 ? "PGRST202" : "42501" }, status });
      await expect(write()).rejects.toMatchObject({ reason });
      expect(from).not.toHaveBeenCalled();
    },
  );

  it("rejects ambiguous or mismatched receipts", async () => {
    for (const data of [[], [{ status: "saved", ...receipt, mutation: crypto.randomUUID() }],
      [{ status: "duplicate", ...receipt, value: "different" }], [{ status: "conflict", ...receipt }]]) {
      abortSignal.mockResolvedValue({ data, error: null });
      await expect(write()).rejects.toMatchObject({ reason: "invalid" });
    }
  });
});
