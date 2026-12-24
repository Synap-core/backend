/**
 * `access.forHolder` / `access.change` — one reading over the existing stores
 * and one facade over the existing writers (Access in pod admin P1), through
 * the REAL procedures on PGlite (every @synap/database table). Stubbed: the
 * db handle, audit + side effects, who is a pod admin, the governance check
 * of an agent's limits and the limits writer behind it (each asserted).
 *
 * Pinned:
 *   - who: the owner and a pod admin read and change; another member learns
 *     nothing (NOT_FOUND); a key or an agent is refused (signed-in only);
 *   - a device reads as its computer (devices.principal_user_id → the
 *     machine user → its keys), with the agents it hosts;
 *   - routing: a key's areas go to its grants; a computer's to every live
 *     key it holds; an agent's to its limits (governed) then its keys; a
 *     `proposed` limits change passes through and writes nothing;
 *   - the computer's limit: widening a hosted agent's key past it WITHOUT
 *     saying so is refused; saying so raises the computer first, in the same
 *     save, and the sentence says so; widening a computer offers its held
 *     agents once (never widens them);
 *   - a role given to an AI (`kind: 'role'`): a saved role keeps its spaces
 *     (a `where` is refused); a built-in one stamps `preset_id`; every key
 *     it holds that is not revoked is written; an AI held by its
 *     capabilities goes through the governance check (`proposed` passes
 *     through) and its approval gives exactly the role, its spaces and
 *     lineage included; Full access is refused on every door to an AI (a
 *     role, kind by kind, its own key); the lineage survives an area change
 *     and its computer's clip.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  admins: new Set<string>(),
  perm: { granted: true } as Record<string, unknown>,
  /** What the governance check was asked to file (its `data`). */
  filed: [] as Array<Record<string, unknown>>,
  applied: [] as Array<{ agentUserId: string; capabilities: string[] }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    eventRepository: { append: async () => undefined },
    EventRepository: class {
      async append() {
        return undefined;
      }
    },
  };
});

vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
}));
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (id: string) => h.admins.has(id),
  getPodAdminRole: async (id: string) => (h.admins.has(id) ? "admin" : null),
  podAdminRolesOf: async () =>
    new Map([...h.admins].map((id) => [id, "admin" as const])),
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async (args: { data: Record<string, unknown> }) => {
    h.filed.push(args.data);
    return h.perm;
  },
}));
vi.mock("../services/agent-identity-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  applyAgentCapabilities: async (args: {
    agentUserId: string;
    capabilities: string[];
  }) => {
    h.applied.push(args);
    return 0;
  },
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { GrantRepository } from "@synap/database";
import {
  AI_READ_PROPOSE_ROLE_ID,
  AI_READ_SUGGEST_ROLE_ID,
  GRANT_PRESETS,
} from "@synap-core/types/grants";
import { accessRouter } from "./access.js";
import { grantRolesRouter } from "./grant-roles.js";
import { listGrantRoleHolders } from "../services/grant-role-holders.js";
import { registerAgentExecutors } from "./proposals/executors/agent.js";
import { proposalExecRegistry } from "./proposals/execution-registry.js";

const OWNER = "owner-access";
const ADMIN = "admin-access";
const OTHER = "member-access";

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
    const def = c.name === "created_at" ? " default now()" : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const as = (userId: string, extra: Record<string, unknown> = {}) =>
  accessRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    session: { identity: { id: userId } },
    ...extra,
  } as never);

const repo = () =>
  new GrantRepository(h.db as ConstructorParameters<typeof GrantRepository>[0]);

