/**
 * `GET /api/renderers/modules/:sha256` (decision a2e3315c): one module of the
 * active renderer set at an immutable, sha-addressed URL.
 *
 * Driven through the REAL deps wiring (`rendererModulesDeps.authenticate`)
 * and the REAL pod-edge chain in `index.ts`'s order (compression → CORS →
 * secureHeaders → the default cache headers → the route), so the edge's
 * `no-store` GET default is seen NOT overriding the route's own
 * `Cache-Control`.
 *
 * Stand-ins, with the real contracts: `@synap/api`'s `appSessionMiddleware()`
 * (a Kratos session cookie or a Synap app's `synap_pd_…` bearer is the
 * person; any other bearer, an agent key included, is NOT: the request falls
 * to Kratos, which refuses it; proven in packages/api `app-session.test.ts`),
 * its `admitPodReadSession` (no person → 401; proven in packages/api
 * `admit-pod-read-session.test.ts`), and the read of one module (proven on
 * real rows in `install-renderer-bundle.pglite.test.ts`).
 *
 * NOT COVERED: the CORS answer for a real first-party origin list
 * (`cors-origin.ts` is stubbed to one origin here).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono, type MiddlewareHandler } from "hono";
import { secureHeaders } from "hono/secure-headers";

const ORIGIN = "https://pod-admin.example.test";
const PERSON = "kratos-person";
const GUEST = "kratos-guest";
const SHA = "a".repeat(64);
const CSS_SHA = "b".repeat(64);
const REPLACED_SHA = "c".repeat(64);

const h = vi.hoisted(() => ({
  /** The rows of the ACTIVE set, by sha256. */
  rows: new Map<string, { module: string; source: string }>(),
  readFails: false,
}));

vi.mock("@synap/api", () => ({
  appSessionMiddleware: (): MiddlewareHandler => async (c, next) => {
    const auth = c.req.header("authorization");
    const cookie = c.req.header("cookie") ?? "";
    const device = auth?.match(/^Bearer (synap_pd_\S+)$/)?.[1];
    const kratos = cookie.match(/ory_kratos_session=(\w+)/)?.[1];
    if (device) c.set("userId" as never, PERSON as never);
    else if (kratos === "person") c.set("userId" as never, PERSON as never);
    else if (kratos === "guest") c.set("userId" as never, GUEST as never);
    // Kratos: no session (any other bearer is ignored, then refused here).
    else return c.json({ error: "Unauthorized" }, 401);
    return next();
  },
  admitPodReadSession: (async (c, next) =>
    c.get("userId" as never)
      ? next()
      : c.json({ error: "Authentication required" }, 401)) as MiddlewareHandler,
  readRendererHostModuleBySha256: async (sha256: string) => {
    if (h.readFails) throw new Error("connection terminated");
    return h.rows.get(sha256) ?? null;
  },
}));
vi.mock("../cors-origin.js", () => ({
  isAllowedOrigin: (origin: string | undefined) => origin === ORIGIN,
  isApprovedApplicationOrigin: async () => false,
  isSignInDiscoveryRequest: () => false,
  rejectsUnapprovedExternalPodApiRequest: () => false,
}));
vi.mock("../explicit-pod-session.js", () => ({
  validateExplicitPodSessionToken: async () => ({ ok: true }),
}));

let app: Hono;
beforeAll(async () => {
  // pod-edge-cors pulls the config, which needs a database URL to load.
  process.env.DATABASE_URL ??=
    "postgresql://synap:test@localhost:5432/synap_test";
  const { httpCacheHeadersMiddleware, podEdgeCorsMiddleware } =
    await import("../pod-edge-cors.js");
  const { responseCompression } =
    await import("../middleware/response-compression.js");
  const { createRendererModulesRouter } = await import("./renderer-modules.js");
  const { rendererModulesDeps } = await import("./renderer-modules-deps.js");
  app = new Hono();
  app.use("*", responseCompression());
  app.use("*", podEdgeCorsMiddleware);
  app.use("*", secureHeaders());
  app.use("*", httpCacheHeadersMiddleware);
  app.route(
    "/api/renderers/modules",
    createRendererModulesRouter(rendererModulesDeps)
  );
  app.get("/trpc/renderers.hostModules", (c) => c.json({ ok: true }));
}, 120_000);

