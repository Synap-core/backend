/**
 * REAL-POSTGRES (PGlite) test for migration 0616, on the state 0205 then 0357
 * leave: the owner the Pod Admin space only names holds a stamped row. It is
 * live again, and they are in; nobody else's row moves.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "./schema/index.js";
import { pgliteSchemaDdl } from "../../api/src/__tests__/pglite-ddl.js";
import {
  hasActivePodAccess,
  readPodUserAccess,
} from "./services/pod-user-access.js";

const sqlOf = (file: string) =>
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "../migrations", file),
    "utf8"
  );
const M0616 = sqlOf("0616_pod_owner_row_live.sql");

const POD_ADMIN = "00000000-0000-0000-0000-0000000000aa";
const STUDIO = "00000000-0000-0000-0000-0000000000bb";

let pg: PGlite;
const run = () => pg.exec(`BEGIN; ${M0616} COMMIT;`);
const live = async () =>
  (
    await pg.query<{ user_id: string }>(
      `SELECT user_id FROM pod_members WHERE removed_at IS NULL ORDER BY user_id`
    )
  ).rows.map((r) => r.user_id);
const holds = async (id: string) =>
  hasActivePodAccess(
    await readPodUserAccess(id, drizzle(pg, { schema }) as never)
  );
/** As 0205 and 0357 left it: nobody below holds a seat, so all are stamped. */
const reset = (also = "") =>
  pg.exec(`
    DELETE FROM pod_members; DELETE FROM workspace_members;
    DELETE FROM events; DELETE FROM workspaces; DELETE FROM users;
    INSERT INTO users (id, email, user_type) VALUES
      ('owner', 'o@x', 'human'), ('studio', 's@x', 'human'), ('other', 'p@x', 'human');
    INSERT INTO workspaces (id, name, system_slug, owner_id) VALUES
      ('${POD_ADMIN}', 'Pod Admin', 'pod-admin', 'owner'),
      ('${STUDIO}', 'Studio', NULL, 'studio');
    INSERT INTO pod_members (user_id, pod_role, removed_at) VALUES
      ('owner', 'owner', now()), ('studio', 'member', now()), ('other', 'member', now());
    ${also}
  `);

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(
    pgliteSchemaDdl([
      schema.workspaces,
      schema.workspaceMembers,
      schema.projects,
      schema.projectMembers,
      schema.podMembers,
      schema.users,
      schema.events,
    ])
  );
}, 120_000);
afterAll(async () => pg?.close());

describe("0616: the pod's owner is a live member of it", () => {
  it("clears their stamp and nobody else's, twice without harm", async () => {
    await reset();
    expect(await holds("owner")).toBe(false);
    await run();
    await run();
    expect(await live()).toEqual(["owner"]);
    expect(await holds("owner")).toBe(true);
    expect(await holds("studio")).toBe(false);
    const role = await pg.query(
      `SELECT pod_role FROM pod_members WHERE user_id = 'owner'`
    );
    expect(role.rows).toEqual([{ pod_role: "owner" }]);
  });

  const removal = (data: string) =>
    `INSERT INTO events (id, subject_type, subject_id, type, "timestamp", user_id, data)
       VALUES (gen_random_uuid(), 'workspaceMember', 'owner', 'workspaceMember.removeFromPod.completed', now(), 'other', '${data}');`;

  it.each([
    ["were removed from the pod", removal(`{"errors":[]}`)],
    [
      "are no longer whom the name counts for",
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${POD_ADMIN}', 'other', 'owner');`,
    ],
    [
      "hold a seat somewhere",
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${STUDIO}', 'owner', 'viewer');`,
    ],
    [
      "are named by an archived Pod Admin space only",
      `UPDATE workspaces SET archived_at = now() WHERE id = '${POD_ADMIN}';`,
    ],
    [
      "are an agent",
      `UPDATE users SET user_type = 'agent' WHERE id = 'owner';`,
    ],
  ])("leaves the row when they %s", async (_why, state) => {
    await reset(state);
    await run();
    expect(await live()).toEqual([]);
  });

  it("a removal that left them a place is none", async () => {
    await reset(removal(`{"errors":[],"identity":"kept","identityKeptBy":[]}`));
    await run();
    expect(await live()).toEqual(["owner"]);
  });
});
