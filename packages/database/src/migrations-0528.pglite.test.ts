/**
 * REAL-POSTGRES (PGlite) test for migration 0528 — a pod has exactly one
 * owner (founder, 15 Dec 2026, "Change the owner"):
 *   - a second `owner` row in the `pod-admin` system space is refused, by
 *     insert and by promotion;
 *   - an ordinary space still takes several owners;
 *   - the transfer's order (demote the old owner, then seat the new one)
 *     goes through;
 *   - the baseline's copy holds on a fresh pod, where it runs BEFORE 0039
 *     adds `workspaces.system_slug` (an owner row must not error there);
 *   - the migration runs twice.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0528 = read("0528_pod_admin_one_owner.sql");
const BASELINE = read("0000_baseline_schema.sql");
/** The baseline's 0528 block: from its marker to the end of the file. */
const BASELINE_0528 = BASELINE.slice(BASELINE.indexOf("\n-- 0528:"));

const POD_ADMIN = "00000000-0000-0000-0000-0000000000aa";
const STUDIO = "00000000-0000-0000-0000-0000000000bb";

const TABLES = `
  CREATE TABLE workspaces (id uuid PRIMARY KEY, name text, system_slug text);
  CREATE TABLE workspace_members (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id text NOT NULL,
    role text NOT NULL
  );
`;

const member = (pg: PGlite, ws: string, user: string, role: string) =>
  pg.query(
    `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)`,
    [ws, user, role]
  );
const setRole = (pg: PGlite, ws: string, user: string, role: string) =>
  pg.query(
    `UPDATE workspace_members SET role = $3 WHERE workspace_id = $1 AND user_id = $2`,
    [ws, user, role]
  );
const ownersOf = async (pg: PGlite, ws: string) =>
  (
    await pg.query<{ user_id: string }>(
      `SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND role = 'owner' ORDER BY user_id`,
      [ws]
    )
  ).rows.map((r) => r.user_id);

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(TABLES);
  await pg.exec(`
    INSERT INTO workspaces (id, name, system_slug) VALUES
      ('${POD_ADMIN}', 'Pod admin', 'pod-admin'),
      ('${STUDIO}', 'Studio', NULL);
  `);
  await pg.exec(M0528);
  // Runs twice.
  await pg.exec(M0528);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

describe("0528 — one owner per pod", () => {
  it("seats the first owner, refuses a second one by insert", async () => {
    await member(pg, POD_ADMIN, "operator", "owner");
    await expect(member(pg, POD_ADMIN, "intruder", "owner")).rejects.toThrow(
      /exactly one owner/
    );
    expect(await ownersOf(pg, POD_ADMIN)).toEqual(["operator"]);
  });

  it("refuses promoting an admin to a second owner", async () => {
    await member(pg, POD_ADMIN, "client", "admin");
    await expect(setRole(pg, POD_ADMIN, "client", "owner")).rejects.toThrow(
      /exactly one owner/
    );
    expect(await ownersOf(pg, POD_ADMIN)).toEqual(["operator"]);
  });

  it("lets the owner row itself be rewritten (no false refusal on its own id)", async () => {
    await setRole(pg, POD_ADMIN, "operator", "owner");
    expect(await ownersOf(pg, POD_ADMIN)).toEqual(["operator"]);
  });

  it("an ordinary space still takes several owners", async () => {
    await member(pg, STUDIO, "operator", "owner");
    await member(pg, STUDIO, "client", "owner");
    expect(await ownersOf(pg, STUDIO)).toEqual(["client", "operator"]);
  });

  it("the transfer's order goes through: demote, then seat", async () => {
    await pg.exec("BEGIN");
    await setRole(pg, POD_ADMIN, "operator", "admin");
    await setRole(pg, POD_ADMIN, "client", "owner");
    await pg.exec("COMMIT");
    expect(await ownersOf(pg, POD_ADMIN)).toEqual(["client"]);
  });
});

describe("0528 — the baseline's copy", () => {
  it("is in the baseline, and holds before 0039 adds system_slug", async () => {
    expect(BASELINE_0528).toMatch(/CREATE TRIGGER trg_pod_admin_one_owner/);
    const fresh = new PGlite();
    try {
      // A fresh pod: no `system_slug` column yet.
      await fresh.exec(`
        CREATE TABLE workspaces (id uuid PRIMARY KEY, name text);
        CREATE TABLE workspace_members (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          workspace_id uuid REFERENCES workspaces(id),
          user_id text NOT NULL,
          role text NOT NULL
        );
        INSERT INTO workspaces (id, name) VALUES ('${POD_ADMIN}', 'Pod admin');
      `);
      await fresh.exec(BASELINE_0528);
      await member(fresh, POD_ADMIN, "a", "owner");
      await member(fresh, POD_ADMIN, "b", "owner");
      // Then 0039 adds the column and marks the space: the guard holds.
      await fresh.exec(
        `ALTER TABLE workspaces ADD COLUMN system_slug text;
         UPDATE workspaces SET system_slug = 'pod-admin';
         DELETE FROM workspace_members WHERE user_id = 'b';`
      );
      await expect(member(fresh, POD_ADMIN, "c", "owner")).rejects.toThrow(
        /exactly one owner/
      );
    } finally {
      await fresh.close();
    }
  });
});
