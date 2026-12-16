/**
 * The Duty door (0395, plan "Computer once, agents inside" §10 test 8;
 * duties, 30 Nov 2026) on PGlite with 0530's unique index and 0469's duty
 * catalog: it sets an agent's duty and (for an agent made before seats) its
 * OS user IN PLACE — same id, same key, SAME NAME (a duty never renames) —
 * attaches the duty's skills as its `duty` preset, accepts only a duty the
 * pod lists (D5: anything else is refused with the list), refuses a place
 * (computer and OS user) another agent holds while a duty another agent holds
 * is no conflict (0530: one agent per program per computer, the duty is
 * worn), refuses moving a seated agent to another OS user, and refuses every
 * key (person-only, signed in).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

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

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { setAgentJob } from "./agent-job.js";
import {
  officialAgentDutiesSeedSql,
  podDutySql,
} from "../__tests__/agent-duties-seed.js";

const HUMAN = "human-job";
const OTHER = "human-job-other";
const MACHINE = "machine-job-devbox";
const CRM = "agent-job-crm"; // like 7455fd94: no seat, no job
const DEV = "agent-job-dev"; // the dev worker, already seated + jobbed

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATION = join(
  here,
  "../../../database/migrations/0530_one_agent_per_program_per_computer.sql"
);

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
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.hasDefault &&
            c.default !== undefined &&
            typeof c.default !== "object"
          ? ` default ${typeof c.default === "string" ? `'${c.default}'` : c.default}`
          : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(text: string, params?: unknown[]) =>
  h.client!.query<T>(text, params).then((r) => r.rows);

const agentRow = async (id: string) =>
  (
    await q<{
      name: string;
      agent_role: string | null;
      host_seat: string | null;
    }>(`select name, agent_role, host_seat from users where id = $1`, [id])
  )[0]!;

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  // The agent place index (0530), as the migration writes it.
  if (existsSync(MIGRATION))
    await h.client!.exec(readFileSync(MIGRATION, "utf8"));
  // The catalog: the official duties, and the dev worker's value as 0469
  // backfills it (a pod-local duty, same slug).
  await h.client!.exec(officialAgentDutiesSeedSql());
  await h.client!.exec(podDutySql("dev-worker", "Dev worker"));
  for (const id of [HUMAN, OTHER])
    await q(
      `insert into users (id, email, user_type, email_verified, timezone, locale, is_personal_agent)
       values ($1, $1 || '@x', 'human', true, 'UTC', 'en', false)`,
      [id]
    );
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id, email_verified, timezone, locale, is_personal_agent)
     values ($1, $1 || '@x', 'devbox', 'agent', 'machine', $2, true, 'UTC', 'en', false)`,
    [MACHINE, HUMAN]
  );
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id, host_seat, agent_role, email_verified, timezone, locale, is_personal_agent)
     values ($1, $1 || '@x', 'Claude Code', 'agent', 'claude-code', $2, $3, null, null, true, 'UTC', 'en', false),
            ($4, $4 || '@x', 'Dev worker', 'agent', 'claude-code', $2, $3, 'antoine', 'dev-worker', true, 'UTC', 'en', false)`,
    [CRM, HUMAN, MACHINE, DEV]
  );
  await q(
    `insert into api_keys (user_id, key_name, key_prefix, key_hash, key_type, scope, is_active)
     values ($1, 'crm', 'synap_hub_live_', 'hash-crm', 'hub_inbound', '{}', true)`,
    [CRM]
  );
}, 120_000);

const dutyPreset = async (id: string) =>
  q<{ preset_label: string; skill_slugs: string[] }>(
    `select preset_label, skill_slugs from agent_configs where user_id = $1 and preset_key = 'duty'`,
    [id]
  );

describe("the Duty door", () => {
  it("sets the duty and seat of an agent made before seats — in place, keys kept, name kept", async () => {
    const res = await setAgentJob({
      callerId: HUMAN,
      agentUserId: CRM,
      role: "crm-worker",
      seat: "agent",
    });
    expect(res).toEqual({
      agentUserId: CRM,
      role: "crm-worker",
      duty: { slug: "crm-worker", label: "CRM keeper" },
      name: "Claude Code",
      seat: "agent",
    });
    // A duty never renames the agent (founder, 30 Nov 2026).
    expect(await agentRow(CRM)).toEqual({
      name: "Claude Code",
      agent_role: "crm-worker",
      host_seat: "agent",
    });
    // Its skills ride with it.
    expect(await dutyPreset(CRM)).toEqual([
      {
        preset_label: "From the CRM keeper duty",
        skill_slugs: ["system/synap/crm", "system/synap/multi-entity-capture"],
      },
    ]);
    const keys = await q<{ revoked_at: Date | null }>(
      `select revoked_at from api_keys where user_id = $1`,
      [CRM]
    );
    expect(keys).toEqual([{ revoked_at: null }]);
  });

  it("a duty another agent holds is no conflict (0530); a place another agent holds is", async () => {
    // The Dev worker's duty, on the CRM agent (another OS user): allowed.
    await expect(
      setAgentJob({ callerId: HUMAN, agentUserId: CRM, role: "dev-worker" })
    ).resolves.toMatchObject({ role: "dev-worker", seat: "agent" });
    await setAgentJob({
      callerId: HUMAN,
      agentUserId: CRM,
      role: "crm-worker",
    });
    expect((await agentRow(CRM)).agent_role).toBe("crm-worker");
    // An agent made before seats taking the Dev worker's OS user: refused,
    // whatever its duty, naming the holder.
    await q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id, email_verified, timezone, locale, is_personal_agent)
       values ('legacy-cc', 'legacy-cc@x', 'Old Claude Code', 'agent', 'claude-code', $1, $2, true, 'UTC', 'en', false)`,
      [HUMAN, MACHINE]
    );
    const err = await setAgentJob({
      callerId: HUMAN,
      agentUserId: "legacy-cc",
      role: "reviewer",
      seat: "antoine",
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "CONFLICT" });
    expect((err as Error).message).toBe(
      "Dev worker already runs on this computer for this OS user."
    );
    expect(await agentRow("legacy-cc")).toEqual({
      name: "Old Claude Code",
      agent_role: null,
      host_seat: null,
    });
    await q(`delete from users where id = 'legacy-cc'`);
  });

  it("a row the place index leaves out (a template's agent) holds no place (0530)", async () => {
    // A twin/assistant row of the same program on that OS user: outside
    // the index's predicates, so the place is free.
    await q(
      `insert into users (id, email, name, user_type, agent_type, agent_template, created_by_user_id, host_user_id, host_seat, email_verified, timezone, locale, is_personal_agent)
       values ('tmpl-cc', 'tmpl-cc@x', 'Template Claude Code', 'agent', 'claude-code', 'custom', $1, $2, 'ops', true, 'UTC', 'en', false),
              ('legacy-ops', 'legacy-ops@x', 'Old Claude Code', 'agent', 'claude-code', null, $1, $2, null, true, 'UTC', 'en', false)`,
      [HUMAN, MACHINE]
    );
    await expect(
      setAgentJob({
        callerId: HUMAN,
        agentUserId: "legacy-ops",
        role: "reviewer",
        seat: "ops",
      })
    ).resolves.toMatchObject({ role: "reviewer", seat: "ops" });
    await q(`delete from users where id in ('tmpl-cc', 'legacy-ops')`);
  });

  it("refuses moving a seated agent to another OS user", async () => {
    await expect(
      setAgentJob({
        callerId: HUMAN,
        agentUserId: DEV,
        role: "dev-worker",
        seat: "agent",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await agentRow(DEV)).host_seat).toBe("antoine");
  });

  it("refuses a duty the pod does not list, with the list (D5), and someone else's agent", async () => {
    for (const role of ["Dev Worker!", "sound-mixer", "CRM keeper"]) {
      const err = await setAgentJob({
        callerId: HUMAN,
        agentUserId: DEV,
        role,
      }).catch((e: unknown) => e);
      expect(err).toMatchObject({
        code: "BAD_REQUEST",
        cause: { reasonCode: "UNKNOWN_AGENT_DUTY" },
      });
      expect((err as Error).message).toContain("is not a duty on this pod");
      expect((err as Error).message).toContain("reviewer (Reviewer)");
    }
    expect((await agentRow(DEV)).agent_role).toBe("dev-worker");
    await expect(
      setAgentJob({ callerId: OTHER, agentUserId: DEV, role: "reviewer" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("General clears the duty and its skills; the name stays", async () => {
    const res = await setAgentJob({
      callerId: HUMAN,
      agentUserId: CRM,
      role: null,
    });
    expect(res).toMatchObject({ role: null, duty: null, name: "Claude Code" });
    expect(await agentRow(CRM)).toMatchObject({
      name: "Claude Code",
      agent_role: null,
    });
    expect(await dutyPreset(CRM)).toEqual([]);
  });

  it("refuses every key: an agent's key, a computer key, a person's own key", async () => {
    const { agentUsersRouter } = await import("../routers/agent-users.js");
    const input = {
      agentUserId: "00000000-0000-4000-8000-000000000001",
      role: "crm-worker",
    };
    for (const keyCtx of [
      { agentUserId: CRM, keyType: "hub_inbound" },
      { agentUserId: MACHINE, keyType: "user_pat" },
      { keyType: "user_pat" },
    ]) {
      const caller = agentUsersRouter.createCaller({
        db: h.db,
        authenticated: true,
        userId: HUMAN,
        session: { id: "s" },
        ...keyCtx,
      } as never);
      await expect(caller.setJob(input)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
  });
});