const get = (sha: string, headers: Record<string, string> = {}) =>
  app.request(`/api/renderers/modules/${sha}`, {
    headers: {
      Origin: ORIGIN,
      Cookie: "ory_kratos_session=person",
      ...headers,
    },
  });

function seed() {
  h.rows.clear();
  h.readFails = false;
  h.rows.set(SHA, { module: "react", source: "export default {};" });
  h.rows.set(CSS_SHA, { module: "tokensCss", source: ":root{}" });
}

describe("GET /api/renderers/modules/:sha256", () => {
  it("answers a module of the active set, immutable for a year, named by its sha", async () => {
    seed();
    const res = await get(SHA);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("export default {};");
    expect(res.headers.get("Content-Type")).toBe(
      "text/javascript; charset=utf-8"
    );
    expect(res.headers.get("Cache-Control")).toBe(
      "private, max-age=31536000, immutable"
    );
    expect(res.headers.get("ETag")).toBe(`"sha256:${SHA}"`);
    expect(res.headers.get("Vary")).toContain("Origin");
    // The console's origin may read it, with its session.
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBe("true");
  });

  it("the tokens are CSS", async () => {
    seed();
    const res = await get(CSS_SHA);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/css; charset=utf-8");
    expect(await res.text()).toBe(":root{}");
  });

  it("the edge's no-store default still holds for a GET that sets none", async () => {
    // The control: the same chain answers no-store for a tRPC GET, so the
    // year-long answer above is the route's own, kept by the edge.
    const res = await app.request("/trpc/renderers.hostModules", {
      headers: { Origin: ORIGIN },
    });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("404 for a sha no module of the active set has: unknown, or of a replaced set", async () => {
    seed();
    // A set an install replaced: its rows are gone from the one-set table.
    const unknown = await get("d".repeat(64));
    expect(unknown.status).toBe(404);
    const replaced = await get(REPLACED_SHA);
    expect(replaced.status).toBe(404);
    expect(await replaced.json()).toMatchObject({ code: "NOT_FOUND" });
    // A refusal is never cached as a module.
    expect(replaced.headers.get("Cache-Control")).toBe("no-store");
  });

  it("400 for a malformed sha, before any read", async () => {
    seed();
    h.readFails = true;
    for (const bad of [
      "abc",
      "A".repeat(64),
      `${"a".repeat(63)}g`,
      "a".repeat(65),
    ]) {
      const res = await get(bad);
      expect(res.status, bad).toBe(400);
    }
  });

  it("a failed read is a 500 with an error body, never a 404", async () => {
    seed();
    h.readFails = true;
    const res = await get(SHA);
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("refused without a session, and for an agent key (podProcedure refuses both)", async () => {
    seed();
    const none = await app.request(`/api/renderers/modules/${SHA}`, {
      headers: { Origin: ORIGIN },
    });
    expect(none.status).toBe(401);
    expect(await none.text()).not.toContain("export default");
    const key = await app.request(`/api/renderers/modules/${SHA}`, {
      headers: { Origin: ORIGIN, Authorization: "Bearer synap_pat_agentkey" },
    });
    expect(key.status).toBe(401);
  });

  it("admits what a podProcedure query admits: a device session, and a guest", async () => {
    seed();
    const device = await app.request(`/api/renderers/modules/${SHA}`, {
      headers: { Origin: ORIGIN, Authorization: "Bearer synap_pd_device" },
    });
    expect(device.status).toBe(200);
    const guest = await get(SHA, { Cookie: "ory_kratos_session=guest" });
    expect(guest.status).toBe(200);
  });
});
