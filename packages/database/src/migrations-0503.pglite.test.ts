/**
 * REAL-POSTGRES (PGlite) test for migration 0503 — several renderer packs per
 * pod (decision d69849d3):
 *   - it applies twice on top of 0436 + 0449 (idempotent), and the baseline's
 *     renderer slice applies on top of it;
 *   - the one-set index is gone: two packs keep their own host-module sets
 *     (a `react` each), and one pack still cannot hold a module twice;
 *   - `renderer_pack_choices`: one row per (scope, person, content type), the
 *     scope / person checks, and a removed pack takes its choices with it;
 *   - the baseline carries the same lines; the boot coherence list names it.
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
const FILE = "0503_renderer_packs.sql";
const M0436 = read("0436_renderer_bundles.sql");
const M0449 = read("0449_renderer_bundle_updates.sql");
const M0503 = read(FILE);
const BASELINE = read("0000_baseline_schema.sql");

const bundle = (slug: string) =>
  `INSERT INTO renderer_bundles (slug, version, set_sha256, react_version, source, installed_by)
   VALUES ('${slug}', '1.0.0', '${"a".repeat(64)}', '19.2.3', 'synap', 'u-1')`;
const mod = (slug: string, name: string) =>
  `INSERT INTO renderer_host_modules (bundle_slug, module, source, sha256, byte_length)
   VALUES ('${slug}', '${name}', 'export {}', '${"b".repeat(64)}', 9)`;
const choice = (
  contentType: string,
  slug: string,
  scope = "pod",
  userId: string | null = null
) =>
  `INSERT INTO renderer_pack_choices (scope, user_id, content_type, bundle_slug)
   VALUES ('${scope}', ${userId === null ? "NULL" : `'${userId}'`}, '${contentType}', '${slug}')`;
const count = async (sql: string) =>
  (await pg.query<{ n: number }>(sql)).rows[0]!.n;

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(M0436);
  await pg.exec(M0449);
  await pg.exec(M0503);
  await pg.exec(M0503);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

describe("migration 0503 — several renderer packs", () => {
  it("drops the one-set index: two packs keep a react module each", async () => {
    const { rows } = await pg.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_indexes WHERE indexname = 'renderer_host_modules_one_set'`
    );
    expect(rows[0]!.n).toBe(0);
    await pg.exec(
      `BEGIN; ${mod("synap-renderers", "react")}; ${bundle("synap-renderers")}; COMMIT;`
    );
    await pg.exec(`BEGIN; ${mod("acme", "react")}; ${bundle("acme")}; COMMIT;`);
    expect(
      await count(
        `SELECT count(*)::int AS n FROM renderer_host_modules WHERE module = 'react'`
      )
    ).toBe(2);
  });

  it("one pack still holds each module once (the primary key)", async () => {
    await expect(pg.exec(mod("acme", "react"))).rejects.toThrow(
      /renderer_host_modules_pkey/
    );
  });

  it("one pod choice per content type; the default pack is `*`", async () => {
    await pg.exec(choice("*", "synap-renderers"));
    await pg.exec(choice("views.table", "acme"));
    await expect(
      pg.exec(choice("views.table", "synap-renderers"))
    ).rejects.toThrow(/renderer_pack_choices_one/);
    // A person's own choice of the same type is another row (scope user).
    await pg.exec(choice("views.table", "synap-renderers", "user", "u-1"));
    await expect(
      pg.exec(choice("views.table", "acme", "user", "u-1"))
    ).rejects.toThrow(/renderer_pack_choices_one/);
  });

  it("a pod row names no person, a person's row names one, and the scope is known", async () => {
    await expect(
      pg.exec(choice("document", "acme", "pod", "u-1"))
    ).rejects.toThrow(/renderer_pack_choices_user_check/);
    await expect(
      pg.exec(choice("document", "acme", "user", null))
    ).rejects.toThrow(/renderer_pack_choices_user_check/);
    await expect(
      pg.exec(choice("document", "acme", "team", null))
    ).rejects.toThrow(/renderer_pack_choices_scope_check/);
  });

  it("a choice names an installed pack, and a removed pack takes its choices and its set", async () => {
    await expect(pg.exec(choice("document", "nope"))).rejects.toThrow(
      /foreign key/i
    );
    await pg.exec(`DELETE FROM renderer_bundles WHERE slug = 'acme'`);
    expect(
      await count(
        `SELECT count(*)::int AS n FROM renderer_pack_choices WHERE bundle_slug = 'acme'`
      )
    ).toBe(0);
    expect(
      await count(
        `SELECT count(*)::int AS n FROM renderer_host_modules WHERE bundle_slug = 'acme'`
      )
    ).toBe(0);
    // The other pack's choices stay.
    expect(
      await count(`SELECT count(*)::int AS n FROM renderer_pack_choices`)
    ).toBe(2);
  });

  it("the baseline's renderer slice applies on top, and carries the same lines", async () => {
    const from = BASELINE.indexOf("-- Renderer bundles (0436)");
    const to = BASELINE.indexOf("-- Account recovery codes (0294)");
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    await pg.exec(BASELINE.slice(from, to));
    for (const line of [
      'DROP INDEX IF EXISTS "renderer_host_modules_one_set";',
      'CREATE TABLE IF NOT EXISTS "renderer_pack_choices" (',
      'REFERENCES "renderer_bundles"("slug") ON DELETE CASCADE,',
      "CHECK (\"scope\" IN ('pod', 'user')),",
      'CHECK (("scope" = \'user\') = ("user_id" IS NOT NULL))',
      'ON "renderer_pack_choices" ("scope", (coalesce("user_id", \'\')), "content_type");',
    ]) {
      expect(M0503).toContain(line);
      expect(BASELINE).toContain(line);
    }
    expect(REQUIRED_COLUMNS).toContainEqual(
      expect.objectContaining({ table: "renderer_pack_choices", addedBy: FILE })
    );
  });
});
