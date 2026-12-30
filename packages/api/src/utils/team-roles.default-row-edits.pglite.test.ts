/**
 * A default row an owner or admin edited narrows everyone who holds it, in
 * every read and write check, bounded by its seed (design 0c7c93e2; founder,
 * 29 Dec 2026: "defaults that admins can change"). On PGlite with every
 * @synap/database table and the real 0597 migration (its five default rows);
 * the row is edited through `GrantRoleRepository.update`, the real door.
 *
 *  - M1: an Editor row narrowed to jobs narrows a plain editor's READ
 *    (`personGrantOf`) and WRITE (`teamRoleWriteRefusal`); before the edit,
 *    and for an owner whatever is edited, nothing narrows;
 *  - S9: "is the pod owner" is `podRoleOf`'s answer, never `pod_members`
 *    alone: a pod-admin-space owner is never limited;
 *  - S6: the projects a record is filed in, for a write that has no key grant
 *    to derive them from (`recordRoleRequest`), are the LIVE ones;
 *  - a default row follows the CODE until an owner or admin edits it: an area
 *    the code adds (its stored copy, seeded before, lacks it) reaches an
 *    untouched Editor and narrows nobody; an edited row keeps its edit (rules
 *    out "an edit is inferred by comparing the stored copy with the code",
 *    which reads every untouched row as edited once the code grows).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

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

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  GrantRoleRepository,
  personGrantOf,
  recordRoleRequest,
  teamRoleWriteRefusal,
} from "@synap/database";
import {
  permits,
  systemRolePermissions,
  type GrantRequest,
} from "@synap-core/types/grants";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";

const OWNER = "default-edits-owner"; // the pod's owner
const DRIFT = "default-edits-drift"; // owns the pod-admin space; pod seat: member
const ED = "default-edits-editor"; // a plain editor of SPACE
const POD_ADMIN_SPACE = "00000000-0000-4000-8000-0000000000ad";
const SPACE = "00000000-0000-4000-8000-0000000000a1";
const PROJECT = "00000000-0000-4000-8000-0000000000b1";
const JOB = "00000000-0000-4000-8000-0000000000c1";

const migration = (file: string) =>
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      `../../../database/migrations/${file}`
    ),
    "utf8"
  );
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const repo = () => new GrantRoleRepository(h.db as never);

/** What the Editor row says once narrowed to the job kind (within its seed). */
const EDITOR_JOBS_ONLY = [
  ...systemRolePermissions("editor").filter((p) => !p.startsWith("entity.*.")),
  "entity.job.read",
  "entity.job.create",
  "entity.job.update",
];

/** Edit the Editor row through the real write door, as the pod's owner. */
async function editEditorRow(permissions: string[]) {
  const [row] = (
    await q<{ id: string }>(
      `select id from grant_roles where system_key = 'editor'`
    )
  ).rows;
  return repo().update(OWNER, row!.id, { name: "Editor", permissions });
}

const asks = (kind: string, action: string): GrantRequest => ({
  subject: "entity",
  qualifier: kind,
  action,
  workspaceId: SPACE,
});

const refusal = (person: string, kind: string, action: string) =>
  teamRoleWriteRefusal(h.db as never, {
    personId: person,
    requests: [asks(kind, action)],
  });

/** Does the person's read grant reach this kind in SPACE? No grant = no limit. */
async function reads(person: string, kind: string): Promise<boolean> {
  const grant = await personGrantOf(h.db as never, person);
  if (!grant) return true;
  return grant.grant.scopes.some((scope) => permits(scope, asks(kind, "read")));
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  await h.client!.exec(migration("0505_grant_roles_pod_wide.sql"));
  await h.client!.exec(migration("0597_team_roles.sql"));
  await h.client!.exec(migration("0607_default_role_edits.sql"));
  await h.client!.exec(`
    insert into users (id, name, user_type) values
      ('${OWNER}', 'Owner', 'human'), ('${DRIFT}', 'Drift', 'human'),
      ('${ED}', 'Editor', 'human');
    insert into workspaces (id, name, system_slug, owner_id, settings) values
      ('${POD_ADMIN_SPACE}', 'Pod admin', 'pod-admin', '${OWNER}', '{}'::jsonb),
      ('${SPACE}', 'Jobs', null, '${OWNER}', '{}'::jsonb);
    insert into workspace_members (workspace_id, user_id, role) values
      ('${POD_ADMIN_SPACE}', '${OWNER}', 'owner'),
      ('${POD_ADMIN_SPACE}', '${DRIFT}', 'owner'),
      ('${SPACE}', '${OWNER}', 'owner'),
      ('${SPACE}', '${DRIFT}', 'editor'),
      ('${SPACE}', '${ED}', 'editor');
    insert into pod_members (user_id, pod_role) values
      ('${OWNER}', 'owner'), ('${DRIFT}', 'member'), ('${ED}', 'member');
    insert into projects (id, user_id, workspace_id, name)
      values ('${PROJECT}', '${OWNER}', '${SPACE}', 'Site A');
    insert into entities (id, user_id, workspace_id, type, title, properties)
      values ('${JOB}', '${OWNER}', '${SPACE}', 'job', 'A job', '{}'::jsonb);
  `);
}, 120_000);

