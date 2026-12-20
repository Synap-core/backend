/**
 * Who may retire a stale skill or tool copy: the skill's SCOPE decides, not the
 * space its row names (finding ad810a88; the same rule as turning a skill on,
 * finding 1f9dedf5). A pod-scoped (or unscoped) shadow is read by every agent
 * of the pod, so only a pod admin removes it; a space owner removes the
 * shadows that stay in their space.
 *
 * Driven on PGlite tables generated from the Drizzle schema, through the REAL
 * `retireCapabilityShadows` + `shadowRetireAuthority` and the REAL role reads;
 * the shadow SET is injected (`load`), the stored rows are asserted.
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

import {
  retireCapabilityShadows,
  shadowRetireAuthority,
  type CapabilityShadow,
} from "./capability-shadows.js";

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
const TOOL = "77777777-7777-4777-8777-777777777777";
const PACK = "88888888-8888-4888-8888-888888888888";

const q = <T>(sql: string, params: unknown[] = []) =>
  h.client!.query<T>(sql, params);

async function skillAt(scope: "pod" | "workspace" | "user" | null) {
  await q(
    `insert into skills (id, name, kind, status, approved, scope, workspace_id, user_id)
     values ($1, 'acme_list_contacts', 'declarative', 'active', true, $2, $3, $4)`,
    [SKILL, scope, SPACE, POD_ADMIN]
  );
}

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
  await h.client!.exec(
    `delete from skills; delete from tools; delete from links;`
  );
});

const skillShadow = (): CapabilityShadow => ({
  type: "skill",
  id: SKILL,
  name: "acme_list_contacts",
  workspaceId: SPACE,
  shadows: [{ id: "live", containerId: PACK, containerName: "Acme" }],
});

const retire = (userId: string, ids = [SKILL], shadows = [skillShadow()]) =>
  retireCapabilityShadows({
    userId,
    ids,
    authorize: shadowRetireAuthority(userId),
    load: async () => shadows,
  });

const skillCount = async () =>
  (await q<{ n: number }>(`select count(*)::int n from skills`)).rows[0]!.n;

describe("retireCapabilityShadows reads the shadow's scope (finding ad810a88)", () => {
  it("refuses the space owner a pod-scoped shadow bound to their space, and deletes nothing", async () => {
    await skillAt("pod");
    const res = await retire(SPACE_OWNER);
    expect(res.retired).toEqual([]);
    expect(res.refused).toEqual([
      { id: SKILL, reason: expect.stringMatching(/pod admin/) },
    ]);
    expect(await skillCount()).toBe(1);
  });

  it("refuses the space owner an unscoped shadow bound to their space (no scope reads pod-wide)", async () => {
    await skillAt(null);
    const res = await retire(SPACE_OWNER);
    expect(res.retired).toEqual([]);
    expect(await skillCount()).toBe(1);
  });

  it("lets the space owner retire a workspace-scoped shadow of their space", async () => {
    await skillAt("workspace");
    const res = await retire(SPACE_OWNER);
    expect(res.retired.map((r) => r.id)).toEqual([SKILL]);
    expect(await skillCount()).toBe(0);
  });

  it("lets the space owner retire a user-scoped shadow bound to their space", async () => {
    await skillAt("user");
    const res = await retire(SPACE_OWNER);
    expect(res.retired.map((r) => r.id)).toEqual([SKILL]);
    expect(await skillCount()).toBe(0);
  });

  it("lets a pod admin retire a pod-scoped shadow whatever space it names", async () => {
    await skillAt("pod");
    const res = await retire(POD_ADMIN);
    expect(res.retired.map((r) => r.id)).toEqual([SKILL]);
    expect(await skillCount()).toBe(0);
  });

  it("refuses a pod admin who does not own the space a workspace-scoped shadow of it (no pod-admin widening)", async () => {
    await skillAt("workspace");
    const res = await retire(POD_ADMIN);
    expect(res.retired).toEqual([]);
    expect(await skillCount()).toBe(1);
  });

  it("holds a workspace tool to its space's owner", async () => {
    await q(
      `insert into tools (id, name, workspace_id) values ($1, 'acme', $2)`,
      [TOOL, SPACE]
    );
    const tool: CapabilityShadow = {
      type: "tool",
      id: TOOL,
      name: "acme",
      workspaceId: SPACE,
      shadows: [{ id: "live", containerId: PACK, containerName: "Acme" }],
    };
    expect((await retire(POD_ADMIN, [TOOL], [tool])).retired).toEqual([]);
    expect((await retire(SPACE_OWNER, [TOOL], [tool])).retired).toHaveLength(1);
  });
});
