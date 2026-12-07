/**
 * The PROJECT scope of `renderer_bindings` (0487; founder, 7 Dec 2026: a look
 * can be set for me, a project, a space or the pod, and inside a project the
 * project's choice beats the space's), end to end on PGlite:
 *   - the real migrations build the table (0243 → 0299 → 0487, the last one
 *     inside a transaction, as the runner applies it, and idempotently);
 *   - the write door (`setProfileRenderer`) takes `scope: 'project'` only for
 *     someone who may edit the project: an editor of its space writes, a
 *     viewer is FORBIDDEN, someone who cannot see it is NOT_FOUND;
 *   - the read door (`profiles.getEffectiveRenderers`) with `projectId`: the
 *     project's binding beats the space's inside the project, is ignored
 *     outside it (no project, another project), and is ignored for a caller
 *     who cannot read the project;
 *   - the access-layer VisibilityRule shows a project row only to someone
 *     who can read the project.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";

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
vi.mock("../../middleware/read-only-guard.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../middleware/audit-log.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import * as schema from "@synap/database/schema";
import { rendererBindings } from "@synap/database/schema";
import { setProfileRenderer } from "./set-profile-renderer.js";
import { profilesRouter } from "../../routers/profiles.js";
import { AccessContext, scopedDb } from "../../access/index.js";
import type { Context } from "../../types/context.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (name: string) =>
  readFileSync(
    resolve(HERE, `../../../../database/migrations/${name}`),
    "utf8"
  );
const M0487 = migration("0487_renderer_bindings_project_scope.sql");

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key DEFAULT gen_random_uuid()" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const EDITOR = "editor-1";
const VIEWER = "viewer-1";
const OUTSIDER = "outsider-1";
const WS = "11111111-1111-4111-8111-111111111111";
/** Filed in WS: its members see it, its editors may edit it. */
const PROJECT = "22222222-2222-4222-8222-222222222222";
/** Also in WS: a project the looks of PROJECT must not leak into. */
const OTHER_PROJECT = "33333333-3333-4333-8333-333333333333";
/** Pod-personal (no workspace), EDITOR's own: nobody else reads it. */
const PRIVATE_PROJECT = "44444444-4444-4444-8444-444444444444";

/** A non-profile object kind: no legacy mirror, no profile row needed. */
const KIND = "proposal";
const cellRef = (cellKey: string) => ({
  kind: "cell" as const,
  cellKey,
  props: {},
});
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const bind = (
  userId: string,
  scope: "workspace" | "project" | "user",
  cellKey: string,
  projectId?: string
) =>
  setProfileRenderer({
    userId,
    workspaceId: WS,
    profileSlug: KIND,
    slot: "card",
    ref: cellRef(cellKey),
    scope,
    ...(projectId ? { projectId } : {}),
  });

