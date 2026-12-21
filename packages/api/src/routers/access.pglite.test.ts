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
 *     agents once (never widens them).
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
  checkPermissionOrPropose: async () => h.perm,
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
import { accessRouter } from "./access.js";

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
});

beforeEach(() => {
  h.perm = { granted: true };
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
