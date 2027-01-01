/**
 * The cell version LIFECYCLE (slice V3) on PGlite, through the real
 * `defineCell`, the real versions store and migrations 0480 + 0482:
 *
 *  - a DRAFT is kept beside the live version: the cell row, its source and
 *    its live pointer do not move;
 *  - only an OWNER or ADMIN of the cell's space makes a draft live (a pod
 *    admin for a pod-wide cell); an editor, a non-admin and an acting agent
 *    are refused and nothing moves;
 *  - approving keeps a NEW live version naming the draft (`approved_from`);
 *    the draft stays a draft; states read live / superseded / approved;
 *  - revise copies a kept version into a new draft;
 *  - sendForReview files a `cell/define` proposal NAMING the draft, through
 *    the gate as the person's own review request; a pending proposal naming
 *    it reads `in_review`;
 *  - the approval re-check refuses a payload that drifted from its draft.
 *
 * Who may read and write the space (`canRead` / `canWrite`), the person's
 * role (`getWorkspaceMembership`), pod admin and the gate are switched per
 * test; everything else is real.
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
  role: "owner" as string | null,
  podAdmin: false,
  gateCalls: [] as Array<Record<string, unknown>>,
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
    getWorkspaceMembership: async () => (h.role ? { role: h.role } : null),
  };
});
vi.mock("../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock("../../access/door.js", () => ({
  userPrincipal: (userId: string) => ({ userId }),
  canRead: async () => h.role !== null,
  canWrite: async () => ["owner", "admin", "editor"].includes(h.role ?? ""),
}));
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async () => h.podAdmin,
}));
vi.mock("../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: async (opts: Record<string, unknown>) => {
    h.gateCalls.push(opts);
    return {
      granted: false,
      proposalId: "33333333-3333-4333-8333-333333333333",
      reviewPath: "/open/33333333-3333-4333-8333-333333333333",
    };
  },
}));

import { runWithActingAgent, runWithGrant } from "@synap/database";
import { widgetDefinitions } from "@synap/database/schema";
import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import { defineCell } from "./define-cell.js";
import {
  approveCellDraft,
  cellDefinePayloadMatchesDraft,
  cellDefinePayloadOfDraft,
  getCellVersion,
  listCellVersions,
  reviseCellVersion,
  saveCellDraft,
  sendCellDraftForReview,
} from "./cell-version-lifecycle.js";
import { runAsBrowserPerson } from "../../utils/device-session.js";

const here = dirname(fileURLToPath(import.meta.url));
const migration = (file: string) =>
  readFileSync(
    resolve(here, `../../../../database/migrations/${file}`),
    "utf8"
  );

const WS = "11111111-1111-4111-8111-111111111111";
const MODULE = "export default function Cell() { return null; }";
const MODULE_V2 = "export default function Cell() { return 'v2'; }";
const TYPE_KEY = "deal-card";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

interface Row {
  id: string;
  live_version: number | null;
  renderer_source: string;
  updated_at: Date;
}
const rowOf = async (ws: string | null) => {
  const r = await q<Row>(
    `select id, live_version, renderer_source, updated_at from widget_definitions
      where type_key = $1 and workspace_id is not distinct from $2`,
    [TYPE_KEY, ws]
  );
  expect(r.rows).toHaveLength(1);
  return r.rows[0]!;
};
const versionsOf = async (cellId: string) =>
  (
    await q<{
      version: number;
      draft: boolean;
      approved_from: number | null;
      created_by: string | null;
      definition: Record<string, unknown>;
    }>(
      `select version, draft, approved_from, created_by, definition
         from widget_definition_versions
        where widget_definition_id = $1 order by version`,
      [cellId]
    )
  ).rows;

/** A live cell at version 1, written by an owner. */
const liveCell = async (ws: string | null) => {
  await defineCell({
    name: "Deal card",
    typeKey: TYPE_KEY,
    workspaceId: ws,
    rendererSource: MODULE,
    userId: "owner-1",
  });
  return rowOf(ws);
};

