/**
 * The READ SNAPSHOT (`read-snapshot.ts`) keeps ONE governance ladder for the
 * agent × work matrix: every dry run through the snapshot must answer exactly
 * what the same dry run answers on the real handle — while identical reads
 * hit the database once. And it can never write.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { PgSelectBase, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import {
  createReadSnapshot,
  dryRunAgentGovernanceDecision,
} from "./resolve-agent-governance-decision.js";

let pg: PGlite;

let db: any;

const HUMAN = "11111111-1111-4111-8111-111111111111";
const AGENT_A = "22222222-2222-4222-8222-222222222222";
const AGENT_B = "33333333-3333-4333-8333-333333333333";
const COMPUTER = "44444444-4444-4444-8444-444444444444";
const WS_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WS_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    CREATE TABLE users (
      id text PRIMARY KEY, user_type text NOT NULL DEFAULT 'human',
      agent_metadata jsonb, agent_type text, host_user_id text
    );
    CREATE TABLE workspaces (id uuid PRIMARY KEY, settings jsonb, workspace_type text);
    CREATE TABLE entities (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL,
      document_id uuid, deleted_at timestamptz
    );
    CREATE TYPE governance_principal AS ENUM ('agent','any','class');
    CREATE TYPE governance_scope AS ENUM ('workspace','pod');
    CREATE TYPE governance_target AS ENUM ('action','profile','capability','connection');
    CREATE TYPE governance_verdict AS ENUM ('auto','propose');
    CREATE TABLE governance_rules (
      posture text, -- 0536
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      principal_kind governance_principal NOT NULL, agent_user_id text, principal_class text,
      scope_kind governance_scope NOT NULL, workspace_id uuid,
      target_kind governance_target NOT NULL, target_pattern text NOT NULL, target_profile text,
      verdict governance_verdict NOT NULL, source_proposal_id uuid, created_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz, expires_at timestamptz,
      revoked_reason text,
      -- 0420: a rule naming one object at one version
      target_subject_id uuid,
      target_subject_version integer,
      principal_owner_id text
    );
    CREATE TABLE governance_ceilings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      principal_kind text NOT NULL, agent_user_id text, principal_class text,
      scope_kind text NOT NULL, workspace_id uuid, axis text NOT NULL,
      limit_value integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      revoked_at timestamptz, expires_at timestamptz, subject_type text, subject_id text
    );
    CREATE TABLE events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), agent_user_id text,
      is_agent boolean, ceiling_exempt boolean, proposal_id uuid, timestamp timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO users (id, user_type) VALUES ('${HUMAN}', 'human');
    INSERT INTO users (id, user_type, agent_type) VALUES ('${COMPUTER}', 'agent', 'machine');
    INSERT INTO users (id, user_type, agent_type) VALUES ('${AGENT_A}', 'agent', 'claude-code');
    INSERT INTO users (id, user_type, agent_type, host_user_id, agent_metadata)
      VALUES ('${AGENT_B}', 'agent', 'codex', '${COMPUTER}', '{"writesRequireProposal": true}');
    INSERT INTO workspaces (id, settings, workspace_type) VALUES ('${WS_1}', '{}', 'standard'), ('${WS_2}', '{}', 'standard');
    -- A mix the ladder must rank: an agent rule, a workspace rule, a class row, the pod default.
    INSERT INTO governance_rules (principal_kind, agent_user_id, scope_kind, target_kind, target_pattern, verdict, created_by)
      VALUES ('agent', '${AGENT_A}', 'pod', 'action', 'entity.update', 'auto', 'x');
    INSERT INTO governance_rules (principal_kind, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
      VALUES ('any', 'workspace', '${WS_2}', 'action', 'entity.create', 'propose', 'x');
    INSERT INTO governance_rules (principal_kind, principal_class, scope_kind, target_kind, target_pattern, verdict, created_by)
      VALUES ('class', 'machine', 'pod', 'action', 'entity.*', 'propose', 'x');
    INSERT INTO governance_rules (principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
      VALUES ('any', 'pod', 'action', '@reversible', 'auto', 'x');
  `);
  db = drizzle(pg);
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

const CASES = (() => {
  const out: Array<{
    agentUserId: string;
    workspaceId: string | null;
    action: string;
  }> = [];
  for (const agentUserId of [AGENT_A, AGENT_B])
    for (const workspaceId of [null, WS_1, WS_2])
      for (const action of [
        "entity.create",
        "entity.update",
        "entity.delete",
        "entity.transition",
        "document.update",
      ])
        out.push({ agentUserId, workspaceId, action });
  return out;
})();

const ask = (handle: unknown, c: (typeof CASES)[number]) =>
  dryRunAgentGovernanceDecision({
    db: handle as never,
    userId: HUMAN,
    agentUserId: c.agentUserId,
    workspaceId: c.workspaceId,
    action: c.action,
    door: "chat",
  });

describe("createReadSnapshot", () => {
  it("answers every dry run exactly as the real handle does", async () => {
    expect(CASES.length).toBe(30); // non-vacuity
    const direct = [];
    for (const c of CASES) direct.push(await ask(db, c));
    const snap = createReadSnapshot(db);
    const through = await Promise.all(CASES.map((c) => ask(snap.db, c)));
    expect(through).toEqual(direct);
    // The mix is real: the cases do not all agree.
    expect(new Set(direct.map((d) => d.outcome)).size).toBeGreaterThan(1);
  });

  it("identical reads hit the database once", async () => {
    const snap = createReadSnapshot(db);
    await Promise.all(CASES.map((c) => ask(snap.db, c)));
    const first = snap.stats();
    expect(first.hits).toBeGreaterThan(first.queries);
    // Asking everything again costs nothing.
    await Promise.all(CASES.map((c) => ask(snap.db, c)));
    expect(snap.stats().queries).toBe(first.queries);
  });

  it("keys a read by what built it, never by building its SQL", async () => {
    const toSQL = vi.spyOn(PgSelectBase.prototype, "toSQL");
    try {
      const snap = createReadSnapshot(db);
      await Promise.all(CASES.map((c) => ask(snap.db, c)));
      expect(snap.stats().hits).toBeGreaterThan(0); // non-vacuity
      expect(toSQL).not.toHaveBeenCalled();
    } finally {
      toSQL.mockRestore();
    }
  });

  it("a read with other inputs is another read, even on a builder changed after it was made", async () => {
    const usersT = pgTable("users", {
      id: text("id").primaryKey(),
      agentType: text("agent_type"),
    });
    const snap = createReadSnapshot(db);
    const s = snap.db as typeof db;
    const typeOf = async (id: string) =>
      (
        await s
          .select({ t: usersT.agentType })
          .from(usersT)
          .where(eq(usersT.id, id))
      )[0]?.t;
    expect(await typeOf(AGENT_A)).toBe("claude-code");
    expect(await typeOf(AGENT_B)).toBe("codex");
    expect(await typeOf(AGENT_A)).toBe("claude-code");
    // A Drizzle builder changes in place: the read is what it holds when
    // awaited, not what it held when made.
    expect(
      (await s.select({ id: usersT.id }).from(usersT).$dynamic()).length
    ).toBe(4);
    const q = s.select({ id: usersT.id }).from(usersT).$dynamic();
    q.where(eq(usersT.id, COMPUTER));
    expect(await q).toEqual([{ id: COMPUTER }]);
    expect(snap.stats()).toEqual({ queries: 4, hits: 1 });
  });

  it("holds one instant for the whole request: a later now() is the same read, another offset is not", async () => {
    const rulesT = pgTable("governance_rules", {
      id: text("id").primaryKey(),
      expiresAt: timestamp("expires_at", { mode: "date", withTimezone: true }),
      createdAt: timestamp("created_at", { mode: "date", withTimezone: true }),
    });
    const snap = createReadSnapshot(db);
    const s = snap.db as typeof db;
    const live = () =>
      s
        .select({ id: rulesT.id })
        .from(rulesT)
        .where(or(isNull(rulesT.expiresAt), gt(rulesT.expiresAt, new Date())));
    const since = (ms: number) =>
      s
        .select({ id: rulesT.id })
        .from(rulesT)
        .where(and(gt(rulesT.createdAt, new Date(Date.now() - ms))));
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const first = await live();
      await since(86_400_000);
      expect(snap.stats()).toEqual({ queries: 2, hits: 0 });
      // Ten minutes into the request: still the snapshot's instant (keyed
      // against the snapshot's birth, both were read again).
      vi.setSystemTime(Date.now() + 10 * 60_000);
      expect(await live()).toBe(first);
      await since(86_400_000);
      expect(snap.stats()).toEqual({ queries: 2, hits: 2 });
      // Another offset is another question.
      await since(3_600_000);
      expect(snap.stats().queries).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("can never write", () => {
    const snap = createReadSnapshot(db);
    expect(() => snap.db.insert).toThrow(/only reads/);
    expect(() => snap.db.transaction).toThrow(/only reads/);
  });
});