async function addUser(
  id: string,
  fields: {
    userType?: string;
    agentType?: string | null;
    hostUserId?: string | null;
    createdBy?: string | null;
    capabilities?: string[] | null;
    name?: string;
  } = {}
) {
  await h.client!.query(
    `insert into users (id, email, name, user_type, agent_type, host_user_id,
       created_by_user_id, agent_metadata)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      id,
      `${id}@pod.test`,
      fields.name ?? id,
      fields.userType ?? "human",
      fields.agentType ?? null,
      fields.hostUserId ?? null,
      fields.createdBy ?? null,
      fields.capabilities
        ? JSON.stringify({ capabilities: fields.capabilities })
        : null,
    ]
  );
}

async function addKey(userId: string, name: string, linked = OWNER) {
  const id = randomUUID();
  await h.client!.query(
    `insert into api_keys
       (id, user_id, linked_user_id, key_name, key_prefix, key_hash, key_type,
        scope, is_active, usage_count, created_at)
     values ($1, $2, $3, $4, 'synap_user_', $5, 'user_pat',
        '{hub-protocol.read,hub-protocol.write}', true, 0, now())`,
    [id, userId, linked, name, `hash-${id}`]
  );
  return id;
}

async function grant(keyId: string, principal: string, permissions: string[]) {
  await repo().attach({
    apiKeyId: keyId,
    principalUserId: principal,
    onBehalfOf: OWNER,
    permissions,
    workspaceIds: null,
    expiresAt: null,
    createdBy: OWNER,
    clientId: null,
  });
}

async function livePerms(keyId: string): Promise<string[]> {
  const reach = (await repo().reachForKeys([keyId])).get(keyId);
  return (reach?.grants ?? []).flatMap((g) => [...g.permissions]);
}

/** A fresh Mac (computer) hosting claude-code, both owned by OWNER. */
async function world() {
  const mac = `mac-${randomUUID()}`;
  const agent = `agent-${randomUUID()}`;
  await addUser(mac, {
    userType: "agent",
    agentType: "machine",
    createdBy: OWNER,
    name: "Mac",
  });
  await addUser(agent, {
    userType: "agent",
    agentType: "claude-code",
    hostUserId: mac,
    createdBy: OWNER,
    capabilities: ["entity.create"],
    name: "claude-code",
  });
  const macKey = await addKey(mac, "Mac worker");
  const agentKey = await addKey(agent, "claude-code@Mac");
  await grant(macKey, mac, ["entity.read", "entity.create"]);
  await grant(agentKey, agent, ["entity.read", "entity.create"]);
  const device = randomUUID();
  await h.client!.query(
    `insert into devices (id, owner_user_id, belongs_to, kind, name,
       principal_user_id, connection, capability_reports, labels)
     values ($1, $2, 'person', 'computer', 'Mac', $3, '{"mode":"manual"}',
       '{}', '{}')`,
    [device, OWNER, mac]
  );
  return { mac, agent, macKey, agentKey, device };
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  await addUser(OWNER);
  await addUser(ADMIN);
  await addUser(OTHER);
  h.admins.add(ADMIN);
  registerAgentExecutors();
});

beforeEach(() => {
  h.perm = { granted: true };
  h.filed = [];
  h.applied = [];
});

const area = (
  r: { areas: ReadonlyArray<{ area: string; level: string }> },
  id: string
) => r.areas.find((a) => a.area === id)?.level;

describe("access.forHolder", () => {
  it("a device reads as its computer, with the agents it hosts", async () => {
    const w = await world();
    const r = await as(OWNER).forHolder({ kind: "device", id: w.device });
    expect(r.holder).toMatchObject({ kind: "device", name: "Mac" });
    expect(area(r, "records")).toBe("change");
    expect(area(r, "agents")).toBe("none");
    expect(r.hosted?.total).toBe(1);
    expect(r.hosted?.agents.map((a) => a.name)).toEqual(["claude-code"]);
    expect(r.hosted?.levels.records).toBe("change");
    expect(r.changeDoor).toBe("editor");
  });

  it("a hosted agent carries its computer's limit; every area names a source", async () => {
    const w = await world();
    const r = await as(OWNER).forHolder({ kind: "agent", id: w.agent });
    expect(r.ceiling?.source).toMatchObject({ kind: "computer", id: w.mac });
    expect(r.ceiling?.levels.agents).toBe("none");
    expect(area(r, "records")).toBe("change");
    for (const a of r.areas.filter((x) => x.level !== "none"))
      expect(a.source).not.toBeNull();
  });

  it("the owner and a pod admin read; another member learns nothing; a key is refused", async () => {
    const w = await world();
    await expect(
      as(ADMIN).forHolder({ kind: "key", id: w.agentKey })
    ).resolves.toMatchObject({ mayChange: true });
    await expect(
      as(OTHER).forHolder({ kind: "agent", id: w.agent })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      as(OTHER).forHolder({ kind: "device", id: w.device })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      as(OWNER, { keyType: "user_pat", apiKeyId: w.agentKey }).forHolder({
        kind: "agent",
        id: w.agent,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("access.change", () => {
  it("a member is refused; a key or an agent caller is refused", async () => {
    const w = await world();
    const change = {
      kind: "areas" as const,
      levels: { content: "see" as const },
    };
    await expect(
      as(OTHER).change({ holder: { kind: "key", id: w.agentKey }, change })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      as(OWNER, { agentUserId: w.agent }).change({
        holder: { kind: "key", id: w.agentKey },
        change,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await livePerms(w.agentKey)).not.toContain("document.read");
  });

  it("a hosted agent's key past its computer's limit, unsaid, is refused and nothing is written", async () => {
    const w = await world();
    await expect(
      as(OWNER).change({
        holder: { kind: "key", id: w.agentKey },
        change: { kind: "areas", levels: { agents: "see" } },
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await livePerms(w.agentKey)).not.toContain("agent.read");
    expect(await livePerms(w.macKey)).not.toContain("agent.read");
  });

  it("an admin widening past the computer's limit raises it in the same save, and says so", async () => {
    const w = await world();
    const res = await as(ADMIN).change({
      holder: { kind: "key", id: w.agentKey },
      change: { kind: "areas", levels: { agents: "see" }, raiseComputer: true },
    });
    expect(res.status).toBe("applied");
    expect(await livePerms(w.macKey)).toContain("agent.read");
    expect(await livePerms(w.agentKey)).toContain("agent.read");
    expect(res.ceilingRaised).toMatchObject({
      computer: { kind: "computer", id: w.mac },
      levels: { agents: "see" },
    });
    expect(res.described).toEqual(
      expect.arrayContaining([
        { key: "addSee", areas: ["agents"] },
        expect.objectContaining({
          key: "ceiling",
          level: "see",
          areas: ["agents"],
        }),
      ])
    );
    expect(area(res.access, "agents")).toBe("see");
  });

  it("a device's change goes to its computer's keys and offers its held agents once", async () => {
    const w = await world();
    const res = await as(OWNER).change({
      holder: { kind: "device", id: w.device },
      change: { kind: "areas", levels: { content: "see" } },
    });
    expect(await livePerms(w.macKey)).toEqual(
      expect.arrayContaining(["document.read", "view.read", "relation.read"])
    );
    // The agent was NOT widened: it is offered.
    expect(await livePerms(w.agentKey)).not.toContain("document.read");
    expect(res.rewiden).toEqual({
      agents: [{ id: w.agent, name: "claude-code" }],
      levels: { content: "see" },
    });
  });

  it("an agent's change: its limits through the governance check, then its keys", async () => {
    const w = await world();
    const res = await as(OWNER).change({
      holder: { kind: "agent", id: w.agent },
      change: {
        kind: "areas",
        levels: { content: "change" },
        raiseComputer: true,
      },
    });
    expect(res.status).toBe("applied");
    expect(h.applied).toHaveLength(1);
    expect(h.applied[0]!.agentUserId).toBe(w.agent);
    expect(h.applied[0]!.capabilities).toEqual(
      expect.arrayContaining(["document.create", "document.update"])
    );
    expect(await livePerms(w.agentKey)).toEqual(
      expect.arrayContaining(["document.create", "document.update"])
    );
    expect(await livePerms(w.macKey)).toEqual(
      expect.arrayContaining(["document.create"])
    );
  });

  it("a proposed limits change passes through: nothing is written", async () => {
    const w = await world();
    h.perm = { granted: false, proposalId: "prop-1" };
    const res = await as(OWNER).change({
      holder: { kind: "agent", id: w.agent },
      change: { kind: "areas", levels: { work: "see" } },
    });
    expect(res).toMatchObject({ status: "proposed", proposalId: "prop-1" });
    expect(h.applied).toEqual([]);
    expect(await livePerms(w.agentKey)).not.toContain("project.read");
  });

  // An AI's key grant is set whole through this door too (one limit per AI,
  // founder decision 5: the access chooser's preset); that case is in
  // access-requests.pglite.test.ts. A computer is still set by area.
  it("kind by kind is a key's or an AI's; a computer is set by area", async () => {
    const w = await world();
    await expect(
      as(OWNER).change({
        holder: { kind: "computer", id: w.mac },
        change: { kind: "grants", grants: [{ permissions: ["entity.read"] }] },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

/** A non-hosted AI owned by OWNER, with a live key, a switched-off key and a revoked key. */
async function soloAgent() {
  const agent = `solo-${randomUUID()}`;
  await addUser(agent, {
    userType: "agent",
    agentType: "claude-code",
    createdBy: OWNER,
    capabilities: ["entity.create"],
    name: "Solo",
  });
  const live = await addKey(agent, "solo@laptop");
  const off = await addKey(agent, "solo@pending");
  const revoked = await addKey(agent, "solo@old");
  for (const k of [live, off, revoked])
    await grant(k, agent, ["entity.read", "entity.create"]);
  await h.client!.query(`update api_keys set is_active = false where id = $1`, [
    off,
  ]);
  await h.client!.query(
    `update api_keys set revoked_at = now(), is_active = false where id = $1`,
    [revoked]
  );
  return { agent, live, off, revoked };
}

/** A key's current grant rows, lineage included. */
async function liveRows(keyId: string) {
  return (
    await h.client!.query<{
      permissions: string[];
      workspace_ids: string[] | null;
      role_id: string | null;
      preset_id: string | null;
    }>(
      `select permissions, workspace_ids, role_id, preset_id from grants
        where api_key_id = $1 and revoked_at is null`,
      [keyId]
    )
  ).rows;
}

/** A saved pod role (`grant_roles`), as `grantRoles.create` stores one. */
async function savedRole(permissions: string[], workspaceIds: string[] | null) {
  const id = randomUUID();
  await (h.db as NonNullable<ConstructorParameters<typeof GrantRepository>[0]>)
    .insert(schema.grantRoles)
    .values({
      id,
      scope: "pod",
      name: `Role ${id.slice(0, 8)}`,
      description: "",
      permissions,
      workspaceIds,
      neverExpires: false,
      updatedAt: new Date(),
    });
  return id;
}

const presetPerms = (id: string) =>
  [...GRANT_PRESETS.find((p) => p.id === id)!.grant.permissions].sort();

describe("access.change {kind:'role'}: give an AI a role", () => {
  // Rules out: the chooser's own "Where" replacing a saved role's spaces
  // (founder caution: "a custom role must keep its spaces"). Reverting the
  // refusal in `roleGrant` turns the first call `applied`.
  it("a saved role with spaces keeps them: a `where` is refused, nothing is written", async () => {
    const a = await soloAgent();
    const sales = randomUUID();
    const brand = randomUUID();
    const role = await savedRole(["entity.*.read", "document.read"], [sales]);
    await expect(
      as(OWNER).change({
        holder: { kind: "agent", id: a.agent },
        change: { kind: "role", roleId: role, where: [brand] },
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "This role works only in its spaces.",
    });
    expect((await liveRows(a.live))[0]!.role_id).toBeNull();

    const res = await as(OWNER).change({
      holder: { kind: "agent", id: a.agent },
      change: { kind: "role", roleId: role },
    });
    expect(res.status).toBe("applied");
    const [row] = await liveRows(a.live);
    expect(row!.workspace_ids).toEqual([sales]);
    expect(row!.role_id).toBe(role);
    expect(row!.preset_id).toBeNull();
    expect([...row!.permissions].sort()).toEqual(
      ["document.read", "entity.*.read"].sort()
    );
  });

  // Rules out: a built-in role leaving no trace ("Normal, then customised"
  // read as hand-made, decision D1), and a write that skips the AI's keys
  // that are not live (one limit per AI: a key switched off comes alive
  // holding the role, never more). Reverting `presetId` in `roleGrant`
  // leaves `preset_id` null; writing live keys only leaves `off` on its old
  // grant.
  it("a built-in role stamps preset_id on every key it holds that is not revoked", async () => {
    const a = await soloAgent();
    const ops = randomUUID();
    const res = await as(OWNER).change({
      holder: { kind: "agent", id: a.agent },
      change: { kind: "role", presetId: AI_READ_SUGGEST_ROLE_ID, where: [ops] },
    });
    expect(res.status).toBe("applied");
    for (const key of [a.live, a.off]) {
      const rows = await liveRows(key);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.preset_id).toBe(AI_READ_SUGGEST_ROLE_ID);
      expect(rows[0]!.role_id).toBeNull();
      expect(rows[0]!.workspace_ids).toEqual([ops]);
      expect([...rows[0]!.permissions].sort()).toEqual(
        presetPerms(AI_READ_SUGGEST_ROLE_ID)
      );
    }
    // A revoked key is never written.
    expect(await liveRows(a.revoked)).toEqual([
      expect.objectContaining({ preset_id: null }),
    ]);
    // Still held by its stored capabilities (this pod was never folded):
    // they became the role's, through the governance check.
    expect(h.applied).toHaveLength(1);
    expect([...h.applied[0]!.capabilities].sort()).toEqual(
      presetPerms(AI_READ_SUGGEST_ROLE_ID)
    );
  });

  // Rules out: a role door that writes past the governance check of an AI
  // still held by its capabilities. Reverting the gate in the role branch
  // returns `applied` and writes the keys.
  it("an AI held by its capabilities: a proposed change passes through, nothing is written", async () => {
    const a = await soloAgent();
    h.perm = { granted: false, proposalId: "prop-role" };
    const res = await as(OWNER).change({
      holder: { kind: "agent", id: a.agent },
      change: { kind: "role", presetId: AI_READ_PROPOSE_ROLE_ID },
    });
    expect(res).toMatchObject({ status: "proposed", proposalId: "prop-role" });
    expect(res.described.length).toBeGreaterThan(0);
    expect(h.applied).toEqual([]);
    const [row] = await liveRows(a.live);
    expect(row!.preset_id).toBeNull();
    expect([...row!.permissions].sort()).toEqual(
      ["entity.create", "entity.read"].sort()
    );
  });

  // Rules out: the approval of a role filed as a proposal giving something
  // else (review of #2358): the proposal carried capabilities only, and
  // approving intersected them with each key's old grant, keeping the old
  // keys' places, so a role limited to Sales acted wherever the old key
  // reached, with no lineage. Dropping `grant` from the filed data (or the
  // executor's grant branch) leaves the keys on their old grant here.
  it("an AI held by its capabilities: approving the proposed role gives exactly the role, its spaces and lineage", async () => {
    const a = await soloAgent();
    const sales = randomUUID();
    const role = await savedRole(["entity.*.read", "document.read"], [sales]);
    h.perm = { granted: false, proposalId: "prop-spaced" };
    const res = await as(OWNER).change({
      holder: { kind: "agent", id: a.agent },
      change: { kind: "role", roleId: role },
    });
    expect(res.status).toBe("proposed");
    expect(h.filed).toHaveLength(1);
    const data = h.filed[0]!;

    const id = randomUUID();
    await h.client!.query(
      `insert into proposals (id, target_type, target_id, proposal_type, data, status, created_by)
       values ($1, 'agent', $2, 'updateCapabilities', $3::jsonb, 'pending', $4)`,
      [id, a.agent, JSON.stringify(data), OWNER]
    );
    const approve = (payload: unknown) =>
      proposalExecRegistry.resolveExact("agent/updateCapabilities")!.execute({
        proposal: {
          id,
          targetType: "agent",
          targetId: a.agent,
          proposalType: "updateCapabilities",
          workspaceId: null,
          sessionId: null,
          projectId: null,
          agentUserId: null,
          sourceMessageId: null,
          data: payload,
        },
        payload: null,
        userId: OWNER,
        input: { proposalId: id },
        ctx: {} as never,
        deps: {
          emitProposalReviewed: () => {},
          reportProposalOutcome: () => {},
        } as never,
      } as never);

    // A grant revised away from the limits that were judged is refused.
    const grant = data.grant as { permissions: string[] };
    await expect(
      approve({ ...data, grant: { ...grant, permissions: ["entity.*.read"] } })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await liveRows(a.live))[0]!.workspace_ids).toBeNull();

    expect((await approve(data)).success).toBe(true);
    for (const key of [a.live, a.off]) {
      const rows = await liveRows(key);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.workspace_ids).toEqual([sales]);
      expect(rows[0]!.role_id).toBe(role);
      expect([...rows[0]!.permissions].sort()).toEqual(
        ["document.read", "entity.*.read"].sort()
      );
    }
    expect(h.applied).toHaveLength(1);
    expect(h.applied[0]!.agentUserId).toBe(a.agent);
  });

  // Rules out: Full access reaching an AI through a role (decision 1 of
  // 19 Dec 2026), built-in or saved. Reverting the `*` refusal applies both.
  it("Full access is never given to an AI, built-in or saved", async () => {
    const a = await soloAgent();
    const everything = await savedRole(["*"], null);
    for (const change of [
      { kind: "role" as const, presetId: "full-access" },
      { kind: "role" as const, roleId: everything },
    ])
      await expect(
        as(OWNER).change({ holder: { kind: "agent", id: a.agent }, change })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await livePerms(a.live)).not.toContain("*");
    expect(h.applied).toEqual([]);
  });

  // Rules out: Full access reaching an AI by another door than a role (review
  // of #2358): kind by kind on the AI, pinned to a space or not, and on its
  // own key. A person's own key still takes it. Reverting
  // `refuseFullAccessForAI` in the agent branch (or the key branch) writes `*`.
  it("Full access is never given to an AI kind by kind either, nor to its own key", async () => {
    const a = await soloAgent();
    const ops = randomUUID();
    for (const grants of [
      [{ permissions: ["*"] }],
      [{ permissions: ["*"], workspaceIds: [ops] }],
      [{ permissions: ["entity.read"] }, { permissions: ["*"] }],
    ])
      await expect(
        as(OWNER).change({
          holder: { kind: "agent", id: a.agent },
          change: { kind: "grants", grants },
        })
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining("Full access is never given to an AI"),
      });
    await expect(
      as(OWNER).change({
        holder: { kind: "key", id: a.live },
        change: { kind: "grants", grants: [{ permissions: ["*"] }] },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await livePerms(a.live)).not.toContain("*");

    const own = await addKey(OWNER, "owner's CLI");
    await grant(own, OWNER, ["entity.read"]);
    const res = await as(OWNER).change({
      holder: { kind: "key", id: own },
      change: { kind: "grants", grants: [{ permissions: ["*"] }] },
    });
    expect(res.status).toBe("applied");
    expect(await livePerms(own)).toContain("*");
  });

  it("one role, named once; given to an AI only", async () => {
    const a = await soloAgent();
    const role = await savedRole(["entity.*.read"], null);
    for (const change of [
      { kind: "role" as const },
      {
        kind: "role" as const,
        roleId: role,
        presetId: AI_READ_PROPOSE_ROLE_ID,
      },
    ])
      await expect(
        as(OWNER).change({ holder: { kind: "agent", id: a.agent }, change })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const w = await world();
    await expect(
      as(OWNER).change({
        holder: { kind: "computer", id: w.mac },
        change: { kind: "role", presetId: AI_READ_PROPOSE_ROLE_ID },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      as(OWNER).change({
        holder: { kind: "key", id: w.agentKey },
        change: { kind: "role", presetId: AI_READ_PROPOSE_ROLE_ID },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  // Lineage must not lie after drift, and must not be lost either: the state
  // ("Read & suggest · customised" / "· narrowed") is derived later by
  // comparing the grant with its role, so the role it came from must
  // survive every rewrite. Reverting the `presetId` carry in `toGrantInput`
  // nulls it after the area change; spelling the clip's copy
  // `roleId: row.roleId` again nulls it after the computer narrows.
  it("lineage survives an area change and its computer's clip", async () => {
    const w = await world();
    await as(OWNER).change({
      holder: { kind: "agent", id: w.agent },
      change: {
        kind: "role",
        presetId: AI_READ_SUGGEST_ROLE_ID,
        raiseComputer: true,
      },
    });
    const given = (await liveRows(w.agentKey))[0]!;
    expect(given.preset_id).toBe(AI_READ_SUGGEST_ROLE_ID);

    await as(OWNER).change({
      holder: { kind: "agent", id: w.agent },
      change: { kind: "areas", levels: { content: "none" } },
    });
    const customised = await liveRows(w.agentKey);
    expect(customised.map((r) => r.preset_id)).toEqual(
      customised.map(() => AI_READ_SUGGEST_ROLE_ID)
    );
    expect([...customised[0]!.permissions].sort()).not.toEqual(
      [...given.permissions].sort()
    );

    // The computer narrows: its hosted agent is clipped under it.
    const beforeClip = [...customised[0]!.permissions].sort();
    await as(OWNER).change({
      holder: { kind: "computer", id: w.mac },
      change: { kind: "areas", levels: { records: "see" } },
    });
    const narrowed = await liveRows(w.agentKey);
    expect(narrowed.length).toBeGreaterThan(0);
    expect(narrowed.flatMap((r) => r.permissions).sort()).not.toEqual(
      beforeClip
    );
    expect(narrowed.map((r) => r.preset_id)).toEqual(
      narrowed.map(() => AI_READ_SUGGEST_ROLE_ID)
    );
  });
});

describe("access.list", () => {
  it("every holder in one read: a device through its computer, an agent under its host, a person's key, a member", async () => {
    const w = await world();
    const personKey = await addKey(OWNER, "Owner CLI");
    await grant(personKey, OWNER, ["document.read"]);
    await h.client!.query(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'owner')`,
      [randomUUID(), OWNER]
    );
    const r = await as(ADMIN).list();
    const of = (kind: string, id: string) =>
      r.holders.find((x) => x.kind === kind && x.id === id);
    expect(of("computer", w.mac)).toMatchObject({ name: "Mac" });
    expect(area(of("computer", w.mac)!, "records")).toBe("change");
    expect(of("agent", w.agent)).toMatchObject({ computerId: w.mac });
    expect(of("device", w.device)).toMatchObject({ computerId: w.mac });
    expect(area(of("device", w.device)!, "records")).toBe("change");
    expect(area(of("key", personKey)!, "content")).toBe("see");
    // An agent's or a computer's key reads inside it, never as its own row.
    expect(of("key", w.agentKey)).toBeUndefined();
    expect(of("key", w.macKey)).toBeUndefined();
    expect(of("member", OWNER)).toBeDefined();
    // Each row is the one-holder reading.
    const one = await as(ADMIN).forHolder({ kind: "agent", id: w.agent });
    expect(of("agent", w.agent)!.areas).toEqual(one.areas);
    expect(of("agent", w.agent)!.sentence).toBe(one.sentence);
  });

  it("narrows to one kind", async () => {
    await world();
    const r = await as(ADMIN).list({ kind: "computer" });
    expect(r.holders.length).toBeGreaterThan(0);
    expect(new Set(r.holders.map((x) => x.kind))).toEqual(
      new Set(["computer"])
    );
  });

  it("only the owner or a pod admin; never a key or an agent", async () => {
    await expect(as(OTHER).list()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      as(ADMIN, { agentUserId: "agent-x" }).list()
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("speaks the viewer's language", async () => {
    await world();
    await h.client!.query(`update users set locale = 'fr' where id = $1`, [
      ADMIN,
    ]);
    try {
      const r = await as(ADMIN).list({ kind: "computer" });
      expect(r.holders.some((x) => /^Voit /.test(x.sentence))).toBe(true);
    } finally {
      await h.client!.query(`update users set locale = null where id = $1`, [
        ADMIN,
      ]);
    }
  });
});

// T2 "honest holders" (founder decision D1, 22 Dec 2026: "record the
// built-in role on the grant"; research option B "Server" points 3 and 4).
// A holder given a role says how it holds it NOW: `holds`, `customised`
// (moved since), `narrowed` (clipped under its computer); lineage first,
// value matching only for a grant that records none.
describe("honest holders: the role each holder really holds", () => {
  const listed = async (input?: { space?: string }) =>
    (await as(ADMIN).list(input)).holders;
  const roleOf = async (kind: string, id: string, input?: { space?: string }) =>
    (await listed(input)).find((x) => x.kind === kind && x.id === id)?.role;
  const holderIn = async (roleId: string, id: string) =>
    (await listGrantRoleHolders({ viewerId: ADMIN })).roles
      .find((r) => r.roleId === roleId)!
      .holders.find((x) => x.id === id);

  // Rules out: "Normal, then customised" reading as Normal (lineage that lies
  // after drift) or as Custom (no lineage). Reverting the state derivation
  // (every lineage holder `holds`) fails the second read.
  it("an agent given Normal holds it; after a level change it is customised, its name kept", async () => {
    const a = await soloAgent();
    const res = await as(OWNER).change({
      holder: { kind: "agent", id: a.agent },
      change: { kind: "role", presetId: AI_READ_PROPOSE_ROLE_ID },
    });
    expect(res.status).toBe("applied");
    expect(await roleOf("agent", a.agent)).toEqual({
      source: "grant",
      id: AI_READ_PROPOSE_ROLE_ID,
      name: "Normal",
      state: "holds",
    });
    expect(await holderIn(AI_READ_PROPOSE_ROLE_ID, a.agent)).toMatchObject({
      kind: "agent",
      match: "lineage",
      state: "holds",
    });

    await as(OWNER).change({
      holder: { kind: "agent", id: a.agent },
      change: { kind: "areas", levels: { content: "none" } },
    });
    expect(await roleOf("agent", a.agent)).toEqual({
      source: "grant",
      id: AI_READ_PROPOSE_ROLE_ID,
      name: "Normal",
      state: "customised",
    });
    expect(await holderIn(AI_READ_PROPOSE_ROLE_ID, a.agent)).toMatchObject({
      match: "lineage",
      state: "customised",
    });
  });

  // Rules out: a customised custom-role agent still showing the role's name
  // as if it held it (research gap 3), and a role with spaces read without
  // its place. Reverting the comparison leaves it `holds`.
  it("a custom role with spaces holds in them; changed, it is customised", async () => {
    const a = await soloAgent();
    const sales = randomUUID();
    const role = await savedRole(["entity.*.read", "document.read"], [sales]);
    await as(OWNER).change({
      holder: { kind: "agent", id: a.agent },
      change: { kind: "role", roleId: role },
    });
    expect(await roleOf("agent", a.agent)).toMatchObject({
      source: "grant",
      id: role,
      name: `Role ${role.slice(0, 8)}`,
      state: "holds",
    });
    await as(OWNER).change({
      holder: { kind: "agent", id: a.agent },
      change: { kind: "areas", levels: { content: "none" } },
    });
    expect(await roleOf("agent", a.agent)).toMatchObject({
      id: role,
      state: "customised",
    });
    // Its place moved (another space): customised too.
    const b = await soloAgent();
    await as(OWNER).change({
      holder: { kind: "agent", id: b.agent },
      change: { kind: "role", roleId: role },
    });
    await h.client!.query(
      `update grants set workspace_ids = $2 where api_key_id = $1 and revoked_at is null`,
      [b.live, `{${randomUUID()}}`]
    );
    expect(await roleOf("agent", b.agent)).toMatchObject({
      id: role,
      state: "customised",
    });
  });

  // Rules out: an agent clipped under its computer read as customised (it
  // never was) or as holding the role (it does not). Reverting the clip
  // comparison reads `customised`.
  it("a hosted agent clipped under its computer is narrowed, its role kept", async () => {
    const w = await world();
    await as(OWNER).change({
      holder: { kind: "agent", id: w.agent },
      change: {
        kind: "role",
        presetId: AI_READ_SUGGEST_ROLE_ID,
        raiseComputer: true,
      },
    });
    await as(OWNER).change({
      holder: { kind: "computer", id: w.mac },
      change: { kind: "areas", levels: { records: "see" } },
    });
    expect((await liveRows(w.agentKey)).length).toBeGreaterThan(0);
    expect(await roleOf("agent", w.agent)).toMatchObject({
      source: "grant",
      id: AI_READ_SUGGEST_ROLE_ID,
      state: "narrowed",
    });
    expect(await holderIn(AI_READ_SUGGEST_ROLE_ID, w.agent)).toMatchObject({
      match: "lineage",
      state: "narrowed",
    });
  });

  // Rules out: dropping value matching for grants minted before 0561 (they
  // would read as Custom), and value-matching a grant that HAS lineage.
  it("a legacy grant without lineage is still matched by value", async () => {
    const legacy = `legacy-${randomUUID()}`;
    await addUser(legacy, {
      userType: "agent",
      agentType: "claude-code",
      createdBy: OWNER,
      name: "Legacy",
    });
    const key = await addKey(legacy, "legacy@laptop");
    await grant(key, legacy, ["view.read", "entity.*.read", "document.read"]);
    expect(await roleOf("agent", legacy)).toEqual({
      source: "grant",
      id: "read-only-site",
      name: "Read-only site",
      state: "holds",
    });
    expect(await holderIn("read-only-site", legacy)).toMatchObject({
      match: "value",
      state: "holds",
    });
  });

  // Rules out: a console that joins two reads to name a holder's role. Each
  // holder kind carries `role` from the one read: a computer and its device,
  // an app, a person's key (grant roles), a member (pod role, or with
  // `space` their space role).
  it("access.list carries the role of every holder kind", async () => {
    const SITE = ["entity.*.read", "document.read", "view.read"];
    const site = {
      source: "grant",
      id: "read-only-site",
      name: "Read-only site",
      state: "holds",
    };
    // A computer and its device.
    const mac = `mac-${randomUUID()}`;
    await addUser(mac, {
      userType: "agent",
      agentType: "machine",
      createdBy: OWNER,
      name: "Studio",
    });
    await grant(await addKey(mac, "Studio worker"), mac, SITE);
    const device = randomUUID();
    await h.client!.query(
      `insert into devices (id, owner_user_id, belongs_to, kind, name,
         principal_user_id, connection, capability_reports, labels)
       values ($1, $2, 'person', 'computer', 'Studio', $3, '{"mode":"manual"}',
         '{}', '{}')`,
      [device, OWNER, mac]
    );
    // An app through its own agent.
    const appAgent = `app-agent-${randomUUID()}`;
    await addUser(appAgent, { userType: "agent", name: "Site app" });
    await grant(await addKey(appAgent, "site app"), appAgent, SITE);
    const appId = `app-${randomUUID().slice(0, 8)}`;
    await h.client!.query(
      `insert into apps (public_id, name, agent_user_id) values ($1, 'Site', $2)`,
      [appId, appAgent]
    );
    // A person's key.
    const personKey = await addKey(OWNER, "Owner site");
    await grant(personKey, OWNER, SITE);
    // Members: the owner, a pod admin, a member with a seat in a space.
    const space = randomUUID();
    for (const [user, podRole] of [
      [OWNER, "owner"],
      [ADMIN, "admin"],
      [OTHER, "member"],
    ] as const)
      await h.client!.query(
        `insert into pod_members (id, user_id, pod_role)
           select $1, $2, $3 where not exists
             (select 1 from pod_members where user_id = $2)`,
        [randomUUID(), user, podRole]
      );
    await h.client!.query(
      `insert into workspace_members (id, workspace_id, user_id, role)
         values ($1, $2, $3, 'editor')`,
      [randomUUID(), space, OTHER]
    );

    expect(await roleOf("computer", mac)).toEqual(site);
    expect(await roleOf("device", device)).toEqual(site);
    expect(await roleOf("app", appId)).toEqual(site);
    expect(await roleOf("agent", appAgent)).toBeUndefined(); // reads as its app
    expect(await roleOf("key", personKey)).toEqual(site);
    // Pod roles through THE reader (mocked here: ADMIN is the pod admin).
    expect(await roleOf("member", ADMIN)).toEqual({
      source: "pod",
      role: "admin",
    });
    expect(await roleOf("member", OTHER)).toEqual({
      source: "pod",
      role: "member",
    });
    // With a space: a seat there names its role; a pod admin with no seat
    // keeps theirs; anyone else with no seat there holds none.
    expect(await roleOf("member", OTHER, { space })).toEqual({
      source: "space",
      role: "editor",
    });
    expect(await roleOf("member", ADMIN, { space })).toEqual({
      source: "pod",
      role: "admin",
    });
    expect(await roleOf("member", OWNER, { space })).toBeNull();
    // Access that equals no role names none.
    const w = await world();
    expect(await roleOf("computer", w.mac)).toBeNull();
  });
});

// D2 (founder, 22 Dec 2026): "Also update the N agents that hold it". Holds is
// decided against the role BEFORE the edit; the write is the role door's.
describe("grantRoles.reapply: a role edit reaches the agents that hold it", () => {
  const roles = () =>
    grantRolesRouter.createCaller({
      db: h.db,
      authenticated: true,
      userId: ADMIN,
      session: { identity: { id: ADMIN } },
    } as never);
  const BEFORE = ["document.read", "entity.*.read"];
  const AFTER = ["document.read", "entity.*.read", "view.read"];
  const edit = (id: string) =>
    roles().update({
      id,
      name: `Role ${id.slice(0, 8)}`,
      grant: { permissions: AFTER },
    });
  const give = (agent: string, roleId: string, where?: string[]) =>
    as(OWNER).change({
      holder: { kind: "agent", id: agent },
      change: { kind: "role", roleId, ...(where ? { where } : {}) },
    });
  const perms = async (keyId: string) =>
    [...(await liveRows(keyId))[0]!.permissions].sort();

  // Rules out: counting holders after the write (every one reads customised,
  // `holds: 0`), sweeping a customised agent into the new role, and a
  // reapply that loses lineage or the agent's own spaces.
  it("writes the agents that held it, keeps their lineage and spaces, leaves a customised one", async () => {
    const role = await savedRole(BEFORE, null);
    const holder = await soloAgent();
    const custom = await soloAgent();
    const ops = randomUUID();
    await give(holder.agent, role, [ops]);
    await give(custom.agent, role);
    await as(OWNER).change({
      holder: { kind: "agent", id: custom.agent },
      change: { kind: "areas", levels: { content: "none" } },
    });
    const customised = await perms(custom.live);

    const saved = await edit(role);
    expect(saved.holders).toEqual({ holds: 1, customised: 1, narrowed: 0 });
    // The edit alone changes no agent.
    expect(await perms(holder.live)).toEqual(BEFORE);

    const res = await roles().reapply({
      id: role,
      previous: { permissions: BEFORE },
    });
    expect(res).toEqual({ updated: 1, proposed: 0, failed: [] });
    for (const key of [holder.live, holder.off]) {
      const [row] = await liveRows(key);
      expect([...row!.permissions].sort()).toEqual(AFTER);
      expect(row!.role_id).toBe(role);
      expect(row!.workspace_ids).toEqual([ops]);
    }
    expect(await perms(custom.live)).toEqual(customised);
  });

  // Rules out: a second write path that skips the governance check of an AI
  // still held by its capabilities.
  it("an agent held by its capabilities is proposed, nothing written", async () => {
    const role = await savedRole(BEFORE, null);
    const a = await soloAgent();
    await h.client!.query(
      `update grants set role_id = $2, permissions = $3 where api_key_id in ($1, $4)`,
      [a.live, role, `{${BEFORE.join(",")}}`, a.off]
    );
    await edit(role);
    h.perm = { granted: false, proposalId: "prop-reapply" };

    const res = await roles().reapply({
      id: role,
      previous: { permissions: BEFORE },
    });
    expect(res).toEqual({ updated: 0, proposed: 1, failed: [] });
    expect(await perms(a.live)).toEqual(BEFORE);
  });

  it("a role no agent holds writes nothing", async () => {
    const role = await savedRole(BEFORE, null);
    expect((await edit(role)).holders).toEqual({
      holds: 0,
      customised: 0,
      narrowed: 0,
    });
    h.filed = [];
    const res = await roles().reapply({
      id: role,
      previous: { permissions: BEFORE },
    });
    expect(res).toEqual({ updated: 0, proposed: 0, failed: [] });
    expect(h.filed).toEqual([]);
    expect(h.applied).toEqual([]);
  });
});
