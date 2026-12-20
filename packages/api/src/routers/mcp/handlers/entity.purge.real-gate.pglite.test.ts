/**
 * Delete for good, by approval only (founder decision 3, 19 Dec 2026), through
 * the REAL gate and the REAL approval executor.
 *
 * Path: `synap_delete_entity {permanent: true}` → the real hub caller →
 * hub `entities.deleteEntity` → `entities.requestPurge` →
 * `checkPermissionOrPropose` (every rung, on PGlite with every table) → the
 * pending `entity/purge` proposal; then the `entity/purge` executor as the
 * approving person → `purgeEntityForGood` (the body of `adminDelete`). Only
 * delivery side effects (event log, job queue, realtime, audit) are stubbed.
 *
 * Rows, each ruling out a wrong outcome:
 *  - an agent's request is a PENDING proposal stamped with that agent, and the
 *    row is still there: rules out "the delete-for-good applied at once";
 *  - the pod is OPTIMISTIC (`@internal` auto) and the person has `auto` rules
 *    for every action and for `entity.purge` by name: still pending. Rules out
 *    a pod mode or a rule making it auto-apply;
 *  - an agent key on the AI preset (which holds no `entity.*.purge`) still
 *    files its request, never a refusal: rules out "I can't";
 *  - the person's own call (no agent) is filed too: rules out a person's
 *    credential (a PAT, an app sign-in) applying it outside the admin page;
 *  - the approval by a pod admin removes the row for good (no row, not a
 *    `deleted_at`), a record already in the trash included;
 *  - the approval by someone who is not a pod admin deletes nothing.
 *
 *  - the REST door (`POST /entities/:id/purge-request`, what the AI service
 *    calls) with an AGENT KEY through the REAL hub auth door
 *    (`hubAuthMiddleware`: the key's identity remap, its fence and its grant
 *    from a real `grants` row holding the AI preset): 202 and the shape the IS
 *    reads (`status: proposed`, `proposalId`, `reviewUrl`, `permanent`), the
 *    proposal stamped with the agent, nothing deleted; a TRASHED record the
 *    same, then approved and gone; the person's own call filed too; an
 *    unknown id is a JSON 404 with `code: NOT_FOUND` (an older pod answers a
 *    bare 404);
 *  - the agent key's request files NO access request: the proposal is the
 *    ask (rules out "allow this AI to purge", whose approval would put the
 *    purge into the key, the AI's one limit, for good);
 *  - a key pinned to space A asking for a record in space B: the same 404
 *    as an unknown id, nothing filed, the title never answered (rules out a
 *    filing that reads the record with the person's floor alone), while a
 *    record in A is filed.
 *
 * Also on this real gate: an OUTSIDE AI's write mode inside the Synap AI
 * turn it started (decision 4; `caller_agent` → `runWithTurnCallerAgent`).
 * Governance judges Synap AI there; a write that applies for Synap AI on its
 * own PROPOSES when the outside AI asks first (rules out "Synap AI's mode
 * alone decides"), still applies outside that turn, and applies when the
 * outside AI follows the pod default or only asks before edits.
 *
 * Stubbed on the REST rows: the key LOOKUP (`apiKeyService`, as
 * files-url.scoped-key.pglite.test.ts does) and the guest check; the grant,
 * the identity and the fence are real.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // ONE connection: run a transaction body on the same handle (as
        // entity.delete.real-gate.pglite.test.ts does).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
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
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../../utils/domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));
// The key lookup only: what the store answers for the agent's bearer.
const keyLookup = vi.hoisted(() => ({ record: null as null | object }));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: async () =>
      keyLookup.record
        ? { status: "valid", record: keyLookup.record }
        : { status: "not_found" },
    recordKeyUse: () => undefined,
    checkRateLimit: () => true,
  },
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { grantOfScope, runWithGrant, type KeyGrant } from "@synap/database";
import {
  AI_READ_PROPOSE_ROLE_ID,
  GRANT_PRESETS,
} from "@synap-core/types/grants";
import { POD_ADMIN_SYSTEM_SLUG } from "@synap-core/types/console";
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { registerEntitiesRoutes } from "../../hub-protocol/rest/entities.js";
import { hubAuthMiddleware } from "../../hub-protocol/_middleware/auth.js";
// Registers the grant read provider the database floors call (as the API does
// at load): a scoped grant then reads narrowed, not deny-all.
import "../../../access/grant-read.js";
import type { HubHono, HubVariables } from "../../hub-protocol/rest/_shared.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { entityHandlers } from "./entity.js";
import { createHubProtocolCaller, type McpToolContext } from "./shared.js";
import { previewPermissionDecision } from "../../../utils/permission-check.js";
import { runWithTurnCallerAgent } from "@synap/database";
import { applyAgentPosture } from "@synap/database/agent-governance";
import {
  proposalExecRegistry,
  type ProposalExecutorArgs,
} from "../../proposals/execution-registry.js";
import { registerEntityExecutors } from "../../proposals/executors/entity.js";

const OWNER = randomUUID();
const MEMBER = randomUUID();
const AGENT = randomUUID();
/** The agent's own key (an agent user's key, linked to its person). */
const AGENT_KEY_ID = randomUUID();
let NOTE_PROFILE = "";

