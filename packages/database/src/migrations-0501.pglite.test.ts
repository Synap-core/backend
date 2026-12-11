/**
 * REAL-POSTGRES (PGlite) test for migration 0501: a playbook DECLARES its work
 * type (`playbooks.work`, decision 6b4012f0).
 *  - idempotent, and its column and check mirrored in the baseline;
 *  - default `work-folder`, only `code` or `work-folder` stored;
 *  - the backfill keeps as code every playbook the removed inference read as
 *    code (a code deliverable on it or a stage, a repo/branch param), and no
 *    other (run twice: re-runnable).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0501 = read("0501_playbook_work.sql");
const BASELINE = read("0000_baseline_schema.sql");

/** Each case: a playbook's declarations, and what 0501 must leave on it. */
const CASES: Array<{
  name: string;
  expected_outputs?: unknown;
  stages?: unknown;
  params?: unknown;
  work: "code" | "work-folder";
}> = [
  { name: "plain", work: "work-folder" },
  {
    name: "content",
    stages: [
      { key: "script", expectedOutputs: [{ kind: "document", label: "S" }] },
    ],
    params: [{ name: "platform", type: "text" }],
    work: "work-folder",
  },
  {
    name: "pr-on-playbook",
    expected_outputs: [{ kind: "pull_request", label: "PR" }],
    work: "code",
  },
  {
    name: "design-on-playbook",
    expected_outputs: [{ kind: "design", label: "D" }],
    work: "code",
  },
  {
    name: "branch-on-a-stage",
    stages: [
      { key: "a" },
      { key: "b", expectedOutputs: [{ kind: "branch", label: "B" }] },
    ],
    work: "code",
  },
  {
    name: "code-on-a-stage",
    stages: [{ key: "a", expectedOutputs: [{ kind: "code", label: "C" }] }],
    work: "code",
  },
  {
    name: "repo-param",
    params: [{ name: "repo", type: "text" }],
    work: "code",
  },
  {
    name: "branch-param",
    params: [{ name: "branch", type: "text" }],
    work: "code",
  },
  {
    name: "not-lists",
    expected_outputs: { kind: "pull_request" },
    stages: "nope",
    params: 3,
    work: "work-folder",
  },
];

const lit = (v: unknown) => `'${JSON.stringify(v ?? []).replace(/'/g, "''")}'`;

let pg: PGlite;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`CREATE TABLE "playbooks" (
    "id" serial PRIMARY KEY,
    "name" text NOT NULL,
    "expected_outputs" jsonb NOT NULL DEFAULT '[]'::jsonb,
    "stages" jsonb NOT NULL DEFAULT '[]'::jsonb,
    "params" jsonb NOT NULL DEFAULT '[]'::jsonb,
    "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb
  )`);
  for (const c of CASES) {
    await pg.exec(
      `INSERT INTO "playbooks" ("name", "expected_outputs", "stages", "params") VALUES ('${c.name}', ${lit(c.expected_outputs)}, ${lit(c.stages)}, ${lit(c.params)})`
    );
  }
  // Installed from a template: the reconcile's baseline (marketSource).
  for (const [name, outputs, baseline] of [
    ["installed-code", [{ kind: "pull_request" }], { goalTemplate: "g" }],
    ["installed-folder", [], { goalTemplate: "g" }],
    ["installed-stamped", [], { goalTemplate: "g", work: "code" }],
  ] as const) {
    await pg.exec(
      `INSERT INTO "playbooks" ("name", "expected_outputs", "metadata") VALUES ('${name}', ${lit(outputs)}, ${lit({ marketSource: { packageSlug: "builder", baseline }, triggers: ["x"] })})`
    );
  }
  await pg.exec(M0501);
  await pg.exec(M0501);
}, 60_000);
afterAll(async () => pg?.close());

const workOf = async (name: string) =>
  (
    await pg.query<{ work: string }>(
      `SELECT "work" FROM "playbooks" WHERE "name" = '${name}'`
    )
  ).rows[0]?.work;

describe("migration 0501", () => {
  it("mirrors its column and check in the baseline, and the coherence list carries the column", () => {
    // The column and its check, statement by statement (the backfill is the
    // migration's own: a fresh pod has no row to backfill).
    const column = M0501.slice(
      M0501.indexOf("ALTER TABLE"),
      M0501.indexOf("\n", M0501.indexOf("ALTER TABLE"))
    );
    const check = M0501.slice(
      M0501.indexOf("DO $$"),
      M0501.indexOf("END $$;") + "END $$;".length
    );
    expect(column).toContain('"work" text NOT NULL DEFAULT');
    expect(check).toContain('"playbooks_work_ck"');
    expect(BASELINE).toContain(column);
    expect(BASELINE).toContain(check);
    expect(REQUIRED_COLUMNS).toContainEqual({
      table: "playbooks",
      column: "work",
      addedBy: "0501_playbook_work.sql",
    });
  });

  it("backfills code on exactly the playbooks the removed inference read as code", async () => {
    for (const c of CASES) {
      expect(await workOf(c.name), c.name).toBe(c.work);
    }
  });

  it("stores only a work type, default work-folder", async () => {
    await pg.exec(`INSERT INTO "playbooks" ("name") VALUES ('fresh')`);
    expect(await workOf("fresh")).toBe("work-folder");
    await expect(
      pg.exec(
        `UPDATE "playbooks" SET "work" = 'playbook' WHERE "name" = 'fresh'`
      )
    ).rejects.toThrow(/playbooks_work_ck/);
  });

  it("records the stored work in an installed playbook's baseline, once, and touches nothing else", async () => {
    const metaOf = async (name: string) =>
      (
        await pg.query<{ metadata: Record<string, any> }>(
          `SELECT "metadata" FROM "playbooks" WHERE "name" = '${name}'`
        )
      ).rows[0]!.metadata;
    expect((await metaOf("installed-code")).marketSource.baseline).toEqual({
      goalTemplate: "g",
      work: "code",
    });
    expect((await metaOf("installed-folder")).marketSource.baseline).toEqual({
      goalTemplate: "g",
      work: "work-folder",
    });
    // A baseline that already records one keeps it.
    expect((await metaOf("installed-stamped")).marketSource.baseline.work).toBe(
      "code"
    );
    expect((await metaOf("installed-code")).triggers).toEqual(["x"]);
    // A playbook not installed from a template gets no baseline.
    expect(await metaOf("plain")).toEqual({});
  });
});
