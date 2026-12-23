/**
 * REAL-POSTGRES (PGlite) test for migration 0573: the pod's board is one per
 * person; every other place keeps one shared board (plan "boards per place"
 * S1, founder 22 Dec 2026).
 *
 * Each case rules a wrong migration out:
 *  - two people may each hold a pod board (0166's index refused the second);
 *  - one person still holds ONE pod board of a type;
 *  - a space, a project and a junction board stay one per place whoever makes
 *    them (an owner part that were NULL there would make every row distinct);
 *  - an unmarked view is unconstrained;
 *  - running it twice is a no-op, and a fresh pod (the baseline's statement)
 *    gets the same index; the boot index check finds the declared one.
 *
 * What this CANNOT see: the lock under real contention, the resolver that
 * converges on the index (`scoped-board.pglite.test.ts` in @synap/api).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { findMissingIndexes } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0573 = read("0573_views_scoped_surface_per_person_pod.sql");
const INDEX_STATEMENT =
  /CREATE UNIQUE INDEX IF NOT EXISTS "views_scoped_surface_uniq_idx"[\s\S]*?;/;
const indexOf = (sql: string, from: string): string => {
  const m = sql.match(INDEX_STATEMENT);
  if (!m) throw new Error(`${from} has no views_scoped_surface_uniq_idx`);
  return m[0];
};
const M0166_INDEX = indexOf(read("0166_views_project_id.sql"), "0166");
/** 0276's two exposure columns on `views` (the marker the backfill sets). */
const EXPOSURE_COLUMNS = (
  read("0276_exposure_substrate.sql").match(
    /ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "exposed_(?:at|by)"[^;]*;/g
  ) ?? []
).join("\n");
const BASELINE_INDEX = indexOf(read("0000_baseline_schema.sql"), "baseline");

const BASELINE = read("0000_baseline_schema.sql");
/**
 * `views` as the baseline creates it (DERIVED, never a hand-built copy:
 * `pglite-ddl-ratchet`), minus its two foreign keys, whose target tables this
 * test does not build. The pattern skips the statement's first word on
 * purpose: the match starts at the line, so it reads the whole statement.
 */
const VIEWS = (() => {
  const m = BASELINE.match(/^.*TABLE IF NOT EXISTS "views" \([\s\S]*?\n\);/m);
  if (!m) throw new Error("baseline has no views table");
  return m[0].replace(
    /\s+REFERENCES "[a-z_]+"\("id"\) ON DELETE (?:CASCADE|SET NULL)/g,
    ""
  );
})();

const ALICE = "alice";
const BOB = "bob";
const SPACE = randomUUID();
const PROJECT = randomUUID();
const LEGACY_PROJECT = randomUUID();

let pg: PGlite;

