/**
 * Founder decision 2 — an APP's writes are governed like an agent's: a grant
 * permits, it never auto-approves.
 *
 * Driven through the REAL chain on PGlite: `ensureAppAgent` (the app's own
 * agent user + the `ask-first` posture, THE posture writer) → a key held by
 * that agent and linked to the owner → `resolveKeyIdentity` (every key-auth
 * door) → `runWithGrant` + `checkPermissionOrPropose` (the write gate and the
 * ONE agent ladder).
 *
 * The pod default "reversible writes act" (`@reversible`, principal any) is
 * SEEDED on purpose: it is the input on which "governed like an agent" and
 * "governed like a plain new agent" disagree. A plain agent of the same owner
 * auto-executes a person create under it; the app's agent must propose.
 *
 * Rows that rule out a wrong rule:
 *  - inside reach ⇒ PROPOSED, stamped with the app (`proposals.app_id`);
 *  - outside reach ⇒ refused by the grant, no proposal;
 *  - the owner's own write ⇒ granted, untouched by any of this;
 *  - a plain agent (no posture) ⇒ executes — proves the seeded default bites;
 *  - a key minted BEFORE 0313 (held by the human) is adopted onto the app's
 *    agent the first time it authenticates, with the SAME key id, and its
 *    cross-product grant is replaced by one scope per approved workspace;
 *  - an app key that cannot be adopted (revoked app) is REFUSED, never
 *    resolved as the human.
 */

import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  /** The apply a lab pod runs at filing (`completeProposalApproval`), recorded. */
  completed: [] as Array<Record<string, any>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  // The key row lands in PGlite like any other; the real repository also
  // emits through the postgres-js `sql` client, which this harness has not.
  class PgliteApiKeyRepository {
    static hashKey = async () => "hash";
    // The mint's own transaction: PGlite has one connection.
    constructor(private readonly tx: unknown) {}
    async create(input: Record<string, unknown>) {
      const [row] = await (this.tx as any)
        .insert(schema.apiKeys)
        .values({
          keyName: input.keyName,
          keyPrefix: input.keyPrefix,
          keyHash: "hash",
          scope: input.scope,
          userId: input.userId,
          linkedUserId: input.linkedUserId ?? null,
          keyType: input.keyType,
          isActive: true,
        })
        .returning();
      return row;
    }
  }
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    ApiKeyRepository: PgliteApiKeyRepository,
  };
});

vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/events")>()),
  dispatchOwed: async () => 0,
}));
// The lab pod's apply-at-filing is spied; nothing else here reaches it.
vi.mock("../routers/proposals/apply-approval.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    completeProposalApproval: async (args: Record<string, any>) => {
      h.completed.push(args);
      return { success: true };
    },
  };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));
// The filing door's insert runs on the postgres-js client this harness has not;
// the row it files (the payload under test) lands in PGlite unchanged.
vi.mock("../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  return {
    ...actual,
    createPendingProposal: async (input: Record<string, unknown>) => {
      const [row] = await (h.db as any)
        .insert(schema.proposals)
        .values({
          targetType: input.targetType,
          targetId: input.targetId,
          proposalType: input.proposalType,
          workspaceId: input.workspaceId ?? null,
          status: "pending",
          data: input.data,
          createdBy: input.createdBy,
        })
        .returning();
      return row;
    },
  };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { AppRepository, runWithGrant, type KeyGrant } from "@synap/database";
import { REVERSIBLE_CLASS_PATTERN } from "@synap/governance-policy";
import { mintPresencePass } from "./presence/pass.js";
import {
  checkPermissionOrPropose,
  previewPermissionDecision,
} from "../utils/permission-check.js";
import { resolveKeyIdentity } from "../access/key-identity.js";
import { attachGrantsOrRevoke } from "./key-grant.js";
import { appsRouter } from "../routers/apps.js";
import { registerAppExecutors } from "../routers/proposals/executors/app.js";
import { proposalExecRegistry } from "../routers/proposals/execution-registry.js";
import {
  adoptLegacyAppKeys,
  grantsForApprovedRequests,
  issueKey,
  requestAccess,
  revokeApp,
} from "./app-connect.js";
import { computeRevisedEnvelope } from "./proposals/proposals-service.js";

