import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono, type MiddlewareHandler } from "hono";

/**
 * A header a Synap client SENDS that the pod's CORS answer does not allow
 * fails the browser's preflight, and Chromium then fails the whole request
 * with `net::ERR_FAILED` before the pod sees it. On 30 Nov 2026 desktop 0.7.9
 * (`podBatchLinks`, which sends `trpc-accept` on every batched query, and
 * `X-Synap-Client` on every pod call) could read nothing from any pod.
 *
 * Driven through the REAL middleware with a real preflight, as Chromium sends
 * it. Covers the headers the shared clients send today; a new client header
 * must join `CLIENT_SENT_HEADERS` here (the client lives in other repos, so
 * this list cannot be derived from it).
 */

vi.mock("./cors-origin.js", () => ({
  isAllowedOrigin: (origin: string | undefined) =>
    origin === "https://app.synap.live",
  isApprovedApplicationOrigin: async () => false,
  isSignInDiscoveryRequest: () => false,
  rejectsUnapprovedExternalPodApiRequest: () => false,
}));
vi.mock("./explicit-pod-session.js", () => ({
  validateExplicitPodSessionToken: async () => ({ ok: true }),
}));

let podEdgeCorsMiddleware: MiddlewareHandler;
let CLIENT_HEADER: string;
beforeAll(async () => {
  process.env.DATABASE_URL ??=
    "postgresql://synap:test@localhost:5432/synap_test";
  ({ podEdgeCorsMiddleware } = await import("./pod-edge-cors.js"));
  ({ CLIENT_HEADER } = await import("./middleware/usage-telemetry.js"));
}, 120_000);

function app() {
  const a = new Hono();
  a.use("*", podEdgeCorsMiddleware);
  a.get("/trpc/workspaces.list", (c) => c.json({ ok: true }));
  return a;
}

async function preflight(requestHeaders: string[]) {
  return app().request("/trpc/workspaces.list", {
    method: "OPTIONS",
    headers: {
      Origin: "https://app.synap.live",
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": requestHeaders.join(","),
    },
  });
}

function allowed(res: Response): Set<string> {
  const raw = res.headers.get("access-control-allow-headers") ?? "";
  return new Set(
    raw
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean)
  );
}

describe("pod edge CORS allows every header a Synap client sends", () => {
  it("a first-party preflight answers with an allow-list (the scan sees something)", async () => {
    const res = await preflight(["content-type"]);
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(
      "https://app.synap.live"
    );
    expect(allowed(res).has("content-type")).toBe(true);
  });

  it("allows trpc-accept (httpBatchStreamLink) and X-Synap-Client on a tRPC preflight", async () => {
    const CLIENT_SENT_HEADERS = ["trpc-accept", CLIENT_HEADER];
    const res = await preflight(CLIENT_SENT_HEADERS);
    const list = allowed(res);
    for (const header of CLIENT_SENT_HEADERS) {
      expect(list.has(header.toLowerCase()), `${header} must be allowed`).toBe(
        true
      );
    }
  });
});
