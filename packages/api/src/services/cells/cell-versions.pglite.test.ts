/**
 * Every cell write KEEPS a version (`widget_definition_versions`, migration
 * 0480) and points the row at it (`widget_definitions.live_version`), through
 * the real `defineCell` on PGlite, in both scope branches. The versions table
 * is built by the migration itself.
 *
 * Pinned:
 *  - a person's first write keeps version 1 = the row as written, by them;
 *  - a changed write keeps version 2 and moves the pointer; version 1 is left
 *    exactly as it was (versions are only ever added);
 *  - a write that changes nothing keeps nothing new (a re-install at boot);
 *  - a package release that only moves `version` keeps nothing new (FX-8,
 *    side-effects review 7201a122), and the kept version keeps the package
 *    version it was first kept at; a changed source at a new version does;
 *  - an AGENT acting is refused before any write: no row, no version (an agent
 *    always proposes; only a person's write or approval makes a version live);
 *  - the approval of a proposal names it on the version it keeps;
 *  - a row whose pointer was cleared (peer sync) keeps the NEXT number;
 *  - the 0480 backfill keeps each existing row as version 1, the same
 *    definition the code builds, and a re-run changes nothing.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
vi.mock("../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: () => undefined,
}));

import { eq, runWithActingAgent } from "@synap/database";
import { widgetDefinitions } from "@synap/database/schema";
import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import { defineCell, AGENT_CELL_REQUIRES_PROPOSAL } from "./define-cell.js";
import { cellVersionDefinition } from "./cell-versions.js";
import { stableStringify } from "../../utils/stable-stringify.js";

const M0480 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../database/migrations/0480_widget_definition_versions.sql"
  ),
  "utf8"
);

// Draft versions (0482) add two columns every version insert names.
const M0482 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../database/migrations/0482_widget_definition_version_drafts.sql"
  ),
  "utf8"
);

const WS = "11111111-1111-4111-8111-111111111111";
const MODULE = "export default function Cell() { return null; }";
const MODULE_V2 = "export default function Cell() { return 'v2'; }";
const PROPOSAL = "22222222-2222-4222-8222-222222222222";

interface VersionRow {
  version: number;
  definition: Record<string, unknown>;
  content_sha256: string | null;
  created_by: string | null;
  proposal_id: string | null;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const cellRow = async (typeKey: string, ws: string | null) => {
  const r = await q<{ id: string; live_version: number | null }>(
    `select id, live_version from widget_definitions
      where type_key = $1 and workspace_id is not distinct from $2`,
    [typeKey, ws]
  );
  expect(r.rows).toHaveLength(1);
  return r.rows[0]!;
};

const versionsOf = async (cellId: string) =>
  (
    await q<VersionRow>(
      `select version, definition, content_sha256, created_by, proposal_id
         from widget_definition_versions
        where widget_definition_id = $1 order by version`,
      [cellId]
    )
  ).rows;

/** The definition the code keeps for the row as it stands now. */
const definitionOfRow = async (cellId: string) => {
  const db = h.db as {
    select: () => {
      from: (t: unknown) => {
        where: (w: unknown) => Promise<Array<Record<string, unknown>>>;
      };
    };
  };
  const [row] = await db
    .select()
    .from(widgetDefinitions)
    .where(eq(widgetDefinitions.id, cellId));
  return cellVersionDefinition(row as never);
};