const OWNER = "human-owner";
const PLAIN_AGENT = randomUUID();
const SALES = randomUUID();
const FINANCE = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t)
      ? t.replace(/\(.*\)/, "")
      : t.endsWith("[]")
        ? t
        : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    // The columns the insert paths here leave to their database default.
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.default !== undefined && typeof c.default !== "object"
          ? ` default ${typeof c.default === "string" ? `'${c.default}'` : String(c.default)}`
          : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const APPROVED = [{ permission: "entity.person.create", workspaceId: SALES }];

async function mintAppKey(principal: string, linked: string | null) {
  const keyId = randomUUID();
  await q(
    `insert into api_keys (id, user_id, linked_user_id, is_active, key_type, key_name, key_prefix, key_hash, scope)
     values ($1, $2, $3, true, 'user_pat', 'synap.live (app)', 'synap_', 'h', '{}')`,
    [keyId, principal, linked]
  );
  return keyId;
}

let appAgent: string;
let publicId: string;
let issued: { apiKey: string; keyId: string };

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  await q(
    `insert into users (id, email, user_type) values ($1, 'owner@x', 'human')`,
    [OWNER]
  );
  // A plain agent of the same owner (no posture): the discriminating control.
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type, created_via, agent_metadata)
     values ($1, 'plain@x', 'agent', $2, 'claude-code', 'cli', '{"writesRequireProposal": true}'::jsonb)`,
    [PLAIN_AGENT, OWNER]
  );
  for (const ws of [SALES, FINANCE]) {
    await q(`insert into workspaces (id, name, owner_id) values ($1, $2, $3)`, [
      ws,
      ws === SALES ? "Sales" : "Finance",
      OWNER,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), ws, OWNER]
    );
  }
  // The plain agent holds the SAME reach the app's agent gets (editor, Sales).
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), SALES, PLAIN_AGENT]
  );
  // A pod-wide `person` kind — the create gate refuses an unknown kind first.
  await q(
    `insert into profiles (id, slug, scope, is_active, origin) values ($1, 'person', 'system', true, 'system')`,
    [randomUUID()]
  );
  // The pod default (migration 0282): agents act on reversible writes.
  await q(
    `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
     values ($1, 'any', 'pod', 'action', $2, 'auto', 'system:reversible-default')`,
    [randomUUID(), REVERSIBLE_CLASS_PATTERN]
  );

  const repo = new AppRepository(h.db as never);
  const app = await repo.register({ ownerUserId: OWNER, name: "synap.live" });
  await repo.setApprovedRequests(app.id, APPROVED);
  publicId = app.publicId;
  // THE door the CLI calls (`POST /apps/:id/key`): creates the app's agent,
  // gives it the approved reach, mints its key.
  issued = await issueKey({
    publicId,
    ownerUserId: OWNER,
    via: "cli",
    presence: mintPresencePass("apps.issueKey", OWNER, true),
  });
  appAgent = (await repo.getByPublicId(publicId))!.app.agentUserId!;
}, 120_000);

async function identityFor(keyId: string) {
  const row = (
    await q<{ user_id: string; linked_user_id: string | null }>(
      `select user_id, linked_user_id from api_keys where id = $1`,
      [keyId]
    )
  ).rows[0]!;
  return resolveKeyIdentity({
    id: keyId,
    userId: row.user_id,
    linkedUserId: row.linked_user_id,
  });
}

const createPerson = (
  workspaceId: string,
  as: { userId: string; agentUserId?: string },
  grant?: KeyGrant | null
) => {
  const call = () =>
    checkPermissionOrPropose({
      userId: as.userId,
      agentUserId: as.agentUserId,
      workspaceId,
      subjectType: "entity",
      action: "create",
      data: { profileSlug: "person", title: "Ada" },
    } as Parameters<typeof checkPermissionOrPropose>[0]);
  return grant ? runWithGrant(grant, call) : call();
};

describe("an app is governed like an agent (founder decision 2)", () => {
  it("the app has its OWN ask-first agent user, holding no space seat (it acts through its owner)", async () => {
    const members = (
      await q<{ workspace_id: string; role: string }>(
        `select workspace_id, role from workspace_members where user_id = $1`,
        [appAgent]
      )
    ).rows;
    expect(members).toEqual([]);
    const rules = (
      await q<{ verdict: string }>(
        `select verdict from governance_rules where agent_user_id = $1 and revoked_at is null`,
        [appAgent]
      )
    ).rows;
    expect(rules.length).toBeGreaterThan(0);
    expect(new Set(rules.map((r) => r.verdict))).toEqual(new Set(["propose"]));
    const [row] = (
      await q<{ agent_user_id: string; user_type: string; agent_type: string }>(
        `select a.agent_user_id, u.user_type, u.agent_type from apps a join users u on u.id = a.agent_user_id where a.public_id = $1`,
        [publicId]
      )
    ).rows;
    expect(row).toMatchObject({
      agent_user_id: appAgent,
      user_type: "agent",
      agent_type: publicId,
    });
  });

  it("the issued key resolves as the app's agent, acting for the owner", async () => {
    const id = await identityFor(issued.keyId);
    expect(id).toMatchObject({
      isAgent: true,
      agentUserId: appAgent,
      effectiveUserId: OWNER,
    });
    expect(id.grant?.clientId).toBe(publicId);

    // INSIDE reach ⇒ proposed, never executed. Read through the SAME door in
    // decision-only mode: this harness's database package writes a pending
    // proposal through its own postgres client, which PGlite cannot stand in
    // for. The proposal's "via <app>" stamp is `getRequestGrant().clientId`
    // (permission-check createProposal) — the grant asserted above.
    const inside = await runWithGrant(id.grant!, () =>
      previewPermissionDecision({
        userId: id.effectiveUserId,
        agentUserId: id.agentUserId,
        workspaceId: SALES,
        subjectType: "entity",
        action: "create",
        data: { profileSlug: "person", title: "Ada" },
      } as Parameters<typeof previewPermissionDecision>[0])
    );
    expect(inside).toEqual({ decision: "propose" });

    // OUTSIDE reach ⇒ refused by the grant, nothing proposed.
    const before = (await q(`select id from proposals`)).rows.length;
    const outside = await createPerson(
      FINANCE,
      { userId: id.effectiveUserId, agentUserId: id.agentUserId },
      id.grant
    );
    expect(outside).toMatchObject({ denied: true });
    expect((outside as { reason: string }).reason).toMatch(
      /grant does not allow/
    );
    expect((await q(`select id from proposals`)).rows.length).toBe(before);
  });

  it("CONTROL: a plain agent of the same owner executes under the pod default", async () => {
    const r = await createPerson(SALES, {
      userId: OWNER,
      agentUserId: PLAIN_AGENT,
    });
    expect(r).toMatchObject({ granted: true });
  });

  it("the owner's own write is untouched", async () => {
    expect(await createPerson(SALES, { userId: OWNER })).toMatchObject({
      granted: true,
    });
  });

  it("a key minted BEFORE 0313 (held by the human) is adopted onto the app's agent on first use", async () => {
    const keyId = await mintAppKey(OWNER, null);
    await attachGrantsOrRevoke({
      apiKeyId: keyId,
      principalUserId: OWNER,
      onBehalfOf: OWNER,
      grants: grantsForApprovedRequests(APPROVED),
      expiresAt: null,
      createdBy: OWNER,
      clientId: publicId,
    });
    // The stale shape a verification cache could still hand the door.
    const stale = { id: keyId, userId: OWNER, linkedUserId: null };
    for (let i = 0; i < 2; i++) {
      expect(await resolveKeyIdentity(stale)).toMatchObject({
        isAgent: true,
        agentUserId: appAgent,
        effectiveUserId: OWNER,
      });
    }
    const [key] = (
      await q<{ user_id: string; linked_user_id: string }>(
        `select user_id, linked_user_id from api_keys where id = $1`,
        [keyId]
      )
    ).rows;
    expect(key).toEqual({ user_id: appAgent, linked_user_id: OWNER });
    const principals = (
      await q<{ principal_user_id: string }>(
        `select principal_user_id from grants where api_key_id = $1 and revoked_at is null`,
        [keyId]
      )
    ).rows.map((r) => r.principal_user_id);
    expect(principals).toEqual([appAgent]);
  });

  it("a non-app grant (an OAuth client) is never adopted", async () => {
    const keyId = await mintAppKey(OWNER, null);
    await attachGrantsOrRevoke({
      apiKeyId: keyId,
      principalUserId: OWNER,
      onBehalfOf: OWNER,
      grants: grantsForApprovedRequests(APPROVED),
      expiresAt: null,
      createdBy: OWNER,
      clientId: "dcr_someclient",
    });
    expect(
      await resolveKeyIdentity({ id: keyId, userId: OWNER, linkedUserId: null })
    ).toMatchObject({ isAgent: false, agentUserId: undefined });
  });
  it("a legacy key's cross-product grant is re-derived per approved workspace on adoption", async () => {
    const repo = new AppRepository(h.db as never);
    const app = await repo.register({ ownerUserId: OWNER, name: "legacy" });
    const approved = [
      { permission: "entity.person.create", workspaceId: SALES },
      { permission: "entity.note.read", workspaceId: FINANCE },
    ];
    await repo.setApprovedRequests(app.id, approved);
    const keyId = await mintAppKey(OWNER, null);
    // The pre-0313 mint: ONE grant of (all permissions × all workspaces).
    await attachGrantsOrRevoke({
      apiKeyId: keyId,
      principalUserId: OWNER,
      onBehalfOf: OWNER,
      grants: [
        {
          permissions: ["entity.person.create", "entity.note.read"],
          workspaceIds: [SALES, FINANCE],
        },
      ],
      expiresAt: null,
      createdBy: OWNER,
      clientId: app.publicId,
    });
    const id = await resolveKeyIdentity({
      id: keyId,
      userId: OWNER,
      linkedUserId: null,
    });
    expect(id.isAgent).toBe(true);
    const scopes = id.grant!.scopes.map((s) => ({
      permissions: [...s.permissions],
      workspaceIds: s.workspaceIds,
    }));
    expect(scopes).toHaveLength(2);
    expect(scopes).toEqual(
      expect.arrayContaining([
        { permissions: ["entity.person.create"], workspaceIds: [SALES] },
        { permissions: ["entity.note.read"], workspaceIds: [FINANCE] },
      ])
    );
    expect(id.grant!.clientId).toBe(app.publicId);
    // Creating People in Finance was never approved — the old grant allowed it.
    const finance = await createPerson(
      FINANCE,
      { userId: id.effectiveUserId, agentUserId: id.agentUserId },
      id.grant
    );
    expect(finance).toMatchObject({ denied: true });
  });

  it("an app key that can no longer be adopted (app revoked) is refused, never read as the human", async () => {
    const repo = new AppRepository(h.db as never);
    const app = await repo.register({ ownerUserId: OWNER, name: "gone" });
    await repo.setApprovedRequests(app.id, APPROVED);
    const keyId = await mintAppKey(OWNER, null);
    await attachGrantsOrRevoke({
      apiKeyId: keyId,
      principalUserId: OWNER,
      onBehalfOf: OWNER,
      grants: grantsForApprovedRequests(APPROVED),
      expiresAt: null,
      createdBy: OWNER,
      clientId: app.publicId,
    });
    await repo.revoke(app.id);
    await expect(
      resolveKeyIdentity({ id: keyId, userId: OWNER, linkedUserId: null })
    ).rejects.toMatchObject({ statusCode: 401 });
  });
  it("revoking an app withdraws its request still waiting for review", async () => {
    const repo = new AppRepository(h.db as never);
    const app = await repo.register({ ownerUserId: OWNER, name: "asking" });
    const pending = randomUUID();
    const decided = randomUUID();
    for (const [id, status] of [
      [pending, "pending"],
      [decided, "rejected"],
    ]) {
      await q(
        `insert into proposals (id, target_type, target_id, proposal_type, status, data, created_by)
         values ($1, 'app', $2, 'connect', $3, '{}'::jsonb, $4)`,
        [id, app.id, status, OWNER]
      );
    }
    await revokeApp({ publicId: app.publicId, ownerUserId: OWNER });
    const rows = (
      await q<{
        id: string;
        status: string;
        reason: string | null;
        words: string | null;
      }>(
        `select id, status, data->'ended'->>'reason' as reason, data->>'withdrawReason' as words from proposals where id = any($1)`,
        [[pending, decided]]
      )
    ).rows;
    expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({
      [pending]: "withdrawn",
      [decided]: "rejected",
    });
    // Why it ended is a reason the end line words; no English is stored as
    // if the person had written it.
    expect(rows.find((r) => r.id === pending)).toMatchObject({
      reason: "app_revoked",
      words: null,
    });
    expect((await repo.getByPublicId(app.publicId))!.pendingRequest).toBeNull();
  });
  it("apps.list carries the app's agent and its keys (what 'Key expired' reads)", async () => {
    const caller = appsRouter.createCaller({
      authenticated: true,
      userId: OWNER,
    } as never);
    const listed = (await caller.list()).find((a) => a.public_id === publicId)!;
    expect(listed.agent_user_id).toBe(appAgent);
    const key = listed.keys.find((k) => k.id === issued.keyId);
    expect(key).toMatchObject({ isActive: true, expiresAt: null });
  });
});

/**
 * Approval is the truth: a re-approval reaches the LIVE key and the app's
 * agent at once — through the real `app/connect` executor, not a hand call of
 * the derivation. Approve A+B, issue the key, re-approve C ⇒ the key's grant
 * and the agent's memberships are exactly C. The input that rules out "only
 * issueKey derives reach" is the narrowing: before the fix the key kept A+B.
 */
describe("a re-approval re-derives the live key and the app's agent", () => {
  it("approve A+B, issue key, re-approve C ⇒ grant == C, no agent seat ever", async () => {
    const OPS = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'Ops', $2)`,
      [OPS, OWNER]
    );
    const repo = new AppRepository(h.db as never);
    const app = await repo.register({
      ownerUserId: OWNER,
      name: "re-approved",
    });
    await repo.setApprovedRequests(app.id, [
      { permission: "entity.person.create", workspaceId: SALES },
      { permission: "entity.note.read", workspaceId: FINANCE },
    ]);
    const key = await issueKey({
      publicId: app.publicId,
      ownerUserId: OWNER,
      via: "ui",
      presence: mintPresencePass("apps.issueKey", OWNER, true),
    });
    const agent = (await repo.getByPublicId(app.publicId))!.app.agentUserId!;
    const membershipsOf = async () =>
      (
        await q<{ workspace_id: string; role: string }>(
          `select workspace_id, role from workspace_members where user_id = $1 order by workspace_id`,
          [agent]
        )
      ).rows;
    const scopesOf = async () => {
      const g = await new (await import("@synap/database")).GrantRepository(
        h.db as never
      ).resolveForKey(key.keyId);
      return g!.scopes.map((s) => ({
        permissions: [...s.permissions],
        workspaceIds: s.workspaceIds,
      }));
    };
    expect(await scopesOf()).toHaveLength(2);
    expect(await membershipsOf()).toEqual([]);

    // The owner approves a NEW request for C through the real executor.
    const proposalId = randomUUID();
    const C = [{ permission: "entity.task.create", workspaceId: OPS }];
    await q(
      `insert into proposals (id, target_type, target_id, proposal_type, status, data, created_by)
       values ($1, 'app', $2, 'connect', 'pending', $3::jsonb, $4)`,
      [
        proposalId,
        app.id,
        JSON.stringify({ appId: app.id, publicId: app.publicId, requests: C }),
        OWNER,
      ]
    );
    registerAppExecutors();
    const result = await proposalExecRegistry
      .resolveExact("app/connect")!
      .execute({
        proposal: {
          id: proposalId,
          targetType: "app",
          targetId: app.id,
          proposalType: "connect",
          workspaceId: null,
          sessionId: null,
          projectId: null,
          agentUserId: null,
          sourceMessageId: null,
          data: { appId: app.id, publicId: app.publicId, requests: C },
        },
        payload: null,
        userId: OWNER,
        input: { proposalId },
        ctx: {} as never,
        deps: {
          emitProposalReviewed: () => {},
          reportProposalOutcome: () => {},
        } as never,
      } as never);
    expect(result.success).toBe(true);

    // The SAME live key now holds exactly C — no re-issue needed.
    expect(await scopesOf()).toEqual([
      { permissions: ["entity.task.create"], workspaceIds: [OPS] },
    ]);
    expect(await membershipsOf()).toEqual([]);
    const [live] = (
      await q<{ is_active: boolean }>(
        `select is_active from api_keys where id = $1`,
        [key.keyId]
      )
    ).rows;
    expect(live!.is_active).toBe(true);
  });
});

