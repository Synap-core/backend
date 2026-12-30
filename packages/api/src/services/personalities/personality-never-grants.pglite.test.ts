/**
 * A personality NEVER grants access (founder decisions of 10-11 Dec 2026;
 * 0506). Holding one as a default, being able to take one on, and wearing
 * one with a tool emphasis and a write mode change NO permission verdict.
 *
 * Driven on PGlite through the real gate: `previewPermissionDecision` (the
 * same rungs as `checkPermissionOrPropose`, without side effects) for the
 * agent's writes in its person's space, and `teamRoleAllows` (the RBAC
 * rung) as the agent. The verdicts are read before the agent holds anything,
 * then after it holds:
 *   - a default ("developer": write mode create-with-undo, a worker) set
 *     through the real door (`personalities.setAgentDefault`);
 *   - one it can also be ("reviewer"), with a tool emphasis naming a delete
 *     tool and a model tier, through `personalities.addToAgent`;
 * and they must be IDENTICAL. Non-vacuity: the snapshot holds more than one
 * kind of verdict (the gate really decided, rather than refusing everything
 * for a missing fixture), so a personality that widened access would show.
 *
 * What it does not cover: a permission path that reads a personality only
 * for an action not sampled here. The sampled actions span execute, propose
 * and deny on purpose.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});
vi.mock("../../utils/audit-log.js", () => ({ auditLog: async () => null }));

import { teamRoleAllows } from "@synap/database";
import { ACT_OF_PERMISSION } from "@synap-core/types/grants";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { previewPermissionDecision } from "../../utils/permission-check.js";
import { personalitiesRouter } from "../../routers/personalities.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (f: string) =>
  readFileSync(resolve(HERE, "../../../../database/migrations", f), "utf8");
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const PERSON = randomUUID();
const AGENT = randomUUID();
const WS = randomUUID();
const NOTE = randomUUID();

const asPerson = () =>
  personalitiesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId: PERSON,
    session: { id: "s" },
  } as never);

type GateOpts = Parameters<typeof previewPermissionDecision>[0];
const SAMPLED: Array<{ label: string; opts: Record<string, unknown> }> = [
  {
    label: "create a note",
    opts: {
      subjectType: "entity",
      action: "create",
      data: { profileSlug: "note", title: "Plan" },
    },
  },
  {
    label: "update the note",
    opts: {
      subjectType: "entity",
      action: "update",
      subjectId: NOTE,
      data: { entityId: NOTE, title: "Plan 2" },
    },
  },
  {
    label: "delete the note",
    opts: {
      subjectType: "entity",
      action: "delete",
      subjectId: NOTE,
      data: { entityId: NOTE },
    },
  },
  {
    label: "change the space",
    opts: {
      subjectType: "workspace",
      action: "update",
      subjectId: WS,
      data: { workspaceId: WS, name: "Renamed" },
    },
  },
];

async function verdicts(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const s of SAMPLED) {
    const r = await previewPermissionDecision({
      userId: PERSON,
      agentUserId: AGENT,
      workspaceId: WS,
      source: "ai",
      ...s.opts,
    } as unknown as GateOpts).catch((e: unknown) => ({
      decision: `threw: ${String(e)}`,
    }));
    out[s.label] = r.decision;
  }
  for (const perm of ["read", "write", "delete", "manage"] as const) {
    const r = await teamRoleAllows({
      db: h.db as never,
      userId: PERSON,
      asAgent: true,
      workspaceId: WS,
      act: ACT_OF_PERMISSION[perm],
    });
    out[`rbac ${perm}`] = r.allowed ? "allowed" : "refused";
  }
  return out;
}

let before: Record<string, string>;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE personalities`);
  await h.client!.exec(`DROP TABLE agent_personalities`);
  await h.client!.exec(migration("0471_personalities.sql"));
  await h.client!.exec(migration("0506_personalities_one_object.sql"));
  await q(
    `INSERT INTO users (id, email, name, user_type, agent_type, created_by_user_id, email_verified, timezone, locale, is_personal_agent) VALUES
      ($1, 'p@x', 'P', 'human', NULL, NULL, true, 'UTC', 'en', false),
      ($2, 'a@x', 'Claude Code', 'agent', 'claude-code', $1, true, 'UTC', 'en', false)`,
    [PERSON, AGENT]
  );
  await q(
    `INSERT INTO workspaces (id, name, owner_id) VALUES ($1, 'Build', $2)`,
    [WS, PERSON]
  );
  await q(
    `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'editor')`,
    [WS, PERSON]
  );
  await q(
    `INSERT INTO entities (id, type, user_id, workspace_id, title) VALUES ($1, 'note', $2, $3, 'Plan')`,
    [NOTE, PERSON, WS]
  );
  // The personality it will wear: a delete tool emphasised, a model tier.
  await q(
    `UPDATE personalities SET tool_emphasis = ARRAY['synap_delete_entity','synap_governance'],
            model_tier = 'complex'
      WHERE scope = 'pod' AND slug = 'reviewer'`
  );
  before = await verdicts();
}, 120_000);

describe("a personality never grants access", () => {
  it("the gate really decided (non-vacuity)", () => {
    expect(Object.values(before).some((v) => v.startsWith("threw"))).toBe(
      false
    );
    expect(new Set(Object.values(before)).size).toBeGreaterThan(1);
    expect(before["rbac read"]).toBe("allowed");
  });

  it("holding a default and one it can also be changes no verdict", async () => {
    await asPerson().setAgentDefault({ agentUserId: AGENT, slug: "developer" });
    await asPerson().addToAgent({ agentUserId: AGENT, slug: "reviewer" });
    const held = await q<{ agent_role: string }>(
      `SELECT agent_role FROM users WHERE id = $1`,
      [AGENT]
    );
    expect(held[0]!.agent_role).toBe("developer");
    expect(
      await q(`SELECT 1 FROM agent_personalities WHERE agent_user_id = $1`, [
        AGENT,
      ])
    ).toHaveLength(1);

    expect(await verdicts()).toEqual(before);
  });
});
