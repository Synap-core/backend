/**
 * A change for the whole pod is approved by a pod admin: each kind of
 * `pod-wide-change.ts`, asked for by a member, in no space and in the space
 * they own, at the doors a person approves with and where it is applied.
 *
 * Real: the tables, the general filing door, the approve and batch doors, the
 * review ladder, the executors. Stood in for: the push to the AI service, the
 * capability reconcile (its own suite) and the presence proof.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** Who had the capability updated. */
    updatedBy: [] as string[],
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle
        // (atomicity is not under test).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    // The gate's reads inside @synap/database import `db` from its client
    // module, not from the package entry: route that onto the same PGlite.
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        // The event store reads through the raw client, not through Drizzle.
        sql: {
          unsafe: async (text: string, params: unknown[] = []) =>
            (await state.client!.query(text, params)).rows,
        },
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // A door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

vi.mock("../../services/presence/mode.js", async () =>
  (
    await import("../../services/presence/__tests__/mode-double.js")
  ).presenceModeDouble()
);
vi.mock("../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: vi.fn(async () => undefined),
}));
vi.mock("../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));

vi.mock("../../utils/push-providers-to-is.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  pushProvidersToIS: vi.fn(async () => undefined),
}));
vi.mock(
  "../../services/package-updates/standing.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    listInstalledPackages: async () => [
      { slug: "gmail", kind: "capability", hasUpdate: true },
    ],
  })
);
vi.mock(
  "../../services/package-updates/apply-whole.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    assertUpdateStillWaits: () => undefined,
    applyWholeUpdateAsPerson: async (userId: string) => {
      h.updatedBy.push(userId);
      return { status: "applied", receipt: null };
    },
  })
);

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { ORDINARY_DOORS } from "../../services/proposals/ordinary-approval.js";
import {
  POD_WIDE_KINDS,
  changesTheWholePod,
} from "../../services/proposals/pod-wide-change.js";
import type { HubHono, HubVariables } from "../hub-protocol/rest/_shared.js";
import { registerProposalsRoutes } from "../hub-protocol/rest/proposals.js";
import { proposalsRouter } from "../proposals.js";
import { proposalExecRegistry } from "./execution-registry.js";