/** The AI preset every new agent starts with (it holds no purge). */
const AI_PRESET: KeyGrant = grantOfScope({
  permissions: [
    ...GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!.grant
      .permissions,
  ],
});

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function seedNote(title: string, trashed = false): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, deleted_at)
     values ($1, $2, null, $3, 'note', $4, '{}'::jsonb, ${trashed ? "now()" : "null"})`,
    [id, OWNER, NOTE_PROFILE, title]
  );
  return id;
}
async function rowExists(id: string): Promise<boolean> {
  const { rows } = await q(`select id from entities where id = $1`, [id]);
  return rows.length === 1;
}
async function proposalRow(id: unknown) {
  const { rows } = await q<Record<string, unknown>>(
    `select id, status, agent_user_id, target_type, target_id, proposal_type, workspace_id, data
     from proposals where id = $1`,
    [id]
  );
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

/** The handler as the MCP adapter calls it, asking to delete for good. */
async function requestPurge(
  agentUserId: string | undefined,
  entityId: string,
  grant?: KeyGrant
) {
  const scopes = ["mcp.read", "mcp.write"];
  const run = async () => {
    const lensCaller = await createHubProtocolCaller(
      OWNER,
      scopes,
      agentUserId
    );
    return entityHandlers.synap_delete_entity!({
      toolName: "synap_delete_entity",
      args: { entityId, reasoning: "The person asked", permanent: true },
      userId: OWNER,
      agentUserId,
      apiKeyScopes: scopes,
      lensCaller,
      caller: lensCaller,
    } as unknown as McpToolContext);
  };
  const result = await (grant ? runWithGrant(grant, run) : run());
  const text = (result.content as Array<{ text?: string }>)
    .map((c) => c.text ?? "")
    .join("");
  expect(result.isError, text).not.toBe(true);
  return JSON.parse(text) as Record<string, unknown>;
}

/** The REST door for the person's own session (what the auth door leaves). */
async function restPurge(entityId: string, body: Record<string, unknown> = {}) {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("*", async (c, next) => {
    c.set("userId", OWNER);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  registerEntitiesRoutes(hub);
  const res = await hub.request(`/entities/${entityId}/purge-request`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    body: (await res.json().catch(() => ({}))) as Record<string, unknown>,
  };
}

/**
 * The REST door with the AGENT'S KEY, through the real hub auth door: the key
 * is an agent user's, linked to OWNER, its grant a real `grants` row holding
 * the AI preset (no `entity.*.purge`).
 */
async function restPurgeWithAgentKey(
  entityId: string,
  body: Record<string, unknown> = {},
  keyId: string = AGENT_KEY_ID
) {
  keyLookup.record = {
    id: keyId,
    userId: AGENT,
    linkedUserId: OWNER,
    parentKeyId: null,
    scope: ["hub-protocol.read", "hub-protocol.write"],
    keyType: "hub_inbound",
    workspaceId: null,
    expiresAt: null,
  };
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  registerEntitiesRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  const res = await root.request(
    `/api/hub/entities/${entityId}/purge-request`,
    {
      method: "POST",
      headers: {
        authorization: "Bearer synap_agent_key",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );
  return {
    status: res.status,
    body: (await res.json().catch(() => ({}))) as Record<string, unknown>,
  };
}

function approve(row: Record<string, unknown>, asUser: string) {
  const ex = proposalExecRegistry.resolveExact("entity/purge")!;
  expect(ex, "the entity/purge executor is registered").toBeTruthy();
  return ex.execute({
    proposal: {
      id: row.id,
      targetType: row.target_type,
      targetId: row.target_id,
      proposalType: row.proposal_type,
      workspaceId: row.workspace_id ?? null,
      agentUserId: row.agent_user_id,
      sessionId: null,
      projectId: null,
      sourceMessageId: null,
      data: row.data,
    },
    payload: row.data,
    userId: asUser,
    input: { proposalId: row.id },
    ctx: {},
    deps: {
      reportProposalOutcome: () => {},
      emitProposalReviewed: () => {},
    },
  } as unknown as ProposalExecutorArgs);
}

/** Asserts a pending `entity/purge` proposal for `id`, and the row untouched. */
async function expectPendingPurge(
  payload: Record<string, unknown>,
  id: string,
  agent: string | null
) {
  expect(payload).toMatchObject({
    entityId: id,
    status: "proposed",
    permanent: true,
  });
  expect(payload.landed).toMatch(/no undo/);
  const row = await proposalRow(payload.proposalId);
  expect(row).toMatchObject({
    status: "pending",
    agent_user_id: agent,
    target_type: "entity",
    target_id: id,
    proposal_type: "purge",
  });
  expect(await rowExists(id)).toBe(true);
  return row;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The refusal record and the one open request per key are upserts on these
  // unique indexes (the DDL above emits none): without them a filing fails
  // quietly and "no access request" would pass for the wrong reason.
  await h.client!.exec(
    `create unique index if not exists access_requests_open_key_uidx
       on access_requests (api_key_id) where status = 'open';
     create unique index if not exists access_refusals_key_set_uidx
       on access_refusals (api_key_id, permissions_key);`
  );
  await q(
    `insert into users (id, email, user_type) values ($1, 'owner@x.test', 'human'), ($2, 'member@x.test', 'human')`,
    [OWNER, MEMBER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, 'agent@x.test', 'agent', $2, 'claude-code')`,
    [AGENT, OWNER]
  );
  const { rows } = await q<{ id: string }>(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values (gen_random_uuid(),'note','Note','kind','system','pod',null,true,'{}'::jsonb) returning id`
  );
  NOTE_PROFILE = rows[0]!.id;
  // OWNER is the pod admin (owner of the pod-admin space); MEMBER is not.
  const { rows: ws } = await q<{ id: string }>(
    `insert into workspaces (id, name, owner_id, system_slug) values (gen_random_uuid(), 'Pod Admin', $1, $2) returning id`,
    [OWNER, POD_ADMIN_SYSTEM_SLUG]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
    [ws[0]!.id, OWNER]
  );
  // The agent's key, linked to its person (`resolveActorId` reads it), and
  // its grant: the AI preset, a real row the auth door reads.
  await q(
    `insert into api_keys (id, user_id, linked_user_id, is_active, key_type) values ($1, $2, $3, true, 'hub_inbound')`,
    [AGENT_KEY_ID, AGENT, OWNER]
  );
  await q(
    `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
     values (gen_random_uuid(), $1, $2, $3, $4::text[], null, $3)`,
    [
      AGENT_KEY_ID,
      AGENT,
      OWNER,
      `{${AI_PRESET.scopes[0]!.permissions.join(",")}}`,
    ]
  );
  registerEntityExecutors();
}, 120_000);

describe("delete for good: an AI asks, the person approves (decision 3)", () => {
  it("an agent's request is a pending entity/purge proposal stamped with that agent; nothing is deleted", async () => {
    const id = await seedNote("Old draft");
    const payload = await requestPurge(AGENT, id);
    await expectPendingPurge(payload, id, AGENT);
  });

  it("an optimistic pod and `auto` rules (every action, and entity.purge by name) cannot make it apply", async () => {
    await q(
      `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
       values (gen_random_uuid(), 'any', 'pod', 'action', '@internal', 'auto', 'system:pod-governance-default'),
              (gen_random_uuid(), 'any', 'pod', 'action', '*', 'auto', 'test'),
              (gen_random_uuid(), 'any', 'pod', 'action', 'entity.purge', 'auto', 'test')`
    );
    try {
      const id = await seedNote("Under an optimistic pod");
      const payload = await requestPurge(AGENT, id);
      await expectPendingPurge(payload, id, AGENT);
    } finally {
      await q(`delete from governance_rules`);
    }
  });

  it("an agent key on the AI preset (no entity.*.purge) files its request instead of being refused", async () => {
    expect(
      AI_PRESET.scopes[0]!.permissions.some((p) => p.includes("purge"))
    ).toBe(false);
    const id = await seedNote("Asked by a preset key");
    const payload = await requestPurge(AGENT, id, AI_PRESET);
    await expectPendingPurge(payload, id, AGENT);
  });

  it("the person's own call (no agent) is filed for review too, never applied", async () => {
    const id = await seedNote("The person's own record");
    const payload = await requestPurge(undefined, id);
    await expectPendingPurge(payload, id, null);
  });

  it("a pod admin's approval deletes the row for good (no row left), a trashed record included", async () => {
    const id = await seedNote("Already in the trash", true);
    const row = await expectPendingPurge(
      await requestPurge(AGENT, id),
      id,
      AGENT
    );

    await approve(row, OWNER);

    expect(await rowExists(id)).toBe(false);
    expect((await proposalRow(row.id)).status).toBe("approved");
  });

  it("an approval by someone who is not a pod admin deletes nothing", async () => {
    const id = await seedNote("Kept");
    const row = await expectPendingPurge(
      await requestPurge(AGENT, id),
      id,
      AGENT
    );

    await expect(approve(row, MEMBER)).rejects.toThrow(/pod admin/);

    expect(await rowExists(id)).toBe(true);
    expect((await proposalRow(row.id)).status).toBe("pending");
  });

  it("REST, an agent key on the AI preset: 202 with the shape the AI service reads, stamped with the agent; nothing deleted", async () => {
    const id = await seedNote("Asked by an outside AI over REST");
    const r = await restPurgeWithAgentKey(id, {
      reasoning: "The person asked to delete it for good",
    });
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({
      status: "proposed",
      proposalType: "purge",
      permanent: true,
      summary: 'Delete "Asked by an outside AI over REST" for good',
    });
    expect(typeof r.body.proposalId).toBe("string");
    expect(r.body.reviewUrl).toEqual(
      expect.stringContaining(String(r.body.proposalId))
    );
    const row = await proposalRow(r.body.proposalId);
    expect(row).toMatchObject({
      status: "pending",
      agent_user_id: AGENT,
      target_type: "entity",
      target_id: id,
      proposal_type: "purge",
    });
    expect(await rowExists(id)).toBe(true);
  });

  it("REST, an agent key on a record already in the trash: filed, and the approval removes it for good", async () => {
    const id = await seedNote("In the trash, asked over REST", true);
    const r = await restPurgeWithAgentKey(id);
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ status: "proposed", permanent: true });
    const row = await proposalRow(r.body.proposalId);
    expect(row).toMatchObject({
      status: "pending",
      agent_user_id: AGENT,
      proposal_type: "purge",
    });
    expect(await rowExists(id)).toBe(true);

    await approve(row, OWNER);

    expect(await rowExists(id)).toBe(false);
  });

  it("REST, the person's own call: the same pending request; nothing deleted", async () => {
    const id = await seedNote("Asked over REST");
    const r = await restPurge(id, { reasoning: "The person asked" });
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ status: "proposed", permanent: true });
    const row = await proposalRow(r.body.proposalId);
    expect(row).toMatchObject({
      status: "pending",
      target_type: "entity",
      target_id: id,
      proposal_type: "purge",
    });
    expect(await rowExists(id)).toBe(true);
  });

  it("REST: an unknown id is a JSON 404 with code NOT_FOUND", async () => {
    const r = await restPurge(randomUUID());
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("a purge request never widens the key, and never reads past its places (C3, C4)", () => {
  it("REST, an agent key's request files NO access request: the proposal is the ask", async () => {
    const id = await seedNote("Asked, the key never widened");
    const r = await restPurgeWithAgentKey(id);
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ status: "proposed", permanent: true });
    const { rows } = await q<{ permissions: string[] }>(
      `select permissions from access_requests where api_key_id = $1`,
      [AGENT_KEY_ID]
    );
    expect(
      rows.flatMap((row) => row.permissions).filter((p) => p.includes("purge"))
    ).toEqual([]);
  });

  it("a key pinned to space A: a record in space B is the same 404 as an unknown id, nothing filed, no title; a record in A is filed", async () => {
    const PINNED_KEY_ID = randomUUID();
    const { rows: spaces } = await q<{ id: string }>(
      `insert into workspaces (id, name, owner_id) values (gen_random_uuid(), 'Space A', $1), (gen_random_uuid(), 'Space B', $1) returning id`,
      [OWNER]
    );
    const [A, B] = [spaces[0]!.id, spaces[1]!.id];
    for (const ws of [A, B])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
        [ws, OWNER]
      );
    await q(
      `insert into api_keys (id, user_id, linked_user_id, is_active, key_type) values ($1, $2, $3, true, 'hub_inbound')`,
      [PINNED_KEY_ID, AGENT, OWNER]
    );
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
       values (gen_random_uuid(), $1, $2, $3, $4::text[], $5, $3)`,
      [
        PINNED_KEY_ID,
        AGENT,
        OWNER,
        `{${AI_PRESET.scopes[0]!.permissions.join(",")}}`,
        `{${A}}`,
      ]
    );
    const seedIn = async (ws: string, title: string) => {
      const id = randomUUID();
      await q(
        `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
         values ($1, $2, $3, $4, 'note', $5, '{}'::jsonb)`,
        [id, OWNER, ws, NOTE_PROFILE, title]
      );
      return id;
    };
    const inB = await seedIn(B, "Secret plan in space B");
    const inA = await seedIn(A, "Draft in space A");

    const outside = await restPurgeWithAgentKey(inB, {}, PINNED_KEY_ID);
    expect(outside.status).toBe(404);
    expect(outside.body).toMatchObject({ code: "NOT_FOUND" });
    expect(JSON.stringify(outside.body)).not.toContain("Secret plan");
    const { rows: filed } = await q(
      `select id from proposals where target_id = $1`,
      [inB]
    );
    expect(filed).toHaveLength(0);
    expect(await rowExists(inB)).toBe(true);

    const inside = await restPurgeWithAgentKey(inA, {}, PINNED_KEY_ID);
    expect(inside.status).toBe(202);
    expect(inside.body).toMatchObject({ status: "proposed", permanent: true });
  });
});

