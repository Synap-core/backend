/**
 * TRIPWIRE — no tRPC or Hub REST answer about a webhook subscription carries
 * its `secret` or the vault reference of an inbound source's secret
 * (`secretRef`, 0562), except the create and replace answers, which carry the
 * NEW secret once, at their top level, beside the row and never in it.
 *
 * HOW (behavioural, the set derived):
 *  - tRPC: every procedure of `webhooksRouter` (`_def.procedures`, so a new
 *    one joins by existing and fails until it is classified below) is CALLED
 *    against PGlite holding an outbound and an inbound row that BOTH carry a
 *    sentinel `secret` and a sentinel `secret_ref`. The builders are mocked to
 *    pass (`../trpc.js`): this guard is about what a door RETURNS; who may
 *    call it is `webhooks.inbound-doors.test.ts` and the presence tripwires.
 *  - Hub REST: every route `registerWebhooksRoutes` registers (`app.routes`)
 *    is requested the same way.
 *  - An answer fails when it holds a sentinel, any `vault://` value, a
 *    `secretRef` key anywhere, or a `secret` key anywhere but the top level
 *    of an allowed (create / replace) answer.
 *
 * NON-VACUITY: every call succeeds (a throw would pass the scan); the list
 * doors return the seeded rows (so the rows did flow through a projection);
 * and the detector flags literal samples of each leak it hunts.
 *
 * NOT COVERED (stated): a door outside these two files that returns a
 * subscription row (none today: `list-sources.ts`, `inbound-source.ts` and
 * `move-to-space.ts` select named columns that exclude both); an error
 * message that quotes a row (none of these doors builds one from a row).
 */
import { beforeEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => {
  // create / replace an inbound source keeps its secret in the vault.
  process.env.VAULT_SERVER_KEY = "12".repeat(32);
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
  };
});

const OWNER = "person-owner";
const WS = "00000000-0000-4000-8000-0000000000e1";

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});
vi.mock("../trpc.js", async (importOriginal) => {
  // Only the builders `webhooks.ts` uses pass; every other export is real
  // (the Hub REST graph imports many).
  const actual = await importOriginal<Record<string, unknown>>();
  const { t } = await import("../init-trpc.js");
  const pass = t.procedure.use(({ ctx, next }) =>
    next({
      ctx: { ...ctx, userId: OWNER, workspaceId: WS, workspaceRole: "owner" },
    })
  );
  return {
    ...actual,
    protectedProcedure: pass,
    workspaceProcedure: pass,
    podAdminProcedure: pass,
    credentialProcedure: pass,
    requireFreshAuthentication: t.middleware(({ next }) => next()),
  };
});
vi.mock("../services/app-agent-floor.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  podAppWebhookOrigin: async () => null,
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import { pgliteSchemaDdl } from "../__tests__/pglite-ddl.js";
import { webhooksRouter } from "./webhooks.js";
import { registerWebhooksRoutes } from "./hub-protocol/rest/webhooks.js";
import type { HubHono, HubVariables } from "./hub-protocol/rest/_shared.js";
import type { Context } from "../types/context.js";

const OUT = "00000000-0000-4000-8000-0000000000f1";
const IN = "00000000-0000-4000-8000-0000000000f2";
const SENTINELS = [
  "sentinel-outbound-secret",
  "sentinel-inbound-secret",
  "vault://00000000-0000-4000-8000-00000000aaa1",
  "vault://00000000-0000-4000-8000-00000000aaa2",
];

beforeAll(async () => {
  await h.client!.exec(
    pgliteSchemaDdl([
      schema.webhookSubscriptions,
      schema.webhookDeliveries,
      schema.inboundDeliveries,
      schema.secrets,
      schema.automations,
      // The person's role in the space is read through these.
      schema.workspaceMembers,
      schema.users,
      schema.apiKeys,
    ])
  );
  await h.client!.query(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
    [WS, OWNER]
  );
});

beforeEach(async () => {
  await h.client!.exec(
    `delete from inbound_deliveries; delete from webhook_subscriptions; delete from secrets;`
  );
  // Both rows carry BOTH columns (no CHECK here): whichever a door projects,
  // a leak shows.
  for (const [id, direction, url, secret, ref] of [
    [OUT, "outbound", "https://hook.example/x", SENTINELS[0], SENTINELS[2]],
    [IN, "inbound", null, SENTINELS[1], SENTINELS[3]],
  ] as const) {
    await h.client!.query(
      `insert into webhook_subscriptions
         (id, user_id, workspace_id, direction, name, url, event_types, secret, secret_ref, active)
       values ($1, $2, $3, $4, $5, $6, '{a}', $7, $8, true)`,
      // `id` (uuid) and `name` (text) are two params: PGlite refuses one
      // param deduced as two types ("inconsistent types deduced").
      [id, OWNER, WS, direction, `source ${direction}`, url, secret, ref]
    );
  }
  // One delivery the inbound source received, carrying a sentinel in its
  // payload: adminListInboundDeliveries answers a real row, not an empty
  // list, and leaks if it ever projects the payload.
  await h.client!.query(
    `insert into inbound_deliveries
       (subscription_id, user_id, workspace_id, delivery_id, event, payload)
     values ($1, $2, $3, 'd-1', 'push', $4::jsonb)`,
    [IN, OWNER, WS, JSON.stringify({ token: SENTINELS[1] })]
  );
});

/** Every leak in an answer; `once`: a create/replace answer's top-level `secret` is allowed. */
function leaks(answer: unknown, once = false): string[] {
  const hits: string[] = [];
  const walk = (v: unknown, path: string, top: boolean) => {
    if (typeof v === "string") {
      if (SENTINELS.some((s) => v.includes(s))) hits.push(`${path}: sentinel`);
      else if (v.startsWith("vault://")) hits.push(`${path}: vault reference`);
      return;
    }
    if (!v || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v)) {
      if (k === "secretRef" || k === "secret_ref") hits.push(`${path}.${k}`);
      if (k === "secret" && !(once && top)) hits.push(`${path}.${k}`);
      walk(x, `${path}.${k}`, false);
    }
  };
  walk(answer, "$", true);
  return hits;
}

