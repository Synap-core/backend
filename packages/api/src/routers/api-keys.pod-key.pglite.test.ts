/**
 * The pod key (`keyType: system`): making one tells the pod's owner through
 * the notification door, and the agent roster sync still accepts it. Real
 * procedure and real route on PGlite. Stubbed: the pod role, the proof of
 * presence, the owner lookup, and the notification door (recorded).
 *
 * Does NOT cover: the key acting as another person (the hub
 * `acting-context` tests); delivery of the notification.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const h = vi.hoisted(() => ({
  db: undefined as unknown as object,
  notices: [] as Array<Record<string, unknown>>,
}));
const OWNER = "pod-owner";
const ADMIN = "other-admin";

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: new Proxy({}, { get: (_t, p) => Reflect.get(h.db, p) }),
  getDb: async () => h.db,
  eventRepository: { append: async () => undefined },
  EventRepository: class {
    async append() {
      return undefined;
    }
  },
}));
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: vi.fn(async () => true),
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
}));
vi.mock("../services/presence/gate.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  passPresenceForAction: vi.fn(async () => ({
    verdict: { ok: true },
    pass: null,
  })),
}));
vi.mock("../services/capabilities/pod-owner.js", () => ({
  resolvePodOwnerUserId: async () => OWNER,
  resolvePodAdminUserIds: async () => [OWNER, ADMIN],
}));
vi.mock("../notifications/NotificationService.js", () => ({
  NotificationService: {
    create: vi.fn(async (input: Record<string, unknown>) => {
      h.notices.push(input);
    }),
  },
}));

const { apiKeysRouter } = await import("./api-keys.js");
const { registerAgentsRoutes } = await import("./hub-protocol/rest/agents.js");

const SERVICE = randomUUID();

beforeAll(async () => {
  const client = new PGlite();
  await client.exec(pgliteAllTablesDdl());
  h.db = drizzle(client, { schema }) as unknown as object;
  await client.query(
    `insert into intelligence_services (id, service_id) values ($1, 'is-1')`,
    [SERVICE]
  );
});

describe("the pod key", () => {
  it("tells the pod owner when one is made, by whoever makes it", async () => {
    const res = await apiKeysRouter
      .createCaller({ db: h.db, authenticated: true, userId: ADMIN } as never)
      .createSystemKey({
        keyName: "Nightly export",
        scope: ["hub-protocol.read"],
      } as never);
    expect(h.notices).toEqual([
      {
        type: "security.pod_key_created",
        userId: OWNER,
        sourceType: "system",
        sourceId: res.id,
        data: { keyName: "Nightly export" },
      },
    ]);
  });

  it("tells the owner again when one is rotated", async () => {
    const api = apiKeysRouter.createCaller({
      db: h.db,
      authenticated: true,
      userId: ADMIN,
    } as never);
    const made = await api.createSystemKey({
      keyName: "Sync job",
      scope: ["hub-protocol.read"],
    } as never);
    h.notices.length = 0;
    const next = await api.rotate({ keyId: made.id } as never);
    expect(h.notices).toEqual([
      {
        type: "security.pod_key_created",
        userId: OWNER,
        sourceType: "system",
        sourceId: next.id,
        data: { keyName: "Sync job" },
      },
    ]);
  });

  it("still syncs the agent roster", async () => {
    const sync = (keyType: string) => {
      const app = new OpenAPIHono();
      app.use("*", async (c, next) => {
        const vars = {
          userId: ADMIN,
          scopes: ["hub-protocol.write"],
          apiKeyId: "key-1",
          keyType,
          agentUserId: keyType === "system" ? undefined : "an-agent",
        };
        for (const [k, v] of Object.entries(vars))
          c.set(k as never, v as never);
        await next();
      });
      registerAgentsRoutes(app as never);
      return app.request("/agents/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ serviceId: "is-1", agents: [] }),
      });
    };
    expect((await sync("hub_inbound")).status).toBe(403);
    expect((await sync("system")).status).toBe(200);
  });
});