async function board(
  client: PGlite,
  over: {
    user: string;
    type?: string;
    workspaceId?: string | null;
    projectId?: string | null;
    marked?: boolean;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO views (type, category, name, workspace_id, project_id, user_id, metadata)
     VALUES ($1, 'canvas', $1, $2, $3, $4, $5::jsonb)`,
    [
      over.type ?? "whiteboard",
      over.workspaceId ?? null,
      over.projectId ?? null,
      over.user,
      JSON.stringify(over.marked === false ? {} : { scopedSurface: true }),
    ]
  );
}

async function indexDef(client: PGlite): Promise<string | undefined> {
  const r = await client.query<{ indexdef: string }>(
    `SELECT indexdef FROM pg_indexes WHERE indexname = 'views_scoped_surface_uniq_idx'`
  );
  return r.rows[0]?.indexdef;
}

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(VIEWS);
  await pg.exec(EXPOSURE_COLUMNS);
  await pg.exec(M0166_INDEX);
  // A pod as 0166 left it: one person's pod board, a project's own board
  // made per creator (not exposed), a space board, an unmarked project view.
  await board(pg, { user: ALICE });
  await board(pg, { user: ALICE, projectId: LEGACY_PROJECT });
  await board(pg, { user: ALICE, type: "bento", workspaceId: SPACE });
  await board(pg, {
    user: ALICE,
    projectId: LEGACY_PROJECT,
    type: "table",
    marked: false,
  });
  await pg.exec(M0573);
  await pg.exec(M0573);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

describe("migration 0573 — one pod board per person, one board per other place", () => {
  it("an existing project board is shared: exposed to its project, by its creator; nothing else is marked", async () => {
    const r = await pg.query<{
      type: string;
      marked: string | null;
      workspace_id: string | null;
      exposed: boolean;
      exposed_by: string | null;
    }>(
      `SELECT type, metadata->>'scopedSurface' AS marked, workspace_id,
              exposed_at IS NOT NULL AS exposed, exposed_by
         FROM views WHERE user_id = $1
        ORDER BY type, exposed_at IS NOT NULL`,
      [ALICE]
    );
    expect(r.rows).toEqual([
      // the space board: shared through the space, no marker
      {
        type: "bento",
        marked: "true",
        workspace_id: SPACE,
        exposed: false,
        exposed_by: null,
      },
      // the unmarked project view: not a board, untouched
      {
        type: "table",
        marked: null,
        workspace_id: null,
        exposed: false,
        exposed_by: null,
      },
      // the pod board stays private
      {
        type: "whiteboard",
        marked: "true",
        workspace_id: null,
        exposed: false,
        exposed_by: null,
      },
      // the project's own board: exposed, by its creator
      {
        type: "whiteboard",
        marked: "true",
        workspace_id: null,
        exposed: true,
        exposed_by: ALICE,
      },
    ]);
  });

  it("a second person gets their own pod board", async () => {
    await expect(board(pg, { user: BOB })).resolves.toBeUndefined();
  });

  it("one person still holds one pod board of a type", async () => {
    await expect(board(pg, { user: ALICE })).rejects.toThrow(
      /views_scoped_surface_uniq_idx|duplicate key/
    );
    await expect(
      board(pg, { user: ALICE, type: "bento" })
    ).resolves.toBeUndefined();
  });

  it("a space, a project and a junction board stay one per place, whoever makes them", async () => {
    for (const place of [
      { workspaceId: SPACE },
      { projectId: PROJECT },
      { workspaceId: SPACE, projectId: PROJECT },
    ]) {
      await board(pg, { user: ALICE, ...place });
      await expect(board(pg, { user: BOB, ...place })).rejects.toThrow(
        /views_scoped_surface_uniq_idx|duplicate key/
      );
    }
  });

  it("an unmarked view is unconstrained", async () => {
    await board(pg, { user: ALICE, workspaceId: SPACE, marked: false });
    await board(pg, { user: ALICE, workspaceId: SPACE, marked: false });
    await board(pg, { user: ALICE, marked: false });
  });

  it("the owner joins the key only for the pod place", async () => {
    // pg_indexes lays a CASE out over several lines: read it as one.
    const def = (await indexDef(pg))?.replace(/\s+/g, " ");
    expect(def).toMatch(
      /CASE WHEN .*workspace_id IS NULL.*project_id IS NULL.*THEN user_id ELSE ''::text END/
    );
    expect(def).toMatch(/WHERE .*scopedSurface.*'true'/);
  });

  it("fresh pod: the baseline's statement, then 0166 and 0573, leave the same index; the boot check finds it", async () => {
    const fresh = new PGlite();
    try {
      await fresh.exec(VIEWS);
      await fresh.exec(EXPOSURE_COLUMNS);
      await fresh.exec(BASELINE_INDEX);
      await fresh.exec(M0166_INDEX); // IF NOT EXISTS: a no-op on the baseline's
      await fresh.exec(M0573);
      expect(await indexDef(fresh)).toEqual(await indexDef(pg));
      const query = async (
        strings: TemplateStringsArray,
        ...values: unknown[]
      ) =>
        (
          await fresh.query(
            strings.reduce((sql, s, i) => `${sql}$${i}${s}`),
            values
          )
        ).rows;
      const missing =
        (await findMissingIndexes(query as never)).find(
          (m) => m.table === "views"
        )?.missing ?? [];
      expect(missing).toEqual([]);
      // Non-vacuity: the boot check does look for this index on `views`.
      const bare = new PGlite();
      try {
        await bare.exec(VIEWS);
        const bareQuery = async (
          strings: TemplateStringsArray,
          ...values: unknown[]
        ) =>
          (
            await bare.query(
              strings.reduce((sql, s, i) => `${sql}$${i}${s}`),
              values
            )
          ).rows;
        expect(
          (await findMissingIndexes(bareQuery as never)).find(
            (m) => m.table === "views"
          )?.missing
        ).toEqual(["views_scoped_surface_uniq_idx"]);
      } finally {
        await bare.close();
      }
    } finally {
      await fresh.close();
    }
  });
});
