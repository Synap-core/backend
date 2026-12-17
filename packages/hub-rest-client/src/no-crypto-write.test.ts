/**
 * A write works in a host with no `crypto` global.
 *
 * Raycast's extension runtime has none: when the client minted an
 * Idempotency-Key with `crypto.randomUUID()`, every mutating Hub call (ask,
 * capture, create) died with `crypto is not defined` before the request
 * left the process. The client mints no key any more (a write is never
 * re-sent once it may have landed); this keeps the host case covered.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { HubRestClient } from "./client.js";

describe("a write in a host with no crypto global", () => {
  const originalFetch = global.fetch;
  const originalCrypto = globalThis.crypto;

  afterEach(() => {
    global.fetch = originalFetch;
    Object.defineProperty(globalThis, "crypto", {
      value: originalCrypto,
      configurable: true,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  it("is sent, with no Idempotency-Key", async () => {
    Object.defineProperty(globalThis, "crypto", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    let headers: Record<string, string> | undefined;
    global.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      headers = init?.headers as Record<string, string>;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    await new HubRestClient({ podUrl: "https://pod.test", apiKey: "k" }).ask({
      query: "ping",
    });

    expect(headers).toBeDefined();
    expect(headers?.["Idempotency-Key"]).toBeUndefined();
  });
});
