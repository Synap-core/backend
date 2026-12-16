/**
 * REAL-POSTGRES (PGlite) test for migration 0530 — one agent per program per
 * computer (orchestration round, lane L5): the role leaves the agent identity
 * index.
 *
 * Pinned: on a pod at 0395 with no role-only duplicates, the migration runs
 * twice, drops 0395's (person, program, computer, seat, role) index and builds
 * the (person, program, computer, seat) one; afterwards a second agent of the
 * same program in the same place is refused whatever its role, while another
 * OS user, another computer and computers themselves stay free. On a pod with
 * role-only duplicates it NEVER fails the update (a failed migration stops
 * the update engine for good): it keeps 0395's index and creates nothing.
 * The retry (`ensureAgentPlaceIndex`, run at boot and when an agent is
 * removed) names the groups while they remain, and swaps the index, the
 * same one the migration builds, once none does.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  agentPlaceGroups,
  ensureAgentPlaceIndex,
} from "./utils/agent-place-index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0530 = read("0530_one_agent_per_program_per_computer.sql");
const M0395_INDEX = read("0395_agents_inside_a_computer.sql").match(
  /CREATE UNIQUE INDEX IF NOT EXISTS idx_users_service_agent_identity_unique[\s\S]*?;/
)![0];
const BASELINE = read("0000_baseline_schema.sql");
const USERS_BLOCK = BASELINE.slice(
  BASELINE.indexOf("-- ─── 1. users"),
  BASELINE.indexOf("-- ─── 2. workspaces")
);

/** What 0038 / 0228 / 0320 added to users that the baseline's block predates (as migrations-0395's test). */
const AGENT_COLUMNS = `
  ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "agent_type" text;
  ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "agent_template" text;
  ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_personal_agent" boolean DEFAULT false;
  ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "created_by_user_id" text;
  ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "host_user_id" text;
`;