describe("boot adopts pre-0313 app keys before the app's first call", () => {
  it("the owner can set the app agent's write mode without waiting for a write", async () => {
    const repo = new AppRepository(h.db as never);
    const legacyKey = async (name: string) => {
      const app = await repo.register({ ownerUserId: OWNER, name });
      await repo.setApprovedRequests(app.id, APPROVED);
      const keyId = await mintAppKey(OWNER, null);
      await attachGrantsOrRevoke({
        apiKeyId: keyId,
        principalUserId: OWNER,
        onBehalfOf: OWNER,
        grants: grantsForApprovedRequests(APPROVED),
        expiresAt: null,
        createdBy: OWNER,
        clientId: app.publicId,
      });
      return { app, keyId };
    };
    const live = await legacyKey("boot-live");
    const revoked = await legacyKey("boot-revoked");
    await repo.revoke(revoked.app.id);

    expect(await adoptLegacyAppKeys()).toBeGreaterThanOrEqual(1);
    const agent = (await repo.getByPublicId(live.app.publicId))!.app
      .agentUserId;
    expect(agent).toBeTruthy();
    const holder = async (keyId: string) =>
      (
        await q<{ user_id: string }>(
          `select user_id from api_keys where id = $1`,
          [keyId]
        )
      ).rows[0]!.user_id;
    expect(await holder(live.keyId)).toBe(agent);
    // A revoked app is never given an agent; its key stays refused on use.
    expect(
      (await repo.getByPublicId(revoked.app.publicId))!.app.agentUserId
    ).toBeNull();
    expect(await holder(revoked.keyId)).toBe(OWNER);
    // Idempotent: nothing left to adopt.
    expect(await adoptLegacyAppKeys()).toBe(0);
  });
});

