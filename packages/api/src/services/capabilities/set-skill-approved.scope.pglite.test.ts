/**
 * Who may turn a skill on or off: the skill's SCOPE decides, not the space its
 * row names (finding 1f9dedf5). A pod-scoped (or unscoped) skill is read by
 * every agent of the pod whatever space it names (`visibleSkillsWhere`), so
 * only a pod admin turns it on; a skill that stays in its space (`workspace`
 * or `user` scope) is its space owner's. The same rule as publishing or
 * changing a skill (`holdsSkillAuthority`, backend#1741), never a second one.
 *
 * Driven on PGlite tables generated from the Drizzle schema, through the REAL
 * `setSkillApproved` and the REAL role reads (`getWorkspaceRole`,
 * `isPodAdmin`); asserted on the stored `approved` column.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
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
        state.db = drizzle(client, { schema });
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

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("./capability-nango-sync.js", () => ({
  enqueueSyncForCapability: vi.fn(async () => ({ queued: 0, debounced: 0 })),
}));

import { setSkillApproved } from "./set-skill-approved.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk =
      c.primary && type === "uuid"
        ? " primary key default gen_random_uuid()"
        : c.primary
          ? " primary key"
          : "";
    const def =
      c.name === "approved"
        ? " default false"
        : c.name === "created_at" || c.name === "updated_at"
          ? " default now()"
          : c.name === "status" && type === "text"
            ? " default 'active'"
            : c.name === "metadata" || c.name === "config"
              ? " default '{}'::jsonb"
              : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

/** Owner of SPACE, and nothing more: not a pod admin. */
const SPACE_OWNER = "22222222-2222-4222-8222-222222222222";
/** Owner of the live `pod-admin` system workspace: a pod admin. */
const POD_ADMIN = "33333333-3333-4333-8333-333333333333";
const SPACE = "44444444-4444-4444-8444-444444444444";
const POD_ADMIN_SPACE = "55555555-5555-4555-8555-555555555555";
const SKILL = "66666666-6666-4666-8666-666666666666";

const q = <T>(sql: string, params: unknown[] = []) =>
  h.client!.query<T>(sql, params);

/** One skill row bound to SPACE, at this scope (null = the column unset). */
async function skillAt(scope: "pod" | "workspace" | "user" | null) {
  await q(
    `insert into skills (id, name, kind, status, approved, scope, workspace_id, user_id)
     values ($1, 'acme_list_contacts', 'declarative', 'active', false, $2, $3, $4)`,
    [SKILL, scope, SPACE, POD_ADMIN]
  );
}

const isOn = async () =>
  (
    await q<{ approved: boolean }>(
      `select approved from skills where id = $1`,
      [SKILL]
    )
  ).rows[0]!.approved;

/** Turn it on: the door's proof of presence is not the subject here. */
const turnOn = (userId: string) =>
  setSkillApproved({
    userId,
    skillId: SKILL,
    approved: true,
    presenceChecked: "capabilityBatch",
  });

beforeAll(async () => {
  const schema = await import("@synap/database/schema");
  const seen = new Set<string>();
  for (const v of Object.values(schema)) {
    if (!is(v, PgTable)) continue;
    const name = getTableConfig(v).name;
    if (seen.has(name)) continue;
    seen.add(name);
    await h.client!.exec(ddlFor(v));
  }
  expect(seen.has("skills")).toBe(true);
  await q(
    `insert into users (id, email, name) values ($1, 'owner@example.com', 'Space owner'), ($2, 'admin@example.com', 'Pod admin')`,
    [SPACE_OWNER, POD_ADMIN]
  );
  await q(
    `insert into workspaces (id, name, system_slug) values ($1, 'Sales', null), ($2, 'Pod admin', 'pod-admin')`,
    [SPACE, POD_ADMIN_SPACE]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner'), ($3, $4, 'owner')`,
    [SPACE, SPACE_OWNER, POD_ADMIN_SPACE, POD_ADMIN]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(`delete from skills;`);
});

describe("setSkillApproved reads the skill's scope (finding 1f9dedf5)", () => {
  it("refuses the space owner a pod-scoped skill bound to their space, and writes nothing", async () => {
    await skillAt("pod");
    await expect(turnOn(SPACE_OWNER)).rejects.toThrow(/pod admin/);
    expect(await isOn()).toBe(false);
  });

  it("refuses the space owner an unscoped skill bound to their space (no scope reads pod-wide)", async () => {
    await skillAt(null);
    await expect(turnOn(SPACE_OWNER)).rejects.toThrow(/pod admin/);
    expect(await isOn()).toBe(false);
  });

  it("refuses the space owner turning OFF a pod-scoped skill too", async () => {
    await skillAt("pod");
    await q(`update skills set approved = true where id = $1`, [SKILL]);
    await expect(
      setSkillApproved({ userId: SPACE_OWNER, skillId: SKILL, approved: false })
    ).rejects.toThrow(/pod admin/);
    expect(await isOn()).toBe(true);
  });

  it("lets the space owner turn on a workspace-scoped skill of their space", async () => {
    await skillAt("workspace");
    await turnOn(SPACE_OWNER);
    expect(await isOn()).toBe(true);
  });

  it("lets the space owner turn on a user-scoped skill bound to their space", async () => {
    await skillAt("user");
    await turnOn(SPACE_OWNER);
    expect(await isOn()).toBe(true);
  });

  it("refuses a pod admin who does not own the space a workspace-scoped skill of it (no pod-admin widening)", async () => {
    await skillAt("workspace");
    await expect(turnOn(POD_ADMIN)).rejects.toThrow(/workspace owners/);
    expect(await isOn()).toBe(false);
  });

  it("lets a pod admin turn on a pod-scoped skill whatever space it names", async () => {
    await skillAt("pod");
    await turnOn(POD_ADMIN);
    expect(await isOn()).toBe(true);
  });
});
