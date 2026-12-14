/**
 * Hub REST `GET /orient?briefing=false` answers the MAP only (`discoverMap`);
 * every other request keeps the full orient (`discover`), a misspelt value
 * included, so a typo never silently drops what an agent reads first.
 *
 * The map's own contract (no briefing read is started, `briefing: false` on
 * the wire) is proven in `services/discover/orient-map-only.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";

const h = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock("../../../services/discover/discover.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  discover: async () => {
    h.calls.push("discover");
    return { startHere: {}, workspaces: [] };
  },
  discoverMap: async () => {
    h.calls.push("discoverMap");
    return { briefing: false, workspaces: [] };
  },
}));

vi.mock("./_shared.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getCaller: async () => ({}),
}));

import { registerOrientRoutes } from "./orient.js";
import type { HubHono, HubVariables } from "./_shared.js";

function app(): HubHono {
  const a: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  a.use("/*", async (c, next) => {
    c.set("userId", "user-1");
    c.set("scopes", ["hub-protocol.read"]);
    await next();
  });
  registerOrientRoutes(a);
  return a;
}

describe("Hub REST GET /orient: briefing", () => {
  beforeEach(() => {
    h.calls = [];
  });

  it("briefing=false reads the map only", async () => {
    const res = await app().request(
      "/orient?scope=workspaces&workspaceId=ws-a&briefing=false"
    );
    expect(res.status).toBe(200);
    expect(h.calls).toEqual(["discoverMap"]);
    expect(await res.json()).toMatchObject({ briefing: false });
  });

  it("no briefing param, or any other value, keeps the full orient", async () => {
    const queries = ["", "?briefing=true", "?briefing=no", "?briefing=False"];
    for (const q of queries) {
      const res = await app().request(`/orient${q}`);
      expect(res.status).toBe(200);
    }
    expect(h.calls).toEqual(["discover", "discover", "discover", "discover"]);
  });
});