/**
 * An approval can never widen what the app asked for. `requestAccess` files a
 * frozen `asked` copy; a revise (the shape `computeRevisedEnvelope` stores) may
 * narrow `requests`, and the real `app/connect` executor refuses anything the
 * asked set does not cover.
 *
 * Rows that rule out a wrong rule:
 *  - a narrowed approval APPLIES (a "refuse every revised request" fix fails);
 *  - a widened kind, a widened verb and a new space are each REFUSED;
 *  - a revise that rewrites `asked` with the requests is REFUSED (a guard
 *    reading the stored `asked` alone passes it).
 */
describe("an app approval can only narrow what was asked", () => {
  const ASKED = [
    { permission: "entity.note", workspaceId: SALES },
    { permission: "entity.person.read", workspaceId: FINANCE },
  ];

  async function fileAndRevise(name: string, fields: Record<string, unknown>) {
    const repo = new AppRepository(h.db as never);
    const app = await repo.register({ ownerUserId: OWNER, name });
    const { proposalId } = await requestAccess({
      publicId: app.publicId,
      ownerUserId: OWNER,
      requests: ASKED,
    });
    const [row] = (
      await q<{ data: Record<string, unknown> }>(
        `select data from proposals where id = $1`,
        [proposalId]
      )
    ).rows;
    const { merged, revision } = computeRevisedEnvelope({
      envelope: row!.data,
      patch: { kind: "inner", fields },
      actorId: OWNER,
    });
    await q(
      `update proposals set data = $2::jsonb, revision_history = $3::jsonb where id = $1`,
      [proposalId, JSON.stringify(merged), JSON.stringify([revision])]
    );
    return { app, proposalId, data: merged, filed: row!.data };
  }

  const approve = async (
    app: { id: string; publicId: string },
    proposalId: string,
    data: Record<string, unknown>
  ) => {
    registerAppExecutors();
    return proposalExecRegistry
      .resolveExact("app/connect")!
      .execute({
        proposal: {
          id: proposalId,
          targetType: "app",
          targetId: app.id,
          proposalType: "connect",
          workspaceId: null,
          sessionId: null,
          projectId: null,
          agentUserId: null,
          sourceMessageId: null,
          data,
        },
        payload: null,
        userId: OWNER,
        input: { proposalId },
        ctx: {} as never,
        deps: {
          emitProposalReviewed: () => {},
          reportProposalOutcome: () => {},
        } as never,
      } as never)
      .then(
        (r) => ({ ok: true as const, r }),
        (e: unknown) => ({ ok: false as const, message: String(e) })
      );
  };

  const approvedOf = async (appId: string) =>
    (await new AppRepository(h.db as never).get(appId))!.approvedRequests;

  it("files a frozen copy of what was asked", async () => {
    const { filed } = await fileAndRevise("asked-frozen", {});
    const inner = (filed.data ?? filed) as Record<string, unknown>;
    expect(inner.asked).toEqual(ASKED);
  });

  it("a narrowed approval applies", async () => {
    const narrowed = [{ permission: "entity.note.read", workspaceId: SALES }];
    const { app, proposalId, data } = await fileAndRevise("asked-narrow", {
      requests: narrowed,
    });
    const out = await approve(app, proposalId, data);
    expect(out.ok).toBe(true);
    expect(await approvedOf(app.id)).toEqual(
      narrowed.map((r) => ({ ...r, scope: "space" }))
    );
  });

  it.each([
    ["another kind", { permission: "entity.task.read", workspaceId: SALES }],
    [
      "a verb not asked",
      { permission: "entity.person.create", workspaceId: FINANCE },
    ],
    ["another space", { permission: "entity.note.read", workspaceId: FINANCE }],
    ["everything", { permission: "*", workspaceId: SALES }],
  ])("a widening revise (%s) is refused", async (label, extra) => {
    const { app, proposalId, data } = await fileAndRevise(
      `asked-wide-${label}`,
      {
        requests: [...ASKED, extra],
      }
    );
    const out = await approve(app, proposalId, data);
    expect(out.ok).toBe(false);
    expect(out.ok ? "" : out.message).toMatch(
      /can only narrow what the app asked for/
    );
    expect(await approvedOf(app.id)).toBeNull();
  });

  it("a revise that rewrites asked to match a widening is refused", async () => {
    // `asked` is a protected envelope field: the revise itself is refused,
    // before any approval can see a widened request.
    const wide = [...ASKED, { permission: "*", workspaceId: SALES }];
    await expect(
      fileAndRevise("asked-rewritten", { requests: wide, asked: wide })
    ).rejects.toThrow(/asked/);
  });
});