const caller = webhooksRouter.createCaller({
  authenticated: true,
  userId: OWNER,
  workspaceId: WS,
} as unknown as Context);

/**
 * Every procedure, classified. `once`: a create / replace answer (its new
 * secret at the top level is the point). `lists`: the seeded row ids it must
 * return (non-vacuity).
 */
const PROCEDURES: Record<
  string,
  { input?: unknown; once?: true; lists?: string[] }
> = {
  create: {
    input: { name: "n", url: "https://hook.example/y", eventTypes: ["a"] },
    once: true,
  },
  list: { lists: [OUT] },
  update: { input: { id: IN, name: "renamed" } },
  delete: { input: { id: IN } },
  listForWorkspace: { lists: [OUT] },
  createForWorkspace: {
    input: { name: "n", url: "https://hook.example/y", eventTypes: ["a"] },
    once: true,
  },
  deleteForWorkspace: { input: { id: IN } },
  toggleForWorkspace: { input: { id: IN, active: false } },
  adminListForWorkspace: { input: { workspaceId: WS }, lists: [OUT] },
  adminCreateForWorkspace: {
    input: { workspaceId: WS, url: "https://hook.example/y", events: ["a"] },
    once: true,
  },
  adminDeleteForWorkspace: { input: { id: IN, workspaceId: WS } },
  adminToggleForWorkspace: {
    input: { id: IN, workspaceId: WS, active: false },
  },
  adminListInboundSources: { input: { workspaceId: WS }, lists: [IN] },
  adminListInboundDeliveries: { input: { id: IN, workspaceId: WS } },
  adminCreateInboundSource: {
    input: { workspaceId: WS, name: "New source" },
    once: true,
  },
  adminRotateInboundSourceSecret: {
    input: { id: IN, workspaceId: WS },
    once: true,
  },
  adminSetInboundSourceService: {
    input: { id: IN, workspaceId: WS, service: "github" },
  },
  deliveriesForSubscription: { input: { subscriptionId: IN } },
  deliveries: { input: { subscriptionId: OUT } },
};

const ids = (answer: unknown) =>
  (answer as Array<{ id: string }>).map((r) => r.id);

describe("no webhook door answers with a secret or its vault reference", () => {
  it("the detector sees each leak it hunts (positive control)", () => {
    expect(leaks({ id: "x", secret: "s" })).toEqual(["$.secret"]);
    expect(leaks([{ secretRef: null }])).toEqual(["$.0.secretRef"]);
    expect(leaks({ subscription: { secret: "s" }, secret: "s" }, true)).toEqual(
      ["$.subscription.secret"]
    );
    expect(leaks({ note: SENTINELS[1] })).toEqual(["$.note: sentinel"]);
    expect(leaks({ ref: "vault://abc" })).toEqual(["$.ref: vault reference"]);
    expect(leaks({ secret: "new", subscription: { id: "x" } }, true)).toEqual(
      []
    );
  });

  it("every tRPC procedure of the router is classified (derived set)", () => {
    expect(Object.keys(webhooksRouter._def.procedures).sort()).toEqual(
      Object.keys(PROCEDURES).sort()
    );
  });

  it.each(Object.entries(PROCEDURES))(
    "tRPC %s",
    async (name, { input, once, lists }) => {
      const answer = await (
        caller as unknown as Record<string, (i: unknown) => Promise<unknown>>
      )[name]!(input);
      expect(leaks(answer, once)).toEqual([]);
      if (once) expect(answer).toHaveProperty("secret");
      if (lists) expect(ids(answer)).toEqual(expect.arrayContaining(lists));
    }
  );

  describe("Hub REST", () => {
    const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    hub.use("/*", async (c, next) => {
      c.set("userId", OWNER);
      c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
      await next();
    });
    registerWebhooksRoutes(hub);
    const ROUTES: Record<
      string,
      { path: string; body?: unknown; once?: true; lists?: string[] }
    > = {
      "POST /webhooks": {
        path: "/webhooks",
        body: { url: "https://hook.example/y", eventTypes: ["a"] },
        once: true,
      },
      "GET /webhooks": { path: "/webhooks", lists: [OUT] },
      "DELETE /webhooks/:id": { path: `/webhooks/${IN}` },
    };

    it("every route it registers is classified (derived set)", () => {
      const registered = hub.routes
        .filter((r) => r.method !== "ALL")
        .map((r) => `${r.method} ${r.path}`);
      expect([...new Set(registered)].sort()).toEqual(
        Object.keys(ROUTES).sort()
      );
    });

    it.each(Object.entries(ROUTES))(
      "%s",
      async (route, { path, body, once, lists }) => {
        const res = await hub.request(path, {
          method: route.split(" ")[0],
          ...(body
            ? {
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
              }
            : {}),
        });
        expect(res.status).toBeLessThan(300);
        const answer = await res.json();
        expect(leaks(answer, once)).toEqual([]);
        if (once) expect(answer).toHaveProperty("secret");
        if (lists) expect(ids(answer)).toEqual(expect.arrayContaining(lists));
      }
    );
  });
});