describe("an outside AI's write mode inside the Synap AI turn it started (decision 4)", () => {
  const SYNAP_AI = randomUUID();
  const OUTSIDE = randomUUID();
  /** Synap AI creating a record, as a turn's write reaches the gate. */
  const createNote = () =>
    previewPermissionDecision({
      userId: OWNER,
      agentUserId: SYNAP_AI,
      subjectType: "entity",
      action: "create",
      workspaceId: null,
      data: { profileSlug: "note", title: "Written in the turn" },
    });
  const inTurnOf = <T>(agentUserId: string, fn: () => Promise<T>) =>
    runWithTurnCallerAgent(agentUserId, fn);

  beforeAll(async () => {
    await q(
      `insert into users (id, email, user_type, created_by_user_id, agent_type)
       values ($1, 'synap-ai@x.test', 'agent', $3, 'synap'), ($2, 'outside@x.test', 'agent', $3, 'claude-code')`,
      [SYNAP_AI, OUTSIDE, OWNER]
    );
    // The pod lets an AI's creates act (the pod default, and every action).
    await q(
      `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
       values (gen_random_uuid(), 'any', 'pod', 'action', '@reversible', 'auto', 'system:pod-governance-default'),
              (gen_random_uuid(), 'any', 'pod', 'action', '*', 'auto', 'test')`
    );
  });

  it("baseline: Synap AI's create applies, in a turn of an outside AI on the pod default too", async () => {
    expect(await createNote()).toEqual({ decision: "execute" });
    expect(await inTurnOf(OUTSIDE, createNote)).toEqual({
      decision: "execute",
    });
  });

  it("an Ask-first outside AI: the same create in its turn PROPOSES; outside its turn it still applies", async () => {
    const db = await h.init();
    await applyAgentPosture({
      db: db as never,
      agentUserId: OUTSIDE,
      posture: "ask-first",
      createdBy: OWNER,
    });
    expect(await inTurnOf(OUTSIDE, createNote)).toEqual({
      decision: "propose",
    });
    expect(await createNote()).toEqual({ decision: "execute" });
  });

  it("a Creates-only outside AI: its turn's create applies (only edits ask)", async () => {
    const db = await h.init();
    await applyAgentPosture({
      db: db as never,
      agentUserId: OUTSIDE,
      posture: "create-with-undo",
      createdBy: OWNER,
    });
    expect(await inTurnOf(OUTSIDE, createNote)).toEqual({
      decision: "execute",
    });
  });
});