/**
 * LAB POD (UI loop D1): `requestAccess` files its proposal directly (never the
 * gate ladder), so the lab rule applies here: on a lab pod the request is
 * applied at filing, as the owner, and the row says `lab-pod`; elsewhere it
 * stays pending, untouched.
 */
describe("requestAccess on a lab pod applies at filing", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    h.completed.length = 0;
  });

  const file = async (name: string) => {
    const repo = new AppRepository(h.db as never);
    const app = await repo.register({ ownerUserId: OWNER, name });
    return requestAccess({
      publicId: app.publicId,
      ownerUserId: OWNER,
      requests: [{ permission: "entity.note", workspaceId: SALES }],
    });
  };

  it("a non-lab pod only files: nothing is applied, no lab mark", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "");
    const out = await file("lab-off");
    expect(out.applied).toBeUndefined();
    expect(h.completed).toHaveLength(0);
    const row = (
      await q<{ data: Record<string, unknown> }>(
        `select data from proposals where id = $1`,
        [out.proposalId]
      )
    ).rows[0]!;
    expect(row.data.labPod).toBeUndefined();
  });

  it("a lab pod applies the filed request as the owner and marks it lab-pod", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    const out = await file("lab-on");
    expect(out.applied).toBe(true);
    expect(h.completed).toHaveLength(1);
    expect(h.completed[0]).toMatchObject({
      userId: OWNER,
      input: { proposalId: out.proposalId },
    });
    expect(h.completed[0]!.proposal.id).toBe(out.proposalId);
    expect(h.completed[0]!.proposal.data.labPod).toEqual({ reason: "lab-pod" });
  });
});
