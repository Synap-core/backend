/**
 * The agent row projection, through `agentUsers.list` and `.roster` (the Hub
 * and MCP rosters are the same read), on PGlite with the REAL router and every @synap/database table.
 *
 * Ana and Bo share a space; Carl is in none; an admin is in the shared space
 * and runs the pod. Every private field is first read WHOLE by the admin and
 * by Bo (so a blank below is a withheld value, not a missing one), then as
 * Ana reads Bo's agent.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { agentCapabilitiesToDraft } from "@synap-core/types/grants";
import { agentUsersRouter } from "./agent-users.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../context.js";

const ANA = randomUUID();
const BO = randomUUID();
const CARL = randomUUID();
const ADMIN = randomUUID();
const ANA_AGENT = randomUUID();
const BO_AGENT = randomUUID();
/** Bo's agent, running on Ana's computer. */
const BO_ON_ANAS = randomUUID();
const CARL_AGENT = randomUUID();
const ORPHAN = randomUUID();
const POD_OWN = randomUUID();
/** Nobody made it, but one of its keys acts for Ana. */
const ACTS_FOR_ANA = randomUUID();
const ANA_MACHINE = randomUUID();
const BO_MACHINE = randomUUID();

const METADATA = {
  agentType: "claude-code",
  description: "Writes the reports",
  capabilities: ["entity.*.write"],
  pushDailyLimit: 5,
};

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const caller = (userId: string) =>
  agentUsersRouter.createCaller({
    authenticated: true,
    userId,
  } as unknown as Context);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, name] of [
    [ANA, "Ana"],
    [BO, "Bo"],
    [CARL, "Carl"],
    [ADMIN, "Root"],
  ]) {
    await q(
      `insert into users (id, email, name, user_type, timezone) values ($1, $2, $3, 'human', 'UTC')`,
      [id, `${name}@x.test`, name]
    );
  }
  const agent = async (
    id: string,
    owner: string | null,
    name: string,
    opts: { type?: string; host?: string; via?: string } = {}
  ) => {
    await q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id, host_seat, created_via, agent_metadata, timezone)
       values ($1, $2, $3, 'agent', $4, $5, $6, $7, $8, $9::jsonb, 'UTC')`,
      [
        id,
        `${id}@x.test`,
        name,
        opts.type ?? "claude-code",
        owner,
        opts.host ?? null,
        opts.host ? "seat-1" : null,
        opts.via ?? "cli",
        JSON.stringify(METADATA),
      ]
    );
  };
  await agent(ANA_MACHINE, ANA, "Ana's box", { type: "machine" });
  await agent(BO_MACHINE, BO, "Bo's box", { type: "machine" });
  await agent(ANA_AGENT, ANA, "Ana's agent", { host: ANA_MACHINE });
  await agent(BO_AGENT, BO, "Bo's agent", { host: BO_MACHINE });
  await agent(BO_ON_ANAS, BO, "Bo's guest", { host: ANA_MACHINE });
  await agent(CARL_AGENT, CARL, "Carl's agent");
  await agent(ORPHAN, null, "Nobody's agent");
  await agent(POD_OWN, null, "Pod agent", { type: "meta", via: "system" });
  await agent(ACTS_FOR_ANA, null, "Ana's helper");
  const key = (agentId: string, linkedTo: string) =>
    q(
      `insert into api_keys (id, user_id, key_type, linked_user_id, is_active, last_used_at, instance_id, instance_label, created_at)
       values ($1, $2, 'hub_inbound', $3, true, now(), 'mbp', 'Bo-MacBook', now())`,
      [randomUUID(), agentId, linkedTo]
    );
  await key(BO_AGENT, BO);
  await key(ACTS_FOR_ANA, ANA);
  const space = async (slug: string | null, members: string[][]) => {
    const id = randomUUID();
    await q(
      `insert into workspaces (id, owner_id, name, system_slug, settings) values ($1, $2, 'space', $3, '{}'::jsonb)`,
      [id, ADMIN, slug]
    );
    for (const [user, role] of members) {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
        [randomUUID(), id, user, role]
      );
    }
  };
  await space("pod-admin", [[ADMIN, "admin"]]);
  await space(null, [
    [ANA, "editor"],
    [BO, "editor"],
    [ADMIN, "owner"],
  ]);
}, 120_000);

const list = (userId: string) =>
  caller(userId).list({ includeComputers: false });
const listed = async (userId: string, agentId: string) => {
  const row = (await list(userId)).find((r) => r.id === agentId);
  if (!row) throw new Error(`no row for ${agentId}`);
  return row;
};
const handoff = async (userId: string, agentId: string) => {
  const row = (await caller(userId).roster()).agents.find(
    (a) => a.agentUserId === agentId
  );
  if (!row) throw new Error(`no row for ${agentId}`);
  return row;
};

/** Every field of a list row that is its person's alone. */
const PRIVATE = [
  "email",
  "hostComputer",
  "hostUserId",
  "hostSeat",
  "host",
  "hostLabel",
  "pushDailyLimit",
] as const;

describe("which agents a person reads", () => {
  it("never an agent of nobody or of a person in no space", async () => {
    const ids = (await list(ANA)).map((r) => r.id).sort();
    expect(ids).toEqual(
      [ANA_AGENT, BO_AGENT, BO_ON_ANAS, POD_OWN, ACTS_FOR_ANA].sort()
    );
    const roster = (await caller(ANA).roster()).agents.map(
      (a) => a.agentUserId
    );
    expect(roster).not.toContain(ORPHAN);
    expect(roster).not.toContain(CARL_AGENT);
  });

  it("their own, even with no space", async () => {
    expect((await list(CARL)).map((r) => r.id).sort()).toEqual(
      [CARL_AGENT, POD_OWN].sort()
    );
  });

  it("a pod admin reads them all", async () => {
    const ids = (await list(ADMIN)).map((r) => r.id);
    expect(ids).toContain(ORPHAN);
    expect(ids).toContain(CARL_AGENT);
  });
});

describe("what a person reads of a teammate's agent", () => {
  it("its person and a pod admin read every private field", async () => {
    for (const reader of [BO, ADMIN]) {
      const row = await listed(reader, BO_AGENT);
      for (const field of PRIVATE) {
        expect(row[field], field).toBeTruthy();
      }
      expect(row.agentMetadata).toMatchObject(METADATA);
    }
  });

  it("a teammate reads none of them", async () => {
    const row = await listed(ANA, BO_AGENT);
    for (const field of PRIVATE) {
      expect(row[field], field).toBeNull();
    }
    expect(row.assignments).toEqual([]);
    expect(row.binding).toBeNull();
    expect(row.pendingProposalId).toBeNull();
    expect(row.approveUrl).toBeNull();
    expect(row.agentMetadata).toEqual({
      agentType: "claude-code",
      description: "Writes the reports",
      capabilities: METADATA.capabilities,
    });
  });

  it("a restricted agent never reads as unrestricted", async () => {
    const row = await listed(ANA, BO_AGENT);
    const limits = (row.agentMetadata as { capabilities?: string[] } | null)
      ?.capabilities;
    // THE reader every client's limits go through: missing means everything.
    expect(agentCapabilitiesToDraft(limits).permissions).not.toContain("*");
  });

  it("and enough to recognise it: its name, whose it is, whether it is live", async () => {
    const row = await listed(ANA, BO_AGENT);
    expect(row.name).toBe("Bo's agent");
    expect(row.createdByUserId).toBe(BO);
    expect(row.lastSeenAt).toBeTruthy();
  });

  it("an agent that acts for the reader is theirs", async () => {
    expect((await listed(ANA, ACTS_FOR_ANA)).email).toBeTruthy();
  });

  it("the roster names no computer of theirs, and keeps the reader's own", async () => {
    expect((await handoff(ADMIN, BO_AGENT)).computer?.name).toBeTruthy();
    const theirs = await handoff(ANA, BO_AGENT);
    expect(theirs.computer).toBeNull();
    expect(theirs.lastSeenOn).toBeNull();
    expect(theirs.open).toBeNull();
    // On Ana's own computer: she knows what runs there.
    expect((await handoff(ANA, BO_ON_ANAS)).computer?.agentUserId).toBe(
      ANA_MACHINE
    );
    expect((await listed(ANA, BO_ON_ANAS)).hostComputer?.id).toBe(ANA_MACHINE);
    expect((await listed(ANA, BO_ON_ANAS)).email).toBeNull();
    expect((await handoff(ANA, ANA_AGENT)).computer).not.toBeNull();
  });
});