const look = async (userId: string, projectId?: string) => {
  const res = await profilesRouter
    .createCaller({ authenticated: true, userId } as unknown as Context)
    .getEffectiveRenderers({
      profileSlug: KIND,
      contentKind: "entity-card",
      workspaceId: WS,
      ...(projectId ? { projectId } : {}),
    });
  const ref = res["entity-card"] as { cellKey?: string } | null;
  return { cellKey: ref?.cellKey, source: res.sources["entity-card"] };
};

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  byName.delete("renderer_bindings");
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  // The table exactly as production builds it: the real migrations, 0487 in
  // a transaction (the runner's), then again (every migration re-runs safely).
  await h.client!.exec(migration("0243_renderer_bindings.sql"));
  await h.client!.exec(migration("0299_renderer_bindings_surface.sql"));
  await h.client!.exec(`BEGIN; ${M0487} COMMIT;`);
  await h.client!.exec(`BEGIN; ${M0487} COMMIT;`);

  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Space', $2)`,
    [WS, EDITOR]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $2, 'editor'),
       (gen_random_uuid(), $1, $3, 'viewer')`,
    [WS, EDITOR, VIEWER]
  );
  await q(
    `insert into projects (id, name, user_id, workspace_id) values
       ($1, 'Project', $4, $5),
       ($2, 'Other project', $4, $5),
       ($3, 'Private project', $4, NULL)`,
    [PROJECT, OTHER_PROJECT, PRIVATE_PROJECT, EDITOR, WS]
  );
}, 120_000);

describe("migration 0487", () => {
  it("adds the `project` scope and refuses a project row with no project", async () => {
    const labels = await q<{ label: string }>(
      `SELECT e.enumlabel AS label FROM pg_enum e
         JOIN pg_type t ON t.oid = e.enumtypid
        WHERE t.typname = 'renderer_binding_scope'`
    );
    expect(labels.rows.map((r) => r.label)).toContain("project");
    await expect(
      q(
        `insert into renderer_bindings (scope_kind, subject_kind, content_kind, ref, created_by)
         values ('project', 'task', 'entity-card', '{}'::jsonb, 'x')`
      )
    ).rejects.toThrow(/renderer_bindings_scope_owner_check/);
  });

  it("two projects' whole-kind rows coexist (project_id is in the unique key)", async () => {
    await q(
      `insert into renderer_bindings (scope_kind, project_id, subject_kind, content_kind, ref, created_by)
       values ('project', $1, 'unique-probe', 'entity-card', '{}'::jsonb, 'x'),
              ('project', $2, 'unique-probe', 'entity-card', '{}'::jsonb, 'x')`,
      [PROJECT, OTHER_PROJECT]
    );
    await expect(
      q(
        `insert into renderer_bindings (scope_kind, project_id, subject_kind, content_kind, ref, created_by)
         values ('project', $1, 'unique-probe', 'entity-card', '{}'::jsonb, 'x')`,
        [PROJECT]
      )
    ).rejects.toThrow(/renderer_bindings_active_unique/);
    await q(
      `delete from renderer_bindings where subject_kind = 'unique-probe'`
    );
  });
});

describe("project-scoped renderer bindings", () => {
  it("the write floor: an editor writes, a viewer is refused, an outsider sees nothing", async () => {
    await expect(
      bind(VIEWER, "project", "viewer-card", PROJECT)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      bind(OUTSIDER, "project", "outsider-card", PROJECT)
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      bind(EDITOR, "project", "no-project-card")
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      bind(EDITOR, "workspace", "ws-card", PROJECT)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const refused = await q<{ n: number }>(
      `select count(*)::int as n from renderer_bindings where subject_kind = $1`,
      [KIND]
    );
    expect(refused.rows[0]!.n).toBe(0);

    await bind(EDITOR, "workspace", "ws-card");
    await bind(EDITOR, "project", "project-card", PROJECT);
    await bind(EDITOR, "project", "private-card", PRIVATE_PROJECT);
    const rows = await q<{ scope_kind: string; project_id: string | null }>(
      `select scope_kind, project_id from renderer_bindings
        where subject_kind = $1 and revoked_at is null order by scope_kind`,
      [KIND]
    );
    expect(rows.rows).toEqual(
      expect.arrayContaining([
        { scope_kind: "workspace", project_id: null },
        { scope_kind: "project", project_id: PROJECT },
        { scope_kind: "project", project_id: PRIVATE_PROJECT },
      ])
    );
  });

  it("inside the project its binding beats the space's; outside it, the space's answers", async () => {
    expect(await look(EDITOR, PROJECT)).toEqual({
      cellKey: "project-card",
      source: "project",
    });
    expect(await look(EDITOR)).toEqual({
      cellKey: "ws-card",
      source: "workspace",
    });
    expect(await look(EDITOR, OTHER_PROJECT)).toEqual({
      cellKey: "ws-card",
      source: "workspace",
    });
  });

  it("a project the caller cannot read reads as no project context", async () => {
    expect(await look(EDITOR, PRIVATE_PROJECT)).toEqual({
      cellKey: "private-card",
      source: "project",
    });
    expect(await look(VIEWER, PRIVATE_PROJECT)).toEqual({
      cellKey: "ws-card",
      source: "workspace",
    });
    // A member of the project's space reads the project's look.
    expect(await look(VIEWER, PROJECT)).toEqual({
      cellKey: "project-card",
      source: "project",
    });
  });

  it("my own choice still beats the project's", async () => {
    await bind(EDITOR, "user", "my-card");
    expect(await look(EDITOR, PROJECT)).toEqual({
      cellKey: "my-card",
      source: "user",
    });
    await setProfileRenderer({
      userId: EDITOR,
      workspaceId: WS,
      profileSlug: KIND,
      slot: "card",
      ref: null,
      scope: "user",
    });
  });

  it("the VisibilityRule shows a project row only to who can read the project", async () => {
    const seen = async (userId: string) =>
      (
        await scopedDb(AccessContext.operator({ userId })).findMany<{
          projectId: string | null;
        }>(rendererBindings, { columns: { projectId: true } })
      )
        .map((r) => r.projectId)
        .filter((p): p is string => p !== null)
        .sort();
    expect(await seen(EDITOR)).toEqual([PROJECT, PRIVATE_PROJECT].sort());
    expect(await seen(VIEWER)).toEqual([PROJECT]);
    expect(await seen(OUTSIDER)).toEqual([]);
  });
});