const indexes = async (pg: PGlite) =>
  (
    await pg.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'users'`
    )
  ).rows.map((r) => r.indexname);

/** A pod at 0395: the person, devbox, and Claude Code + Codex on it. */
async function podAt0395(): Promise<PGlite> {
  const pg = new PGlite();
  await pg.exec(USERS_BLOCK);
  await pg.exec(AGENT_COLUMNS);
  await pg.exec(M0395_INDEX);
  await pg.exec(`
    INSERT INTO users (id, email, user_type, agent_type, created_by_user_id, host_user_id, host_seat, agent_role) VALUES
      ('p', 'p@x', 'human', NULL, NULL, NULL, NULL, NULL),
      ('m-devbox', 'm@x', 'agent', 'machine', 'p', NULL, NULL, NULL),
      ('a-cc', 'a1@x', 'agent', 'claude-code', 'p', 'm-devbox', 'antoine', NULL),
      ('a-crm', 'a2@x', 'agent', 'claude-code', 'p', 'm-devbox', 'agent', 'crm-worker'),
      ('a-codex', 'a3@x', 'agent', 'codex', 'p', 'm-devbox', 'antoine', 'reviewer');
  `);
  return pg;
}

const insertAgent = (
  pg: PGlite,
  id: string,
  opts: { seat?: string | null; role?: string | null; host?: string | null }
) =>
  pg.query(
    `INSERT INTO users (id, email, user_type, agent_type, created_by_user_id, host_user_id, host_seat, agent_role)
     VALUES ($1, $1 || '@x', 'agent', 'claude-code', 'p', $2, $3, $4)`,
    [
      id,
      opts.host === undefined ? "m-devbox" : opts.host,
      opts.seat ?? null,
      opts.role ?? null,
    ]
  );

describe("migration 0530 — one agent per program per computer", () => {
  it("swaps the identity index for the place index, twice", async () => {
    const pg = await podAt0395();
    await pg.exec(M0530);
    await pg.exec(M0530);
    const idx = await indexes(pg);
    expect(idx).toContain("idx_users_service_agent_place_unique");
    expect(idx).not.toContain("idx_users_service_agent_identity_unique");
    // Nothing moved: the roles are still each agent's default.
    const { rows } = await pg.query<{ id: string; agent_role: string | null }>(
      `SELECT id, agent_role FROM users WHERE agent_role IS NOT NULL ORDER BY id`
    );
    expect(rows).toEqual([
      { id: "a-codex", agent_role: "reviewer" },
      { id: "a-crm", agent_role: "crm-worker" },
    ]);
    await pg.close();
  });

  it("afterwards a role no longer makes a second agent in the same place", async () => {
    const pg = await podAt0395();
    // Before 0530: another role on the same computer and OS user is another agent.
    await insertAgent(pg, "a-before", { seat: "antoine", role: "dev-worker" });
    await pg.exec(`DELETE FROM users WHERE id = 'a-before'`);
    await pg.exec(M0530);
    await expect(
      insertAgent(pg, "a-dev", { seat: "antoine", role: "dev-worker" })
    ).rejects.toThrow(/idx_users_service_agent_place_unique/);
    await expect(
      insertAgent(pg, "a-plain", { seat: "agent", role: null })
    ).rejects.toThrow(/idx_users_service_agent_place_unique/);
    // Another OS user, another computer (or none) and a computer stay free.
    await insertAgent(pg, "a-other-seat", { seat: "ops", role: "crm-worker" });
    await insertAgent(pg, "a-nohost", { host: null });
    await expect(insertAgent(pg, "a-nohost-2", { host: null })).rejects.toThrow(
      /idx_users_service_agent_place_unique/
    );
    await pg.exec(
      `INSERT INTO users (id, email, user_type, agent_type, created_by_user_id) VALUES ('m-2', 'm2@x', 'agent', 'machine', 'p')`
    );
    await pg.close();
  });

  it("on a pod with role-only duplicates it never fails: it keeps 0395's index and creates nothing", async () => {
    const pg = await podAt0395();
    // Two jobs of Claude Code for the same OS user: allowed by 0395.
    await insertAgent(pg, "a-dev", { seat: "agent", role: "dev-worker" });
    await insertAgent(pg, "a-nohost-1", { host: null, role: "crm-worker" });
    await insertAgent(pg, "a-nohost-2", { host: null, role: null });
    await pg.exec(M0530);
    // Twice: a pod that updates again before tidying never fails either.
    await pg.exec(M0530);
    const idx = await indexes(pg);
    expect(idx).toContain("idx_users_service_agent_identity_unique");
    expect(idx).not.toContain("idx_users_service_agent_place_unique");
    // Nothing moved: every agent is still there, with its role.
    const { rows } = await pg.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM users WHERE user_type = 'agent'`
    );
    expect(rows[0]!.n).toBe(7);
    await pg.close();
  });

  it("the retry names the groups while they remain, then swaps for the migration's own index", async () => {
    const pg = await podAt0395();
    await insertAgent(pg, "a-dev", { seat: "agent", role: "dev-worker" });
    await insertAgent(pg, "a-nohost-1", { host: null, role: "crm-worker" });
    await insertAgent(pg, "a-nohost-2", { host: null, role: null });
    await pg.exec(M0530);
    const db = drizzle(pg);

    const held = await ensureAgentPlaceIndex(db as never);
    expect(held.state).toBe("held");
    expect(held.state === "held" && held.groups).toEqual([
      {
        personId: "p",
        program: "claude-code",
        computerId: "m-devbox",
        seat: "agent",
        agents: [
          { id: "a-crm", role: "crm-worker" },
          { id: "a-dev", role: "dev-worker" },
        ],
      },
      {
        personId: "p",
        program: "claude-code",
        computerId: null,
        seat: null,
        agents: [
          { id: "a-nohost-1", role: "crm-worker" },
          { id: "a-nohost-2", role: null },
        ],
      },
    ]);
    // Codex and the plain Claude Code of another OS user are not named.
    expect(JSON.stringify(held)).not.toContain("a-codex");
    expect(JSON.stringify(held)).not.toContain('"a-cc"');
    expect(await indexes(pg)).not.toContain(
      "idx_users_service_agent_place_unique"
    );

    // One group tidied: still held, by the other.
    await pg.exec(`DELETE FROM users WHERE id = 'a-dev'`);
    expect((await agentPlaceGroups(db as never)).length).toBe(1);
    expect((await ensureAgentPlaceIndex(db as never)).state).toBe("held");

    // None left: swapped, to exactly the index the migration builds.
    await pg.exec(`DELETE FROM users WHERE id = 'a-nohost-2'`);
    expect((await ensureAgentPlaceIndex(db as never)).state).toBe("swapped");
    expect((await ensureAgentPlaceIndex(db as never)).state).toBe("in_place");
    const idx = await indexes(pg);
    expect(idx).toContain("idx_users_service_agent_place_unique");
    expect(idx).not.toContain("idx_users_service_agent_identity_unique");
    const def = async (p: PGlite) =>
      (
        await p.query<{ indexdef: string }>(
          `SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_users_service_agent_place_unique'`
        )
      ).rows[0]!.indexdef;
    const clean = await podAt0395();
    await clean.exec(M0530);
    expect(await def(pg)).toBe(await def(clean));
    await expect(
      insertAgent(pg, "a-dev-again", { seat: "agent", role: "dev-worker" })
    ).rejects.toThrow(/idx_users_service_agent_place_unique/);
    await clean.close();
    await pg.close();
  });

  it("waits at most 3s for the users table; a lock timeout answers 'busy' and changes nothing", async () => {
    const dialect = new PgDialect();
    const seen: string[] = [];
    const execute = async (q: SQL) => {
      const text = dialect.sqlToQuery(q).sql;
      seen.push(text);
      if (/FROM pg_indexes/.test(text)) return { rows: [{ n: 0 }] };
      if (/DROP INDEX/.test(text))
        throw Object.assign(new Error("Failed query"), {
          cause: Object.assign(
            new Error("canceling statement due to lock timeout"),
            { code: "55P03" }
          ),
        });
      return { rows: [] };
    };
    const fake = {
      execute,
      transaction: async <T>(fn: (tx: { execute: typeof execute }) => T) =>
        fn({ execute }),
    };
    expect(await ensureAgentPlaceIndex(fake as never)).toEqual({
      state: "busy",
    });
    const timeoutAt = seen.findIndex((t) =>
      /^SET LOCAL lock_timeout = '3s'$/.test(t)
    );
    const dropAt = seen.findIndex((t) => /DROP INDEX/.test(t));
    expect(timeoutAt).toBeGreaterThan(-1);
    expect(timeoutAt).toBeLessThan(dropAt);
    expect(seen.some((t) => /CREATE UNIQUE INDEX/.test(t))).toBe(false);
  });
});