beforeAll(async () => {
  await h.client!.exec(pgliteTableDdl(widgetDefinitions as never));
  await h.client!.exec(
    `CREATE UNIQUE INDEX widget_def_type_key_workspace_uniq ON widget_definitions (type_key, workspace_id);`
  );
  await h.client!.exec(M0480);
  await h.client!.exec(M0482);
}, 60_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from widget_definitions; delete from widget_definition_versions;`
  );
});

describe.each([
  ["a space cell (ON CONFLICT upsert)", WS],
  ["a pod-wide cell (manual update)", null],
] as const)("defineCell keeps versions — %s", (_label, ws) => {
  const base = { name: "Deal card", typeKey: "generated:deal-card" };

  it("a person's first write keeps version 1, the row as written, and points at it", async () => {
    const out = await defineCell({
      ...base,
      workspaceId: ws,
      rendererSource: MODULE,
      userId: "person-1",
    });
    const cell = await cellRow(base.typeKey, ws);
    expect(cell.live_version).toBe(1);
    const versions = await versionsOf(cell.id);
    expect(versions.map((v) => v.version)).toEqual([1]);
    expect(versions[0]!.created_by).toBe("person-1");
    expect(versions[0]!.proposal_id).toBeNull();
    expect(versions[0]!.definition.rendererSource).toBe(MODULE);
    expect(versions[0]!.content_sha256).toBe(out.contentSha256);
    expect(stableStringify(versions[0]!.definition)).toBe(
      stableStringify(await definitionOfRow(cell.id))
    );
  });

  it("a changed write keeps version 2 and leaves version 1 exactly as it was", async () => {
    await defineCell({
      ...base,
      workspaceId: ws,
      rendererSource: MODULE,
      userId: "a",
    });
    const cell = await cellRow(base.typeKey, ws);
    const [v1Before] = await versionsOf(cell.id);

    await defineCell({
      ...base,
      workspaceId: ws,
      rendererSource: MODULE_V2,
      description: "now says v2",
      userId: "b",
    });
    expect((await cellRow(base.typeKey, ws)).live_version).toBe(2);
    const versions = await versionsOf(cell.id);
    expect(versions.map((v) => v.version)).toEqual([1, 2]);
    expect(versions[0]).toEqual(v1Before);
    expect(versions[1]!.definition.rendererSource).toBe(MODULE_V2);
    expect(versions[1]!.definition.description).toBe("now says v2");
    expect(versions[1]!.created_by).toBe("b");
  });

  it("a write that changes nothing keeps nothing new", async () => {
    const input = {
      ...base,
      workspaceId: ws,
      rendererSource: MODULE,
      description: "same",
      userId: "a",
    };
    await defineCell(input);
    await defineCell(input);
    await defineCell(input);
    const cell = await cellRow(base.typeKey, ws);
    expect(cell.live_version).toBe(1);
    expect((await versionsOf(cell.id)).map((v) => v.version)).toEqual([1]);
  });

  it("a package release that only moves the version stamp keeps nothing new; a changed source at a new version does", async () => {
    await defineCell({
      ...base,
      workspaceId: ws,
      rendererSource: MODULE,
      version: "1.0.0",
      userId: "a",
    });
    await defineCell({
      ...base,
      workspaceId: ws,
      rendererSource: MODULE,
      version: "1.1.0",
      userId: "a",
    });
    const cell = await cellRow(base.typeKey, ws);
    expect(cell.live_version).toBe(1);
    let versions = await versionsOf(cell.id);
    expect(versions.map((v) => v.version)).toEqual([1]);
    // The trade-off: the kept version keeps the package version it was first
    // kept at; the row's own column moves on.
    expect(versions[0]!.definition.version).toBe("1.0.0");
    expect((await definitionOfRow(cell.id)).version).toBe("1.1.0");

    await defineCell({
      ...base,
      workspaceId: ws,
      rendererSource: MODULE_V2,
      version: "1.2.0",
      userId: "a",
    });
    expect((await cellRow(base.typeKey, ws)).live_version).toBe(2);
    versions = await versionsOf(cell.id);
    expect(versions.map((v) => v.version)).toEqual([1, 2]);
    expect(versions[1]!.definition.version).toBe("1.2.0");
    expect(versions[1]!.definition.rendererSource).toBe(MODULE_V2);
  });

  it("an acting agent is refused before any write: no row, no version", async () => {
    await expect(
      runWithActingAgent("agent-1", () =>
        defineCell({
          ...base,
          workspaceId: ws,
          rendererSource: MODULE,
          userId: "agent-1",
        })
      )
    ).rejects.toMatchObject({ code: AGENT_CELL_REQUIRES_PROPOSAL });
    expect((await q(`select 1 from widget_definitions`)).rows).toHaveLength(0);
    expect(
      (await q(`select 1 from widget_definition_versions`)).rows
    ).toHaveLength(0);
  });

  it("an agent cannot move a live cell either: the live version stays the person's", async () => {
    await defineCell({
      ...base,
      workspaceId: ws,
      rendererSource: MODULE,
      userId: "person-1",
    });
    await expect(
      runWithActingAgent("agent-1", () =>
        defineCell({
          ...base,
          workspaceId: ws,
          rendererSource: MODULE_V2,
          userId: "agent-1",
        })
      )
    ).rejects.toMatchObject({ code: AGENT_CELL_REQUIRES_PROPOSAL });
    const cell = await cellRow(base.typeKey, ws);
    expect(cell.live_version).toBe(1);
    const versions = await versionsOf(cell.id);
    expect(versions).toHaveLength(1);
    expect(versions[0]!.created_by).toBe("person-1");
    expect(versions[0]!.definition.rendererSource).toBe(MODULE);
  });

  it("an approval names its proposal on the version it keeps", async () => {
    await defineCell({
      ...base,
      workspaceId: ws,
      rendererSource: MODULE,
      proposalId: PROPOSAL,
      userId: "approver-1",
    });
    const cell = await cellRow(base.typeKey, ws);
    const [v1] = await versionsOf(cell.id);
    expect(v1!.proposal_id).toBe(PROPOSAL);
    expect(v1!.created_by).toBe("approver-1");
  });

  it("a row whose pointer was cleared (peer sync) keeps the next number, never reuses one", async () => {
    await defineCell({
      ...base,
      workspaceId: ws,
      rendererSource: MODULE,
      userId: "a",
    });
    const cell = await cellRow(base.typeKey, ws);
    // What `routers/sync.ts` does on a replicated change of content.
    await q(
      `update widget_definitions set live_version = null, renderer_source = $2 where id = $1`,
      [cell.id, "export default () => 'from a peer';"]
    );
    await defineCell({
      ...base,
      workspaceId: ws,
      rendererSource: MODULE_V2,
      userId: "a",
    });
    expect((await cellRow(base.typeKey, ws)).live_version).toBe(2);
    expect((await versionsOf(cell.id)).map((v) => v.version)).toEqual([1, 2]);
  });
});

describe("migration 0480 backfill", () => {
  it("keeps each existing row as version 1 with the definition the code builds, and a re-run changes nothing", async () => {
    // A cell as it stood before 0480: no version, no pointer.
    await q(
      `insert into widget_definitions
         (type_key, workspace_id, name, description, renderer_type, renderer_source,
          deps, external_hosts, view_renderer_view_types, reads, content_sha256, live_version)
       values ('generated:old', $1, 'Old cell', 'kept as it was', 'frame', $2,
               '{"x":"1.0.0"}', '["https://api.example.com"]', '["table"]',
               '["entities.list"]', 'abc', null)`,
      [WS, MODULE]
    );
    const cell = await cellRow("generated:old", WS);
    expect(cell.live_version).toBeNull();

    await h.client!.exec(M0480);
    expect((await cellRow("generated:old", WS)).live_version).toBe(1);
    const versions = await versionsOf(cell.id);
    expect(versions.map((v) => v.version)).toEqual([1]);
    expect(versions[0]!.created_by).toBeNull();
    expect(versions[0]!.content_sha256).toBe("abc");
    expect(stableStringify(versions[0]!.definition)).toBe(
      stableStringify(await definitionOfRow(cell.id))
    );

    // A re-run keeps nothing and moves no pointer.
    await h.client!.exec(M0480);
    expect(await versionsOf(cell.id)).toEqual(versions);
    expect((await cellRow("generated:old", WS)).live_version).toBe(1);
  });
});
