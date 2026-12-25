/**
 * REAL-POSTGRES (PGlite) test for migration 0582: hands-off windows. Idempotent;
 * the baseline carries the same table; boot coherence names it; the database
 * itself holds the 7 day limit and one open window per person.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (file: string) =>
  readFileSync(resolve(HERE, "../migrations", file), "utf8");
const M0582 = read("0582_hands_off_windows.sql");

const insert = (hours: number, actions = "{merge}") =>
  `insert into hands_off_windows (user_id, actions, repos, expires_at) values ('u', '${actions}', '{a/b}', now() + interval '${hours} hours')`;

describe("migration 0582: hands_off_windows", () => {
  it("runs twice, and holds the limits", async () => {
    const pg = new PGlite();
    await pg.exec(M0582);
    await pg.exec(M0582);
    await expect(pg.exec(insert(169))).rejects.toThrow(/length_check/);
    await expect(pg.exec(insert(0))).rejects.toThrow(/length_check/);
    await expect(pg.exec(insert(1, "{plan}"))).rejects.toThrow(/scope_check/);
    await expect(pg.exec(insert(1, "{}"))).rejects.toThrow(/scope_check/);
    // CONTROL: the longest allowed one goes in; a second open one does not.
    await pg.exec(insert(168));
    await expect(pg.exec(insert(1))).rejects.toThrow(
      /uq_hands_off_windows_open/
    );
    await pg.exec(`update hands_off_windows set ended_at = now()`);
    await pg.exec(insert(1));
  });

  it("the baseline and the coherence list carry it", () => {
    const ddl = M0582.slice(M0582.indexOf('"hands_off_windows" (')).trim();
    expect(read("0000_baseline_schema.sql")).toContain(ddl);
    expect(REQUIRED_COLUMNS).toContainEqual({
      table: "hands_off_windows",
      column: "expires_at",
      addedBy: "0582_hands_off_windows.sql",
    });
  });
});