const [ADMIN, MEMBER, OTHER, SPACE, POD_ADMIN_SPACE, TEMPLATE] = Array.from(
  { length: 6 },
  () => randomUUID()
) as [string, string, string, string, string, string];

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [ADMIN, MEMBER, OTHER])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  for (const [id, slug, owner] of [
    [SPACE, null, MEMBER],
    [POD_ADMIN_SPACE, "pod-admin", ADMIN],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings)
       values ($1, 'Space', $2, $3, '{}'::jsonb)`,
      [id, owner, slug]
    );
  for (const [space, user, role] of [
    [POD_ADMIN_SPACE, ADMIN, "owner"],
    [SPACE, MEMBER, "owner"],
    [SPACE, OTHER, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), space, user, role]
    );
}, 120_000);

beforeEach(async () => {
  h.updatedBy.length = 0;
  await h.client!.exec(
    `delete from proposals; delete from ai_providers; delete from ai_provider_credentials; delete from agent_templates;`
  );
  await q(
    `insert into ai_providers (id, provider_id, name, base_url, api_key_env_var, encrypted_api_key, enabled, priority, tags, models, metadata)
     values ($1, 'main', 'Main', 'https://main.test/v1', 'MAIN_KEY', 'sealed', true, 1, '[]', '[]', '{}')`,
    [randomUUID()]
  );
  await q(
    `insert into agent_templates (id, slug, name, harness, aliases, worker, tried, practices, tool_groups, metadata, wake, timeout_seconds)
     values ($1, 'hermes', 'Hermes', 'hermes', '[]', true, true, '{"skills":[]}', '[]', '{}', $2::jsonb, 60)`,
    [
      TEMPLATE,
      JSON.stringify({
        program: "hermes",
        args: ["chat", "-q", "{prompt}"],
        params: { prompt: { type: "text", required: true } },
      }),
    ]
  );
});

const PROVIDER = {
  providerId: "main",
  name: "Renamed",
  baseUrl: "https://other.test/v1",
  apiKeyEnvVar: "MAIN_KEY",
  keepExistingKey: true,
};
/** What each kind asks for, and what the pod shows once it is applied. */
const ASKED: Record<
  string,
  { targetId: string; data: Record<string, unknown>; applied: object }
> = {
  "aiProvider/create": {
    targetId: "second",
    data: { ...PROVIDER, providerId: "second" },
    applied: {
      providers: [
        "main https://main.test/v1 sealed",
        "second https://other.test/v1 -",
      ],
    },
  },
  "aiProvider/update": {
    targetId: "main",
    data: PROVIDER,
    applied: { providers: ["main https://other.test/v1 sealed"] },
  },
  "aiProvider/delete": {
    targetId: "main",
    data: { providerId: "main" },
    applied: { providers: [] },
  },
  "agentTemplate/update": {
    targetId: TEMPLATE,
    data: { data: { id: TEMPLATE, timeoutSeconds: 3600 } },
    applied: { timeout: 3600 },
  },
  "capability/capability.update": {
    targetId: randomUUID(),
    data: { slug: "gmail", toVersion: "h-2" },
    applied: { updatedBy: [ADMIN] },
  },
};
const KINDS = Object.keys(ASKED);

/** All of it that these kinds may change. */
const podState = async () => ({
  providers: (
    await q<{ v: string }>(
      `select provider_id || ' ' || base_url || ' ' || coalesce(encrypted_api_key, '-') as v
       from ai_providers order by provider_id`
    )
  ).map((r) => r.v),
  timeout: (
    await q<{ v: number }>(`select timeout_seconds as v from agent_templates`)
  )[0]?.v,
  updatedBy: [...h.updatedBy],
});
const statusOf = async (id: string) =>
  (
    await q<{ v: string }>(`select status as v from proposals where id = $1`, [
      id,
    ])
  )[0]?.v;

/** A request of the member's, waiting as their own door leaves it. */
async function waiting(
  kind: string,
  workspaceId: string | null,
  data = ASKED[kind]!.data
): Promise<string> {
  const id = randomUUID();
  const [targetType, ...type] = kind.split("/");
  await q(
    `insert into proposals (id, status, target_type, proposal_type, target_id, data, comments, revision_history, workspace_id, created_by, subject_user_id, created_at, updated_at)
     values ($1, 'pending', $2, $3, $4, $5::jsonb, '[]', '[]', $6, $7, $7, now(), now())`,
    [
      id,
      targetType,
      type.join("/"),
      ASKED[kind]!.targetId,
      JSON.stringify({ ...data, sourceId: MEMBER }),
      workspaceId,
      MEMBER,
    ]
  );
  return id;
}

const as = async (userId: string) =>
  proposalsRouter.createCaller({
    db: await h.init(),
    authenticated: true,
    userId,
    workspaceId: null,
  } as never);
const approve = async (userId: string, proposalId: string) =>
  (await as(userId)).approve({ proposalId });

/** The executor alone: a retry, or an approval that waited, comes in here. */
async function applyAlone(userId: string, id: string) {
  const [row] = await q<Record<string, unknown>>(
    `select * from proposals where id = $1`,
    [id]
  );
  const kind = `${row!.target_type}/${row!.proposal_type}`;
  return proposalExecRegistry.resolveExact(kind)!.execute({
    proposal: {
      id,
      targetType: row!.target_type,
      proposalType: row!.proposal_type,
      targetId: row!.target_id,
      workspaceId: row!.workspace_id,
      agentUserId: null,
      sourceMessageId: null,
      data: row!.data,
    },
    payload: null,
    userId,
    input: { proposalId: id },
    ctx: { authenticated: true, userId },
    deps: { reportProposalOutcome: vi.fn(), emitProposalReviewed: vi.fn() },
  } as never);
}

/** The general filing door, with a member's own key. */
async function file(body: Record<string, unknown>) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    c.set("userId", MEMBER);
    await next();
  });
  registerProposalsRoutes(app);
  const res = await app.request("/proposals", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as { id?: string } };
}

it("every kind of the list is asked for here", () => {
  expect([...KINDS].sort()).toEqual([...POD_WIDE_KINDS].sort());
});

describe.each(KINDS)("%s", (kind) => {
  describe.each([
    ["in no space", null],
    ["naming the space its maker owns", SPACE],
  ])("%s", (_where, space) => {
    it("stays as it is on its maker's yes", async () => {
      const before = await podState();
      const id = await waiting(kind, space);
      await expect(approve(MEMBER, id)).rejects.toThrow();
      expect(await podState()).toEqual(before);
      expect(await statusOf(id)).toBe("pending");
    });

    it("stays as it is in a batch of its maker's", async () => {
      const before = await podState();
      const id = await waiting(kind, space);
      await (
        await as(MEMBER)
      )
        .batchApprove({ proposalIds: [id] })
        .catch(() => undefined);
      expect(await podState()).toEqual(before);
      expect(await statusOf(id)).toBe("pending");
    });

    it("is refused where it is applied, too", async () => {
      const before = await podState();
      const id = await waiting(kind, space);
      await expect(applyAlone(MEMBER, id)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await podState()).toEqual(before);
    });

    it("happens on a pod admin's yes", async () => {
      const id = await waiting(kind, space);
      await approve(ADMIN, id);
      expect(await podState()).toMatchObject(ASKED[kind]!.applied);
      expect(await statusOf(id)).toBe("approved");
    });

    it("may be refused by its maker", async () => {
      const before = await podState();
      const id = await waiting(kind, space);
      await (await as(MEMBER)).reject({ proposalId: id });
      expect(await statusOf(id)).toBe("rejected");
      expect(await podState()).toEqual(before);
    });

    it("one's agent's may be refused, not approved", async () => {
      const agent = randomUUID();
      await q(
        `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, 'agent', $3)`,
        [agent, `${agent}@x.test`, MEMBER]
      );
      const id = await waiting(kind, space);
      await q(
        `update proposals set agent_user_id = $2, created_by = $2,
           data = data || jsonb_build_object('sourceId', $2::text) where id = $1`,
        [id, agent]
      );
      await expect(approve(MEMBER, id)).rejects.toThrow();
      expect(await statusOf(id)).toBe("pending");
      await (await as(MEMBER)).reject({ proposalId: id });
      expect(await statusOf(id)).toBe("rejected");
    });

    it("may be taken back by its maker", async () => {
      const id = await waiting(kind, space);
      await (await as(MEMBER)).withdraw({ proposalId: id });
      expect(await statusOf(id)).toBe("withdrawn");
    });
  });

  it("is not approved with a tap inside an app", () => {
    expect(ORDINARY_DOORS.has(kind)).toBe(false);
  });
});

it.each(KINDS)("%s is not filed at the general door", async (kind) => {
  const [targetType, proposalType] = kind.split("/");
  const { targetId, data } = ASKED[kind]!;
  const filed = await file({ targetType, proposalType, targetId, data });
  expect(filed.status).toBe(403);
  expect(await q(`select id from proposals`)).toEqual([]);
});

describe("a provider key of one person or one space", () => {
  type Scope = { workspaceId: string | null; userId: string };
  const remove = (scope: Scope) => ({
    credentialOverride: "remove",
    providerId: "main",
    ...scope,
  });
  const keys = async () =>
    (await q(`select id from ai_provider_credentials`)).length;
  const keep = (scope: Scope) =>
    q(
      `insert into ai_provider_credentials (id, provider_id, workspace_id, user_id, encrypted_api_key, enabled, priority, created_by)
       values ($1, 'main', $2, $3, 'sealed', true, 1, $4)`,
      [
        randomUUID(),
        scope.workspaceId,
        scope.workspaceId ? null : scope.userId,
        scope.userId,
      ]
    );

  it("one's own is one's own to approve", async () => {
    const scope = { workspaceId: null, userId: MEMBER };
    await keep(scope);
    const id = await waiting("aiProvider/delete", null, remove(scope));
    await approve(MEMBER, id);
    expect(await keys()).toBe(0);
  });

  it("another person's is not", async () => {
    const scope = { workspaceId: null, userId: OTHER };
    await keep(scope);
    const id = await waiting("aiProvider/delete", null, remove(scope));
    await expect(approve(MEMBER, id)).rejects.toThrow();
    expect(await keys()).toBe(1);
  });

  it("a space's is its managers', in no space or naming one", async () => {
    const scope = { workspaceId: SPACE, userId: OTHER };
    await keep(scope);
    const id = await waiting("aiProvider/delete", null, remove(scope));
    await expect(applyAlone(OTHER, id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await keys()).toBe(1);
    await applyAlone(MEMBER, id);
    expect(await keys()).toBe(0);
  });

  it.each([
    ["an unknown word", { credentialOverride: "yes" }],
    ["no person", { credentialOverride: "set", workspaceId: null }],
    [
      "a space that is none",
      { credentialOverride: "set", workspaceId: "here", userId: MEMBER },
    ],
  ])("%s does not make one: a pod admin's", async (_what, marks) => {
    const data = { ...PROVIDER, ...marks };
    expect(
      changesTheWholePod({
        targetType: "aiProvider",
        proposalType: "update",
        data,
      })
    ).toBe(true);
    const before = await podState();
    const id = await waiting("aiProvider/update", null, data);
    await expect(approve(MEMBER, id)).rejects.toThrow();
    await expect(applyAlone(MEMBER, id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await podState()).toEqual(before);
  });
});
