/**
 * THE RUN FENCE at the Hub door (0510, plan d8d386c6 item 1): a worker's run
 * that was replaced writes nothing through ANY Hub route that is not a read
 * (the one route classification, `hubRouteClass`), gated or not: 409
 * `{code: "RUN_SUPERSEDED", by, epoch, message}`. Its reads (GET, and the
 * POSTs declared reads) run.
 *
 * The fence READ is stubbed (its rules are proved on PGlite in
 * `services/focus-sessions/__tests__/run-fence.pglite.test.ts`); the door is
 * real (`hubAuthMiddleware`).
 *
 * Rules out: a replaced run's gate-less Hub write (a room post, a session
 * patch) reaching its route; a read refused.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";

const h = vi.hoisted(() => ({
  fence: null as null | {
    at: string;
    by: string;
    kind: "run" | "handoff" | "closed";
    epoch: number | null;
    computer: string | null;
  },
}));

vi.mock(
  "../../../services/focus-sessions/run-fence.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    readRequestRunFence: vi.fn(async () => h.fence),
  })
);
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      query: {
        users: { findFirst: async () => ({ userType: "agent" }) },
      },
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: async () => [
              {
                id: "g-full",
                permissions: ["*"],
                workspaceIds: null,
                projectIds: null,
                entityIds: null,
                expiresAt: null,
                revokedAt: null,
                clientId: null,
              },
            ],
          }),
        }),
      }),
    },
  };
});
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: async () => ({
      status: "valid",
      record: {
        id: "key-1",
        userId: "agent-principal-user",
        linkedUserId: "pod-owner-human",
        parentKeyId: null,
        scope: ["hub-protocol.read", "hub-protocol.write"],
        keyType: "hub_inbound",
        workspaceId: null,
        expiresAt: null,
      },
    }),
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));

const { hubAuthMiddleware } = await import("./auth.js");

const ran: string[] = [];
function app() {
  const a = new Hono();
  a.use("/api/hub/*", hubAuthMiddleware as never);
  for (const [method, path] of [
    ["post", "/api/hub/messages"],
    ["patch", "/api/hub/focus-sessions/:id"],
    ["get", "/api/hub/focus-sessions/:id"],
    ["post", "/api/hub/knowledge/search"],
  ] as const) {
    a[method](path, (c) => {
      ran.push(`${method.toUpperCase()} ${path}`);
      return c.json({ ok: true });
    });
  }
  return a;
}
const call = (method: string, path: string) =>
  app().request(`/api/hub${path}`, {
    method,
    headers: {
      authorization: "Bearer synap_test",
      "content-type": "application/json",
    },
    ...(method === "GET" ? {} : { body: "{}" }),
  });

const S = "00000000-0000-4000-8000-000000000002";

beforeEach(() => {
  ran.length = 0;
  h.fence = null;
});

describe("hub auth door: the run fence", () => {
  it("a replaced run's writes are refused 409 RUN_SUPERSEDED, gated or not, and never reach their route", async () => {
    h.fence = {
      at: "2026-12-11T14:02:00.000Z",
      by: "devbox:77:1765400000000",
      kind: "run",
      epoch: 2,
      computer: "devbox",
    };
    for (const [method, path] of [
      ["POST", "/messages"],
      ["PATCH", `/focus-sessions/${S}`],
    ] as const) {
      const res = await call(method, path);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        code: "RUN_SUPERSEDED",
        by: "devbox:77:1765400000000",
        epoch: 2,
        message: expect.stringMatching(/replaced.*do not retry/),
      });
    }
    expect(ran).toEqual([]);
  });

  it("its reads run: a GET, and a POST the classification declares a read", async () => {
    h.fence = {
      at: "2026-12-11T14:02:00.000Z",
      by: "closed",
      kind: "closed",
      epoch: 1,
      computer: null,
    };
    expect((await call("GET", `/focus-sessions/${S}`)).status).toBe(200);
    expect((await call("POST", "/knowledge/search")).status).toBe(200);
    expect(ran).toEqual([
      "GET /api/hub/focus-sessions/:id",
      "POST /api/hub/knowledge/search",
    ]);
  });

  it("CONTROL: a run that holds its session writes", async () => {
    expect((await call("POST", "/messages")).status).toBe(200);
    expect(ran).toEqual(["POST /api/hub/messages"]);
  });
});
