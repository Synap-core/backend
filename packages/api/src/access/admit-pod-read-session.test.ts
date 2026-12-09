/**
 * `admitPodReadSession`: a session READ door admits exactly who a
 * `podProcedure` QUERY admits (`trpc.ts`): no signed-in person → 401; a
 * person passes, a GUEST included (tRPC refuses a guest a mutation only,
 * `guestContainmentMiddleware`); a principal with no pod access is REPORTED
 * (B1), never refused yet. First door: `GET /api/renderers/modules/:sha256`
 * (decision a2e3315c).
 *
 * The audience probe is stubbed (`pod-access.ts`, proven on real rows in
 * `pod-access.pglite.test.ts`); the middleware's own decisions are under test.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const h = vi.hoisted(() => ({
  audience: "member" as "member" | "guest" | "none",
  reported: [] as Array<{ userId: string; door: string }>,
}));
vi.mock("./pod-access.js", () => ({
  podAudienceOf: async () => h.audience,
  reportNoPodAccess: async (userId: string, _req: unknown, door: string) => {
    h.reported.push({ userId, door });
  },
}));

import { admitPodReadSession } from "./guest-containment.js";

function app(userId: string | null) {
  const a = new Hono();
  a.use("*", async (c, next) => {
    if (userId) c.set("userId" as never, userId as never);
    await next();
  });
  a.get("/api/renderers/modules/:sha", admitPodReadSession, (c) =>
    c.text("SOURCE")
  );
  return a;
}

beforeEach(() => {
  h.audience = "member";
  h.reported.length = 0;
});

describe("admitPodReadSession", () => {
  it("no signed-in person: 401, and the door is not reached", async () => {
    const res = await app(null).request("/api/renderers/modules/x");
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain("SOURCE");
  });

  it("a person passes", async () => {
    const res = await app("user-1").request("/api/renderers/modules/x");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("SOURCE");
  });

  it("a guest passes too: a tRPC query is never refused to a guest", async () => {
    h.audience = "guest";
    const res = await app("guest-1").request("/api/renderers/modules/x");
    expect(res.status).toBe(200);
  });

  it("reports the pod-access floor for this door, as podProcedure does", async () => {
    await app("user-1").request("/api/renderers/modules/x");
    expect(h.reported).toEqual([
      { userId: "user-1", door: "session:/api/renderers/modules/x" },
    ]);
  });
});
