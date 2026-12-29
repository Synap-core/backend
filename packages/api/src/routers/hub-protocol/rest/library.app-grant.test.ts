/**
 * POST /library/add — "Add to your Library" (`library.create`, founder 29 Dec
 * 2026). A connected app's token (a grant is in force) keeps a link only when
 * the person gave it `library.create`, in the space it names. Refused BEFORE
 * anything is staged: a 403 naming the permission and zero calls to the add
 * service. An agent stays refused (AGENT_USE_CAPTURE) whatever its grant; a
 * person's own session (no grant) is unchanged.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";
import { runWithGrant, type KeyGrant } from "@synap/database";

const h = vi.hoisted(() => ({ added: [] as unknown[] }));

vi.mock("../../../services/library/add.js", () => ({
  addToLibrary: async (args: unknown) => {
    h.added.push(args);
    return { runId: "r", staged: [], refused: [] };
  },
  startKeptItemReads: async () => undefined,
}));
// A missing permission files the key's access request: not under test here.
vi.mock("../../../services/access-requests/refusals.js", () => ({
  noteAccessRefusal: async () => null,
}));

import { registerLibraryRoutes } from "./library.js";

const WS_A = "00000000-0000-4000-8000-00000000000a";
const WS_B = "00000000-0000-4000-8000-00000000000b";

const grantOf = (
  permissions: string[],
  workspaceIds: string[] = [WS_A]
): KeyGrant => ({ scopes: [{ permissions, workspaceIds }], clientId: "app-1" });

function appAs(vars: Record<string, unknown> = {}) {
  const app = new OpenAPIHono();
  app.use("*", async (c, next) => {
    c.set(
      "scopes" as never,
      ["hub-protocol.read", "hub-protocol.write"] as never
    );
    c.set("userId" as never, "person-1" as never);
    for (const [k, v] of Object.entries(vars)) c.set(k as never, v as never);
    await next();
  });
  registerLibraryRoutes(app as never);
  return app;
}

const add = (app: OpenAPIHono, workspaceId?: string) =>
  app.request("/library/add", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      items: [{ kind: "url", url: "https://example.com" }],
      ...(workspaceId ? { workspaceId } : {}),
    }),
  });

beforeEach(() => {
  h.added.length = 0;
});

describe("POST /library/add — an app's grant", () => {
  it("without library.create: 403 naming it, nothing written", async () => {
    const res = await runWithGrant(grantOf(["library.read"]), () =>
      add(appAs({ keyType: "app_person" }), WS_A)
    );
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).toContain("library.create");
    expect(h.added).toEqual([]);
  });

  it("with library.create in the space it names: kept", async () => {
    const res = await runWithGrant(grantOf(["library.create"]), () =>
      add(appAs({ keyType: "app_person" }), WS_A)
    );
    expect(res.status).toBe(200);
    expect(h.added).toHaveLength(1);
  });

  it("a key pinned to space A cannot keep for space B", async () => {
    const res = await runWithGrant(grantOf(["library.create"]), () =>
      add(appAs({ keyType: "app_person" }), WS_B)
    );
    expect(res.status).toBe(403);
    expect(h.added).toEqual([]);
  });

  it("a pinned key naming no space (the pod place) is refused", async () => {
    const res = await runWithGrant(grantOf(["library.create"]), () =>
      add(appAs({ keyType: "app_person" }))
    );
    expect(res.status).toBe(403);
    expect(h.added).toEqual([]);
  });

  it("a read-only family grant (library.read, entity.*.read) does not add", async () => {
    const res = await runWithGrant(
      grantOf(["library.read", "entity.*.read", "document.read"]),
      () => add(appAs({ keyType: "app_person" }), WS_A)
    );
    expect(res.status).toBe(403);
    expect(h.added).toEqual([]);
  });
});

describe("POST /library/add — agents and people", () => {
  it("an agent holding library.create is still refused (AGENT_USE_CAPTURE)", async () => {
    const res = await runWithGrant(grantOf(["library.create"]), () =>
      add(appAs({ agentUserId: "agent-1" }), WS_A)
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "AGENT_USE_CAPTURE" });
    expect(h.added).toEqual([]);
  });

  it("a person's own session (no grant) is unchanged", async () => {
    const res = await add(appAs());
    expect(res.status).toBe(200);
    expect(h.added).toHaveLength(1);
  });
});
