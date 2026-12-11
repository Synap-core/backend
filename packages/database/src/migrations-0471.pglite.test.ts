/**
 * REAL-POSTGRES (PGlite) test for migration 0471 — personalities, slice 1:
 *   - creates `personalities` with exactly the drizzle schema's columns;
 *   - seeds the four lenses as pod-wide SYSTEM rows, once (a second run and
 *     an edited seed row are left alone);
 *   - a slug is unique once pod-wide and once per owner; a person may reuse a
 *     pod-wide slug for their own;
 *   - the checks refuse a pod row with an owner, a person row without one, an
 *     unknown model tier and a malformed slug;
 *   - the baseline carries the table and the boot coherence list names it.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { personalities } from "./schema/personalities.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0471 = read("0471_personalities.sql");
const BASELINE = read("0000_baseline_schema.sql");

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(M0471);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

const insert = (
  slug: string,
  scope: string,
  owner: string | null,
  extra: { modelTier?: string } = {}
) =>
  pg.query(
    `INSERT INTO personalities (slug, name, scope, owner_user_id, model_tier)
     VALUES ($1, $1, $2, $3, $4)`,
    [slug, scope, owner, extra.modelTier ?? null]
  );

describe("migration 0471 — personalities", () => {
  it("creates the table with the drizzle columns (but 0504's)", async () => {
    const { rows } = await pg.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'personalities'`
    );
    // 0504 (personalities, one object) adds what a duty carried.
    const by0504 = REQUIRED_COLUMNS.filter(
      (c) =>
        c.addedBy === "0504_personalities_one_object.sql" &&
        c.table === "personalities"
    ).map((c) => c.column);
    expect(by0504.length).toBeGreaterThan(0);
    expect(rows.map((r) => r.column_name).sort()).toEqual(
      getTableConfig(personalities)
        .columns.map((c) => c.name)
        .filter((n) => !by0504.includes(n))
        .sort()
    );
  });

  it("seeds the four lenses as pod-wide system rows, once", async () => {
    await pg.query(
      `UPDATE personalities SET instructions = 'edited' WHERE slug = 'critic'`
    );
    await pg.exec(M0471);
    const { rows } = await pg.query<{
      slug: string;
      scope: string;
      origin: string;
      owner_user_id: string | null;
      instructions: string;
    }>(
      `SELECT slug, scope, origin, owner_user_id, instructions FROM personalities ORDER BY slug`
    );
    expect(rows.map((r) => r.slug)).toEqual([
      "brainstorm",
      "cofounder",
      "critic",
      "operator",
    ]);
    expect(
      rows.every(
        (r) =>
          r.scope === "pod" && r.origin === "system" && r.owner_user_id === null
      )
    ).toBe(true);
    // The person's edit survives a re-run.
    expect(rows.find((r) => r.slug === "critic")!.instructions).toBe("edited");
    expect(rows.find((r) => r.slug === "cofounder")!.instructions).toMatch(
      /^Engage as a strategic peer/
    );
  });

  it("a slug is unique once pod-wide and once per owner", async () => {
    await expect(insert("critic", "pod", null)).rejects.toThrow();
    await insert("critic", "person", "alice");
    await expect(insert("critic", "person", "alice")).rejects.toThrow();
    await insert("critic", "person", "bob");
  });

  it("refuses a malformed row", async () => {
    await expect(insert("x-pod-owned", "pod", "alice")).rejects.toThrow();
    await expect(insert("x-unowned", "person", null)).rejects.toThrow();
    await expect(insert("x-scope", "space", "alice")).rejects.toThrow();
    await expect(
      insert("x-tier", "person", "alice", { modelTier: "gpt-5" })
    ).rejects.toThrow();
    await expect(insert("Bad Slug", "person", "alice")).rejects.toThrow();
    await insert("x-tier-ok", "person", "alice", { modelTier: "advanced" });
  });

  it("the baseline carries the table and the boot coherence list names it", () => {
    expect(BASELINE).toContain('CREATE TABLE IF NOT EXISTS "personalities"');
    expect(BASELINE).toContain('"personalities_pod_slug_uidx"');
    expect(BASELINE).toContain('"personalities_person_slug_uidx"');
    const named = REQUIRED_COLUMNS.filter(
      (c) => c.addedBy === "0471_personalities.sql"
    ).map((c) => c.table);
    expect(named).toEqual(["personalities"]);
  });
});
