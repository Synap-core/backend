/**
 * TRIPWIRE: every Hub write route has a class for a session that asks first
 * (`routers/hub-protocol/_middleware/write-classes.ts`, the one table), and
 * every one carries the asks-first fence that reads it
 * (`asksFirstFence`, `_middleware/session.ts`).
 *
 * The write routes are DERIVED from the served app (`hubProtocolRestApp.routes`:
 * every route that is not a middleware, a GET or a HEAD), never hand-listed.
 * Checked:
 *  - each has a class (a new write route is red until it is classed; the
 *    fence refuses it for an AI in a session that asks first meanwhile);
 *  - each table entry is a served write route (no stale entry);
 *  - each served write route carries the fence, marked with its own
 *    `METHOD path` (reached, not declared: a route mounted around
 *    `fenceHubWrites` is red).
 *
 * Negative controls (PR body): drop one route's class from the table (the
 * "every write route has a class" case goes red naming it).
 */
import { describe, expect, it } from "vitest";
import { hubProtocolRestApp } from "../routers/hub-protocol-rest.js";
import {
  HUB_WRITE_CLASSES,
  hubWriteClass,
} from "../routers/hub-protocol/_middleware/write-classes.js";
import { ASKS_FIRST_FENCE } from "../routers/hub-protocol/_middleware/session.js";

interface ServedWrite {
  route: string;
  fences: string[];
}

/** The served write routes, each with the fence markers of its handlers. */
function servedWrites(): ServedWrite[] {
  const byRoute = new Map<string, ServedWrite>();
  for (const r of hubProtocolRestApp.routes as Array<{
    method: string;
    path: string;
    handler: unknown;
  }>) {
    if (r.method === "ALL" || r.method === "GET" || r.method === "HEAD")
      continue;
    const route = `${r.method} ${r.path}`;
    const entry = byRoute.get(route) ?? { route, fences: [] };
    const marker = (r.handler as Record<symbol, unknown> | null)?.[
      ASKS_FIRST_FENCE
    ];
    if (typeof marker === "string") entry.fences.push(marker);
    byRoute.set(route, entry);
  }
  return [...byRoute.values()];
}

/** The routes with no class (pure, so its red is provable). */
export function unclassedRoutes(
  routes: readonly string[],
  classes: Readonly<Record<string, string>>
): string[] {
  return routes.filter((r) => !Object.hasOwn(classes, r));
}

const served = servedWrites();
const routes = served.map((s) => s.route);

describe("tripwire: every Hub write route has an asks-first class", () => {
  it("finds the routes it scans (non-vacuity)", () => {
    expect(routes.length).toBeGreaterThan(300);
    expect(routes).toContain("PATCH /entities/:entityId");
    expect(routes).toContain("POST /threads/:threadId/messages");
    expect(Object.keys(HUB_WRITE_CLASSES).length).toBeGreaterThan(300);
  });

  it("every served write route has a class", () => {
    expect(unclassedRoutes(routes, HUB_WRITE_CLASSES)).toEqual([]);
  });

  it("the check goes red on a route with no class (it can fire)", () => {
    expect(
      unclassedRoutes(
        ["PATCH /entities/:entityId", "POST /a-new-write"],
        HUB_WRITE_CLASSES
      )
    ).toEqual(["POST /a-new-write"]);
    expect(hubWriteClass("POST", "/a-new-write")).toBeNull();
  });

  it("every class names a served write route (no stale entry)", () => {
    expect(
      Object.keys(HUB_WRITE_CLASSES).filter((r) => !routes.includes(r))
    ).toEqual([]);
  });

  it("every served write route carries the fence, for its own route", () => {
    expect(
      served.filter((s) => s.fences.length === 0).map((s) => s.route)
    ).toEqual([]);
    expect(
      served
        .filter((s) => s.fences.some((f) => f !== s.route))
        .map((s) => s.route)
    ).toEqual([]);
  });
});
