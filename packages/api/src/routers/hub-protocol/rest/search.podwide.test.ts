/**
 * GET /api/hub/search (and /search/collection) with NO space is answered, and
 * asks the search for the whole pod: no `workspaceId` reaches it, and the
 * caller is built with no space lens. Founder, 3 Dec 2026: "nothing should be
 * blocked into needing to filter per space". A space, when passed, is passed
 * through (the contrast that makes this non-vacuous).
 *
 * Driven through the real routes; the tRPC caller is the stand-in at its
 * boundary. That the search service then searches the whole pod floor is
 * `packages/search` search-podwide.test.ts.
 */

import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  callerOptions: [] as unknown[],
  searchInputs: [] as Array<Record<string, unknown>>,
  hits: [] as unknown[],
  collectionInputs: [] as Array<Record<string, unknown>>,
}));

vi.mock("./_shared.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getCaller: async (_c: unknown, options?: unknown) => {
    h.callerOptions.push(options);
    return {
      search: {
        search: async (input: Record<string, unknown>) => {
          h.searchInputs.push(input);
          return { results: h.hits, found: h.hits.length, searchTimeMs: 0 };
        },
        searchCollection: async (input: Record<string, unknown>) => {
          h.collectionInputs.push(input);
          return { results: [], found: 0, searchTimeMs: 0 };
        },
      },
    };
  },
}));

import { registerSearchRoutes } from "./search.js";

const USER = "user-search-podwide";

function app() {
  const a = new OpenAPIHono();
  a.use("*", async (c, next) => {
    c.set("scopes" as never, ["hub-protocol.read"] as never);
    c.set("userId" as never, USER as never);
    await next();
  });
  registerSearchRoutes(a as never);
  return a;
}

beforeEach(() => {
  h.callerOptions = [];
  h.searchInputs = [];
  h.hits = [];
  h.collectionInputs = [];
});

describe("Hub search with no space", () => {
  it("GET /search answers and searches the whole pod", async () => {
    const res = await app().request("/search?query=acme");
    expect(res.status).toBe(200);
    expect(h.searchInputs).toHaveLength(1);
    expect(h.searchInputs[0]).toMatchObject({ query: "acme", userId: USER });
    expect(h.searchInputs[0]!.workspaceId).toBeUndefined();
    expect(h.callerOptions).toEqual([{ workspaceId: null }]);
  });

  it("GET /search/collection of a pod-wide kind (agents) answers with no space", async () => {
    const res = await app().request(
      "/search/collection?collection=agents&query=orchestrator"
    );
    expect(res.status).toBe(200);
    expect(h.collectionInputs[0]).toMatchObject({ collection: "agents" });
    expect(h.collectionInputs[0]!.workspaceId).toBeUndefined();
  });

  it("a space, when passed, is passed through", async () => {
    const res = await app().request("/search?query=acme&workspaceId=ws-1");
    expect(res.status).toBe(200);
    expect(h.searchInputs[0]!.workspaceId).toBe("ws-1");
    expect(h.callerOptions).toEqual([{ workspaceId: "ws-1" }]);
  });
});

/**
 * Finding 30a2d989: a hit carries the item's whole indexed text (up to 64 KB).
 * `detail=lean` leaves it out; the DEFAULT stays full (the public SDK and
 * stored skill code may read `content`).
 * NEGATIVE CONTROL: always return `result` unchanged in search.ts and the lean
 * assertion goes red; make lean the default and the default assertion goes red.
 */
describe("Hub search detail", () => {
  const BIG = "x".repeat(64 * 1024);
  const hit = () => ({
    collection: "documents",
    id: "d1",
    document: { id: "d1", title: "Plan", preview: "short", content: BIG },
    textMatch: 7,
    highlights: { title: ["<mark>Plan</mark>"] },
  });

  it("detail=lean drops document.content and keeps every other field", async () => {
    h.hits = [hit()];
    const res = await app().request("/search?query=plan&detail=lean");
    const body = (await res.json()) as { results: Array<Record<string, any>> };
    expect(body.results[0]!.document).toEqual({
      id: "d1",
      title: "Plan",
      preview: "short",
    });
    expect(body.results[0]).toMatchObject({
      collection: "documents",
      id: "d1",
      textMatch: 7,
    });
    expect(JSON.stringify(body).length).toBeLessThan(2000);
  });

  it("the default keeps the whole indexed text", async () => {
    h.hits = [hit()];
    const res = await app().request("/search?query=plan");
    const body = (await res.json()) as { results: Array<Record<string, any>> };
    expect(body.results[0]!.document.content).toBe(BIG);
  });
});