beforeEach(async () => {
  // The Editor row back to its seed: the tests edit it.
  await editEditorRow(systemRolePermissions("editor"));
});

describe("an edited default row narrows its holders, reads and writes", () => {
  it("unedited, a plain editor is narrowed by nothing", async () => {
    expect(await personGrantOf(h.db as never, ED)).toBeNull();
    expect(await refusal(ED, "deal", "update")).toBeNull();
  });

  it("an Editor row narrowed to jobs narrows a plain editor's read and write", async () => {
    await editEditorRow(EDITOR_JOBS_ONLY);
    // READ: jobs, not deals.
    expect(await reads(ED, "job")).toBe(true);
    expect(await reads(ED, "deal")).toBe(false);
    // WRITE: a job passes, a deal is refused in the role's own name.
    expect(await refusal(ED, "job", "update")).toBeNull();
    expect(await refusal(ED, "deal", "update")).toMatchObject({
      role: "Editor",
    });
  });

  it("the owner of the pod is never limited, whatever a default row says", async () => {
    await editEditorRow(EDITOR_JOBS_ONLY);
    expect(await personGrantOf(h.db as never, OWNER)).toBeNull();
    expect(await refusal(OWNER, "deal", "update")).toBeNull();
  });

  it("who owns the pod is podRoleOf's answer: the owner of the pod-admin space is never limited", async () => {
    await editEditorRow(EDITOR_JOBS_ONLY);
    // DRIFT's pod_members row says member, the pod-admin space says owner.
    expect(await personGrantOf(h.db as never, DRIFT)).toBeNull();
  });
});

describe("a default row follows the code until an owner or admin edits it", () => {
  it("an area the code adds reaches an untouched Editor; an edited row keeps its edit", async () => {
    // The stored copy lacks one permission the code grants Editor: a pod
    // seeded before the code added that area (0597 stored a copy).
    const code = systemRolePermissions("editor");
    const added = code.find((p) => p.startsWith("document."))!;
    expect(added).toBeTruthy();
    await q(
      `update grant_roles set permissions = $1::text[], edited_at = null where system_key = 'editor'`,
      [code.filter((p) => p !== added)]
    );
    const editorRow = async () =>
      (await repo().listVisible(OWNER)).find((r) => r.systemKey === "editor")!;

    // Untouched: it holds the code's permissions, the new area included,
    // and narrows nobody.
    expect((await editorRow()).permissions).toContain(added);
    expect(await personGrantOf(h.db as never, ED)).toBeNull();
    expect(await refusal(ED, "deal", "update")).toBeNull();

    // CONTROL: an edit through the write door is kept, and narrows.
    await editEditorRow(EDITOR_JOBS_ONLY);
    expect((await editorRow()).permissions.sort()).toEqual(
      [...EDITOR_JOBS_ONLY].sort()
    );
    expect(await reads(ED, "deal")).toBe(false);
  });
});

describe("a record's projects, for a write with no key grant, are the live ones", () => {
  it("a project the record was taken out of no longer counts", async () => {
    await q(
      `insert into relations (user_id, source_entity_id, target_entity_id, type, state)
       values ($1, $2, $3, 'belongs_to_project', 'active')`,
      [OWNER, JOB, PROJECT]
    );
    const write = {
      action: "update",
      workspaceId: SPACE,
      data: { id: JOB },
    };
    expect((await recordRoleRequest(h.db as never, write)).projectIds).toEqual([
      PROJECT,
    ]);
    await q(
      `update relations set state = 'released' where source_entity_id = $1`,
      [JOB]
    );
    expect(
      (await recordRoleRequest(h.db as never, write)).projectIds
    ).toBeNull();
  });
});
