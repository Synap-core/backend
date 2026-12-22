/**
 * REAL-POSTGRES (PGlite) test for migration 0560 — the pod role's record,
 * `pod_members`, healed from the `pod-admin` space (R3 W1):
 *   - a space owner with no row gets a live `owner` row (the drift every pod
 *     born after 0205 carries: `seedAdminUser` never wrote it);
 *   - a space admin's `member` row, and a removed one, become live `admin`;
 *   - a `pod_members` owner the space does not confirm is left as it is;
 *   - a `pod_members` admin the space does not list becomes `member`;
 *   - an archived pod-admin space grants nothing;
 *   - a pod with no pod-admin space changes nothing;
 *   - the migration runs twice.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0560 = readFileSync(
  resolve(HERE, "../migrations/0560_pod_members_role_heal.sql"),
  "utf8"
);

const POD_ADMIN = "00000000-0000-0000-0000-0000000000aa";
const OLD_ADMIN_SPACE = "00000000-0000-0000-0000-0000000000ab";
const STUDIO = "00000000-0000-0000-0000-0000000000bb";

const TABLES = `
  CREATE TABLE workspaces (
    id uuid PRIMARY KEY, name text, system_slug text,
    archived_at timestamptz
  );
  CREATE TABLE workspace_members (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id text NOT NULL,
    role text NOT NULL
  );
  CREATE TABLE pod_members (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    pod_role text NOT NULL,
    invited_by text,
    created_at timestamptz NOT NULL DEFAULT now(),
    removed_at timestamptz
  );
  CREATE UNIQUE INDEX pod_members_user_unique ON pod_members (user_id);
`;

const rows = async (pg: PGlite) =>
  (
    await pg.query<{ user_id: string; pod_role: string; live: boolean }>(
      `SELECT user_id, pod_role, removed_at IS NULL AS live
         FROM pod_members ORDER BY user_id`
    )
  ).rows;

describe("0560 — pod_members healed from the pod-admin space", () => {
  let pg: PGlite;
  let notices: string[];

  beforeAll(async () => {
    notices = [];
    pg = new PGlite();
    await pg.exec(TABLES);
    await pg.exec(`
      INSERT INTO workspaces (id, name, system_slug, archived_at) VALUES
        ('${POD_ADMIN}', 'Pod Admin', 'pod-admin', NULL),
        ('${OLD_ADMIN_SPACE}', 'Pod Admin (old)', 'pod-admin', now()),
        ('${STUDIO}', 'Studio', NULL, NULL);
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        ('${POD_ADMIN}', 'owner', 'owner'),
        ('${POD_ADMIN}', 'admin-member', 'admin'),
        ('${POD_ADMIN}', 'admin-removed', 'admin'),
        ('${POD_ADMIN}', 'admin-norow', 'admin'),
        ('${POD_ADMIN}', 'claimed-owner', 'admin'),
        ('${POD_ADMIN}', 'viewer', 'viewer'),
        ('${OLD_ADMIN_SPACE}', 'archived-admin', 'admin'),
        ('${STUDIO}', 'studio-owner', 'owner');
    `);
    await pg.exec(`
      INSERT INTO pod_members (user_id, pod_role) VALUES
        ('admin-member', 'member'),
        ('claimed-owner', 'owner'),
        ('stale-admin', 'admin'),
        ('studio-owner', 'member'),
        ('viewer', 'member');
      INSERT INTO pod_members (user_id, pod_role, removed_at) VALUES
        ('admin-removed', 'member', now());
    `);
    // RAISE NOTICE lines: the drift the migration reports.
    await pg.exec(M0560, {
      onNotice: (n) => notices.push(String(n.message)),
    });
    // Runs twice.
    await pg.exec(M0560);
  }, 60_000);
  afterAll(async () => {
    await pg.close();
  });

  it("derives every role from the live space, never over an unconfirmed owner", async () => {
    expect(await rows(pg)).toEqual([
      { user_id: "admin-member", pod_role: "admin", live: true },
      { user_id: "admin-norow", pod_role: "admin", live: true },
      { user_id: "admin-removed", pod_role: "admin", live: true },
      // The space says admin: left owner, and reported.
      { user_id: "claimed-owner", pod_role: "owner", live: true },
      { user_id: "owner", pod_role: "owner", live: true },
      // Admin on the record only: member.
      { user_id: "stale-admin", pod_role: "member", live: true },
      { user_id: "studio-owner", pod_role: "member", live: true },
      { user_id: "viewer", pod_role: "member", live: true },
    ]);
  });

  it("an archived pod-admin space grants nothing", async () => {
    expect((await rows(pg)).map((r) => r.user_id)).not.toContain(
      "archived-admin"
    );
  });

  it("reports the drift it does not fix, and what it demoted", async () => {
    expect(notices.join("\n")).toMatch(
      /pod_members says owner for claimed-owner, the pod-admin space says admin/
    );
    expect(notices.join("\n")).toMatch(
      /stale-admin was admin on pod_members only/
    );
  });

  it("a pod with no pod-admin space changes nothing", async () => {
    const fresh = new PGlite();
    try {
      await fresh.exec(TABLES);
      await fresh.exec(
        `INSERT INTO pod_members (user_id, pod_role) VALUES ('m', 'member');`
      );
      await fresh.exec(M0560);
      expect(await rows(fresh)).toEqual([
        { user_id: "m", pod_role: "member", live: true },
      ]);
    } finally {
      await fresh.close();
    }
  });
});
