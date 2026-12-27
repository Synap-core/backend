/**
 * POST /documents — a key bound to one space files its document in that space.
 * Any bound key counts (a service key, an inbound hub key, a personal token),
 * and asking for no space (`workspaceId: null`) lands in the key's own, never
 * outside it; a pod-wide key keeps asking for none.
 *
 * Driven through the real route and the real confinement; only the tRPC
 * callers are stubbed.
 */

import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  createInputs: [] as Array<Record<string, unknown>>,
  createResult: {} as Record<string, unknown>,
}));

const PG_UUID_RE_FOR_TEST =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

vi.mock("./_shared.js", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  hasScope: (scopes: string[], scope: string) => scopes.includes(scope),
  errCode: () => undefined,
  httpStatusForTrpcError: () => 500,
  requireUuidParam: (
    c: {
      req: { param: (n: string) => string | undefined };
      json: (b: unknown, s: number) => unknown;
    },
    name: string
  ) => {
    const raw = c.req.param(name) ?? "";
    if (!PG_UUID_RE_FOR_TEST.test(raw)) {
      return c.json({ error: `${name} is not a valid id: ${raw}` }, 400);
    }
    return raw;
  },
  verifyWorkspaceReadAccess: async () => true,
  resolveActorId: async () => ({ ok: true }),
  resolveActingContext: async (
    c: { get: (k: string) => unknown },
    body: { workspaceId?: string }
  ) => ({
    ok: true as const,
    userId: c.get("userId") as string,
    workspaceId: body.workspaceId ?? null,
    role: "owner",
  }),
  getCaller: async () => ({
    documents: {
      createDocument: async (input: Record<string, unknown>) => {
        h.createInputs.push(input);
        return h.createResult;
      },
    },
  }),
}));

vi.mock("../utils.js", () => ({
  createHubProtocolCallerContext: async () => ({}),
}));

import { registerDocumentsRoutes } from "./documents.js";
import type { HubHono, HubVariables } from "./_shared.js";

const USER = "11111111-1111-4111-8111-111111111111";
const WS = "44444444-4444-4444-8444-444444444444";

function buildApp(key: { type: string; workspaceId: string | null }): HubHono {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.write", "hub-protocol.read"]);
    c.set("userId", USER);
    c.set("keyType", key.type);
    c.set("keyWorkspaceId", key.workspaceId);
    await next();
  });
  registerDocumentsRoutes(app);
  return app;
}

const post = (app: HubHono, body: Record<string, unknown>) =>
  app.request("/documents", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userId: USER, title: "Spec", ...body }),
  });

beforeEach(() => {
  h.createInputs.length = 0;
  h.createResult = {
    id: "66666666-6666-4666-8666-666666666666",
    status: "created",
    ackState: "applied",
  };
});

describe("POST /documents — a bound key files in its own space", () => {
  it.each(["service", "hub_inbound", "user_pat"])(
    "a %s key bound to a space files in it when the body asks for no space",
    async (type) => {
      const res = await post(buildApp({ type, workspaceId: WS }), {
        workspaceId: null,
      });
      expect(res.status).toBe(200);
      expect(h.createInputs[0]).toMatchObject({ workspaceId: WS });
    }
  );

  it("a pod-wide key that asks for no space still gets none", async () => {
    const res = await post(
      buildApp({ type: "hub_inbound", workspaceId: null }),
      {
        workspaceId: null,
      }
    );
    expect(res.status).toBe(200);
    expect(h.createInputs[0]).toMatchObject({ workspaceId: null });
  });
});
