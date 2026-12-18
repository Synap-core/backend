/**
 * The facet doors of Hub REST map a RAW `ProfileNotFoundError` (no
 * `mapDbErrorToTRPC`), so they record the limit themselves
 * (`facetErrorStatus`): `POST /entities/{id}/facets` with a kind the pod does
 * not have answers 404 with `enhance`, the marketplace offer, like every
 * other limit door (founder, 17 Dec 2026: "ANY AI gets that logic").
 *
 * Driven through the REAL router and the REAL limit middleware; only the tRPC
 * caller is stubbed, throwing what `createCaller` hands the route: the raw
 * domain error wrapped under INTERNAL_SERVER_ERROR. Rows: a slug → 404 with a
 * domain block; another failure → no block.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { TRPCError } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";

const USER = "0aaaaaaa-0000-4000-8000-000000000001";
const ENTITY = "0ccccccc-0000-4000-8000-000000000003";

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return { ...actual, db: { query: {} } };
});

const attachFacet = vi.fn();
vi.mock("./_shared.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./_shared.js")>();
  return {
    ...actual,
    getCaller: async () => ({ entities: { attachFacet } }),
  };
});

const { registerEntitiesRoutes } = await import("./entities.js");
const { limitEnhanceMiddleware } =
  await import("../_middleware/limit-enhance.js");
const { ProfileNotFoundError } = await import("@synap/database");

function makeApp() {
  const app = new OpenAPIHono();
  app.use("*", limitEnhanceMiddleware);
  app.use("*", async (c, next) => {
    c.set("userId" as never, USER as never);
    c.set("scopes" as never, ["hub-protocol.write"] as never);
    await next();
  });
  registerEntitiesRoutes(app as never);
  return app;
}

async function attach() {
  const res = await makeApp().request(`/entities/${ENTITY}/facets`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ profileSlug: "sponsor" }),
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

describe("a facet door's 'no such profile' carries the marketplace offer", () => {
  it("a raw ProfileNotFoundError: 404 with a domain enhance", async () => {
    const raw = new ProfileNotFoundError("sponsor", USER, "ws-1");
    attachFacet.mockRejectedValueOnce(
      new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: raw.message,
        cause: raw,
      })
    );
    const r = await attach();
    expect(r.status).toBe(404);
    expect(r.body.enhance).toMatchObject({
      limit: "domain",
      search: { verbId: "market.search", query: "sponsor", kind: "template" },
      install: { verbId: "market.install", proposes: true },
    });
  });

  it("another failure gains no block", async () => {
    attachFacet.mockRejectedValueOnce(
      new TRPCError({ code: "BAD_REQUEST", message: "bad status" })
    );
    const r = await attach();
    expect(r.status).toBe(400);
    expect(r.body).not.toHaveProperty("enhance");
  });
});
