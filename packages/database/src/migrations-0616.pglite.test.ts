/**
 * REAL-POSTGRES (PGlite) test for migration 0616, the real file: the owner the
 * live Pod Admin space names, with no seat there, keeps a live membership row,
 * and holds access by it. Nobody else's row moves, no other column does, and it
 * says how many it changed.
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

const M0616 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../migrations/0616_pod_owner_row_live.sql"
  ),
  "utf8"
);

const POD_ADMIN = "00000000-0000-0000-0000-0000000000aa";
const STUDIO = "00000000-0000-0000-0000-0000000000bb";

let pg: PGlite;

/** Run the migration as the runner does; how many rows it says it changed. */
async function run(): Promise<number> {
  const said: string[] = [];
  await pg.exec(`BEGIN; ${M0616} COMMIT;`, {
    onNotice: (n) => said.push(String(n.message)),
  });
  expect(said).toHaveLength(1);
  return Number(/^0616: (\d+) /.exec(said[0]!)![1]);
}
const rows = async () =>
  (
    await pg.query<{ user_id: string; pod_role: string; live: boolean }>(
      `SELECT user_id, pod_role, removed_at IS NULL AS live
         FROM pod_members ORDER BY user_id`
    )
  ).rows.map((r) => `${r.user_id} ${r.pod_role}${r.live ? " live" : ""}`);
const holds = async (id: string) =>
  hasActivePodAccess(
    await readPodUserAccess(id, drizzle(pg, { schema }) as never)
  );

/** The pod's owner is only named; every row is stamped. Then `also`. */
const pod = (also = "") =>
  pg.exec(`
    DELETE FROM pod_members; DELETE FROM workspace_members;
    DELETE FROM events; DELETE FROM workspaces; DELETE FROM users;
    INSERT INTO users (id, email, user_type) VALUES
      ('owner', 'o@x', 'human'), ('studio', 's@x', 'human'),
      ('other', 'p@x', 'human'), ('bot', 'b@x', 'agent');
    INSERT INTO workspaces (id, name, system_slug, owner_id) VALUES
      ('${POD_ADMIN}', 'Pod Admin', 'pod-admin', 'owner'),
      ('${STUDIO}', 'Studio', NULL, 'studio');
    INSERT INTO pod_members (user_id, pod_role, removed_at) VALUES
      ('owner', 'owner', now()), ('studio', 'member', now()),
      ('other', 'member', now());
    ${also}
  `);
const seat = (who: string, role: string) =>
  `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${POD_ADMIN}', '${who}', '${role}');`;
const STAMPED = ["other member", "owner owner", "studio member"];
const CLEARED = ["other member", "owner owner live", "studio member"];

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

describe("0616: the pod's owner keeps their membership row", () => {
  it("is live again, and lets them in; the owner an ordinary space names is left alone", async () => {
    await pod();
    expect(await holds("owner")).toBe(false);
    expect(await run()).toBe(1);
    expect(await rows()).toEqual(CLEARED);
    expect(await holds("owner")).toBe(true);
    expect(await holds("studio")).toBe(false);
  });

  it("run twice: the same result", async () => {
    await pod();
    await run();
    expect(await run()).toBe(0);
    expect(await rows()).toEqual(CLEARED);
  });

  it("an agent seated as owner there does not end the name", async () => {
    await pod(seat("bot", "owner"));
    expect(await run()).toBe(1);
  });

  it.each([
    [
      "they were removed from the pod",
      `INSERT INTO events (id, subject_type, subject_id, type, "timestamp", user_id, data)
         VALUES (gen_random_uuid(), 'workspaceMember', 'owner', 'workspaceMember.removeFromPod.completed', now(), 'other', '{}');`,
    ],
    ["another person is seated as owner there", seat("other", "owner")],
    ["they hold a seat there", seat("owner", "viewer")],
    [
      "the space that names them is archived",
      `UPDATE workspaces SET archived_at = now() WHERE id = '${POD_ADMIN}';`,
    ],
    [
      "it names an agent",
      `UPDATE users SET user_type = 'agent' WHERE id = 'owner';`,
    ],
  ])("changes nothing when %s", async (_why, state) => {
    await pod(state);
    expect(await run()).toBe(0);
    expect(await rows()).toEqual(STAMPED);
  });
});