beforeAll(async () => {
  await h.client!.exec(pgliteTableDdl(widgetDefinitions as never));
  await h.client!.exec(
    `CREATE UNIQUE INDEX widget_def_type_key_workspace_uniq ON widget_definitions (type_key, workspace_id);`
  );
  await h.client!.exec(migration("0480_widget_definition_versions.sql"));
  await h.client!.exec(migration("0482_widget_definition_version_drafts.sql"));
  // Only the columns the "in review" read touches.
  await h.client!.exec(`
    create table proposals (
      id uuid primary key default gen_random_uuid(),
      target_type text, proposal_type text, status text,
      workspace_id uuid, data jsonb
    );`);
}, 60_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from widget_definitions; delete from widget_definition_versions; delete from proposals;`
  );
  h.role = "owner";
  h.podAdmin = false;
  h.gateCalls.length = 0;
});

describe("a draft is kept beside the live version, never live", () => {
  it("saveDraft keeps version 2 as a draft; the row, its source and its pointer do not move", async () => {
    const before = await liveCell(WS);
    h.role = "editor";
    const out = await saveCellDraft({
      cellId: before.id,
      userId: "editor-1",
      changes: { rendererSource: MODULE_V2, description: "v2" },
    });
    expect(out.version).toBe(2);

    const after = await rowOf(WS);
    expect(after.live_version).toBe(1);
    expect(after.renderer_source).toBe(MODULE);
    expect(after.updated_at).toEqual(before.updated_at);

    const versions = await versionsOf(before.id);
    expect(versions.map((v) => [v.version, v.draft])).toEqual([
      [1, false],
      [2, true],
    ]);
    expect(versions[1]!.definition.rendererSource).toBe(MODULE_V2);
    expect(versions[1]!.definition.description).toBe("v2");
    expect(versions[1]!.created_by).toBe("editor-1");

    const listed = await listCellVersions({
      cellId: before.id,
      userId: "editor-1",
    });
    expect(listed.liveVersion).toBe(1);
    expect(listed.versions.map((v) => [v.version, v.state])).toEqual([
      [2, "draft"],
      [1, "live"],
    ]);
  });

  it("refuses a declaration outside the ceiling, and keeps nothing", async () => {
    const cell = await liveCell(WS);
    await expect(
      saveCellDraft({
        cellId: cell.id,
        userId: "owner-1",
        changes: { reads: ["not.an.op"] },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await versionsOf(cell.id)).toHaveLength(1);
  });

  it("an acting agent keeps no draft (it uses synap_create_cell)", async () => {
    const cell = await liveCell(WS);
    await expect(
      runWithActingAgent("agent-1", () =>
        saveCellDraft({
          cellId: cell.id,
          userId: "owner-1",
          changes: { rendererSource: MODULE_V2 },
        })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await versionsOf(cell.id)).toHaveLength(1);
  });

  it("a reader who may not write keeps no draft", async () => {
    const cell = await liveCell(WS);
    h.role = "viewer";
    await expect(
      saveCellDraft({
        cellId: cell.id,
        userId: "viewer-1",
        changes: { rendererSource: MODULE_V2 },
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await versionsOf(cell.id)).toHaveLength(1);
  });
});

describe("only an owner or admin makes a draft live", () => {
  const draftOf = async (ws: string | null) => {
    const cell = await liveCell(ws);
    await saveCellDraft({
      cellId: cell.id,
      userId: "editor-1",
      changes: { rendererSource: MODULE_V2 },
    });
    return cell;
  };

  it.each(["editor", "viewer", null] as const)(
    "a space %s is refused, and nothing moves",
    async (role) => {
      const cell = await draftOf(WS);
      h.role = role;
      await expect(
        approveCellDraft({ cellId: cell.id, version: 2, userId: "someone" })
      ).rejects.toMatchObject({ code: role ? "FORBIDDEN" : "NOT_FOUND" });
      const after = await rowOf(WS);
      expect(after.live_version).toBe(1);
      expect(after.renderer_source).toBe(MODULE);
      expect(await versionsOf(cell.id)).toHaveLength(2);
    }
  );

  it.each(["owner", "admin"] as const)(
    "a space %s makes it live: a new live version names the draft, the draft stays a draft",
    async (role) => {
      const cell = await draftOf(WS);
      h.role = role;
      const out = await approveCellDraft({
        cellId: cell.id,
        version: 2,
        userId: `${role}-1`,
      });
      expect(out.liveVersion).toBe(3);
      const after = await rowOf(WS);
      expect(after.live_version).toBe(3);
      expect(after.renderer_source).toBe(MODULE_V2);
      const versions = await versionsOf(cell.id);
      expect(
        versions.map((v) => [v.version, v.draft, v.approved_from])
      ).toEqual([
        [1, false, null],
        [2, true, null],
        [3, false, 2],
      ]);
      expect(versions[2]!.created_by).toBe(`${role}-1`);
      // An owner's own approve (no review) of a draft that declares nothing
      // stores the read ops its source names (none here), never NULL: a
      // cell that declares nothing reads nothing (finding e8258461).
      const { rows: readsRow } = await q<{ reads: unknown }>(
        `select reads from widget_definitions where id = $1`,
        [cell.id]
      );
      expect(readsRow[0]!.reads).toEqual([]);
      const listed = await listCellVersions({ cellId: cell.id, userId: "x" });
      expect(listed.versions.map((v) => [v.version, v.state])).toEqual([
        [3, "live"],
        [2, "approved"],
        [1, "superseded"],
      ]);
    }
  );

  const SITE = "https://api.example.org";
  it.each([
    ["other code", { rendererSource: MODULE_V2 }, undefined, null],
    ["more reads", { reads: [{ op: "documents.get" }] }, undefined, null],
    ["another name only", { name: "Renamed" }, undefined, [SITE]],
    [
      "other code, its review listing the site",
      { rendererSource: MODULE_V2 },
      { externalHosts: [SITE], sitesAllowedBy: "person" as const },
      [SITE],
    ],
  ])(
    "made live with %s: the websites the cell had stay only as the rule says",
    async (_what, changes, allowed, kept) => {
      vi.stubEnv("PUBLIC_URL", "https://pod.acme.example");
      const cell = await liveCell(WS);
      await q(
        `update widget_definitions set external_hosts = $1 where id = $2`,
        [JSON.stringify([SITE]), cell.id]
      );
      await saveCellDraft({
        cellId: cell.id,
        userId: "editor-1",
        changes: changes as never,
      });
      h.role = "owner";
      await runAsBrowserPerson(() =>
        approveCellDraft({
          cellId: cell.id,
          version: 2,
          userId: "owner-1",
          allowed,
        })
      );
      const { rows } = await q<{ external_hosts: string[] | null }>(
        `select external_hosts from widget_definitions where id = $1`,
        [cell.id]
      );
      expect(rows[0]!.external_hosts).toEqual(kept);
    }
  );

  it("an acting agent never approves, even with an owner behind it", async () => {
    const cell = await draftOf(WS);
    await expect(
      runWithActingAgent("agent-1", () =>
        approveCellDraft({ cellId: cell.id, version: 2, userId: "owner-1" })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await rowOf(WS)).live_version).toBe(1);
  });

  it("a pod-wide cell: a pod admin only", async () => {
    h.podAdmin = true;
    const cell = await draftOf(null);
    h.podAdmin = false;
    await expect(
      approveCellDraft({ cellId: cell.id, version: 2, userId: "owner-1" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await rowOf(null)).live_version).toBe(1);
    h.podAdmin = true;
    await approveCellDraft({ cellId: cell.id, version: 2, userId: "admin-1" });
    expect((await rowOf(null)).live_version).toBe(3);
  });

  it("a draft saved before the live version moved is refused: it would overwrite it unseen", async () => {
    const cell = await draftOf(WS);
    await defineCell({
      name: "Deal card",
      typeKey: TYPE_KEY,
      workspaceId: WS,
      rendererSource: "export default () => 'v3, written after the draft';",
      userId: "owner-1",
    });
    expect((await rowOf(WS)).live_version).toBe(3);
    await expect(
      approveCellDraft({ cellId: cell.id, version: 2, userId: "owner-1" })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await rowOf(WS)).live_version).toBe(3);
  });

  it("an owner's key whose grant does not name cell.define cannot approve", async () => {
    const cell = await draftOf(WS);
    const readOnly = {
      scopes: [
        {
          permissions: ["entity"],
          workspaceIds: null,
          projectIds: null,
          entityIds: null,
        },
      ],
      clientId: null,
    };
    await expect(
      runWithGrant(readOnly as never, () =>
        approveCellDraft({ cellId: cell.id, version: 2, userId: "owner-1" })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await rowOf(WS)).live_version).toBe(1);
  });

  it("a version that is not a draft cannot be approved (revise it first)", async () => {
    const cell = await liveCell(WS);
    await expect(
      approveCellDraft({ cellId: cell.id, version: 1, userId: "owner-1" })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("revise and review", () => {
  it("revise copies a kept version into a new draft", async () => {
    const cell = await liveCell(WS);
    await defineCell({
      name: "Deal card",
      typeKey: TYPE_KEY,
      workspaceId: WS,
      rendererSource: MODULE_V2,
      userId: "owner-1",
    });
    const out = await reviseCellVersion({
      cellId: cell.id,
      version: 1,
      userId: "owner-1",
    });
    expect(out.version).toBe(3);
    const v3 = await getCellVersion({
      cellId: cell.id,
      version: 3,
      userId: "x",
    });
    expect(v3.draft).toBe(true);
    expect(v3.definition.rendererSource).toBe(MODULE);
    expect(v3.state).toBe("draft");
    expect((await rowOf(WS)).live_version).toBe(2);
  });

  it("sendForReview files a cell/define proposal naming the draft, as the person's own review request", async () => {
    const cell = await liveCell(WS);
    h.role = "editor";
    await saveCellDraft({
      cellId: cell.id,
      userId: "editor-1",
      changes: { rendererSource: MODULE_V2 },
    });
    const out = await sendCellDraftForReview({
      cellId: cell.id,
      version: 2,
      userId: "editor-1",
    });
    expect(out.status).toBe("proposed");
    expect(h.gateCalls).toHaveLength(1);
    const call = h.gateCalls[0]!;
    expect(call).toMatchObject({
      subjectType: "cell",
      action: "define",
      workspaceId: WS,
      personRequestsReview: true,
    });
    const data = call.data as Record<string, unknown>;
    expect(data.cellVersion).toEqual({ cellId: cell.id, version: 2 });
    expect(data.rendererSource).toBe(MODULE_V2);
    expect(data.typeKey).toBe(TYPE_KEY);
    // Nothing went live.
    expect((await rowOf(WS)).live_version).toBe(1);

    // A pending proposal naming it reads "in review"; a second send dedupes.
    await q(
      `insert into proposals (target_type, proposal_type, status, workspace_id, data)
       values ('cell', 'define', 'pending', $1, $2)`,
      [WS, JSON.stringify({ data })]
    );
    const v2 = await getCellVersion({
      cellId: cell.id,
      version: 2,
      userId: "x",
    });
    expect(v2.state).toBe("in_review");
    const again = await sendCellDraftForReview({
      cellId: cell.id,
      version: 2,
      userId: "editor-1",
    });
    expect(again.deduped).toBe(true);
    expect(h.gateCalls).toHaveLength(1);
  });

  it("the approval re-check: a payload that drifted from its draft does not match", async () => {
    const cell = await liveCell(WS);
    await saveCellDraft({
      cellId: cell.id,
      userId: "owner-1",
      changes: { rendererSource: MODULE_V2 },
    });
    const v2 = await getCellVersion({
      cellId: cell.id,
      version: 2,
      userId: "x",
    });
    const ref = { id: cell.id, typeKey: TYPE_KEY, workspaceId: WS };
    const payload = cellDefinePayloadOfDraft(ref, 2, v2.definition);
    expect(cellDefinePayloadMatchesDraft(payload, ref, 2, v2.definition)).toBe(
      true
    );
    expect(
      cellDefinePayloadMatchesDraft(
        { ...payload, rendererSource: "export default () => 'swapped';" },
        ref,
        2,
        v2.definition
      )
    ).toBe(false);
    expect(
      cellDefinePayloadMatchesDraft(
        { ...payload, reads: ["entities.list"] },
        ref,
        2,
        v2.definition
      )
    ).toBe(false);
  });
});

describe("migration 0482", () => {
  it("is re-runnable, and a version kept by a live write is not a draft", async () => {
    const cell = await liveCell(WS);
    await h.client!.exec(
      migration("0482_widget_definition_version_drafts.sql")
    );
    const [v1] = await versionsOf(cell.id);
    expect(v1!.draft).toBe(false);
    expect(v1!.approved_from).toBeNull();
  });
});
