/**
 * Kratos `identity.updated` sync (decision E7: never answer 2xx from a catch).
 * A sync that fails must answer 5xx so Kratos retries; it used to answer 200.
 */
import { describe, expect, it } from "vitest";
import { createKratosIdentitySyncRouter } from "./kratos-identity-sync.js";

const SECRET = "test-webhook-secret";

function world(opts: { syncFails?: boolean; queueDown?: boolean } = {}) {
  const synced: string[] = [];
  const emitted: string[] = [];
  const router = createKratosIdentitySyncRouter({
    secret: () => SECRET,
    syncUser: async (id) => {
      if (opts.syncFails) throw new Error("db down");
      synced.push(id);
    },
    emitUpdated: async (id) => {
      if (opts.queueDown) return { queueDown: true };
      emitted.push(id);
      return { queueDown: false };
    },
  });
  const post = (body: unknown, secret: string | null = SECRET) =>
    router.request("/", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(secret ? { "X-Webhook-Secret": secret } : {}),
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { post, synced, emitted };
}

const updated = { type: "identity.updated", identity: { id: "kratos-1" } };

describe("Kratos identity.updated sync", () => {
  it("answers 500 when the sync fails, so Kratos retries", async () => {
    const w = world({ syncFails: true });
    const res = await w.post(updated);
    expect(res.status).toBe(500);
    expect(w.emitted).toEqual([]);
  });

  it("answers 200 once the identity is synced", async () => {
    const w = world();
    const res = await w.post(updated);
    expect(res.status).toBe(200);
    expect(w.synced).toEqual(["kratos-1"]);
    expect(w.emitted).toEqual(["kratos-1"]);
  });

  it("answers 500 when the sync landed but the fan-out has no queue (the upsert is safe to repeat)", async () => {
    const w = world({ queueDown: true });
    const res = await w.post(updated);
    expect(res.status).toBe(500);
    expect(w.synced).toEqual(["kratos-1"]);
    expect(w.emitted).toEqual([]);
  });

  it("refuses a wrong secret with 401 and syncs nothing", async () => {
    const w = world();
    const res = await w.post(updated, "wrong-secret-of-same-len");
    expect(res.status).toBe(401);
    expect(w.synced).toEqual([]);
  });

  it("answers 400 to a body that is not JSON", async () => {
    const w = world();
    const res = await w.post("{not json");
    expect(res.status).toBe(400);
  });

  it("acknowledges an event it does not store", async () => {
    const w = world();
    const res = await w.post({ type: "identity.created" });
    expect(res.status).toBe(200);
    expect(w.synced).toEqual([]);
  });
});
