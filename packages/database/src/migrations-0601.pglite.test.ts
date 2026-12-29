/**
 * REAL-POSTGRES (PGlite) test for migration 0601: an old message waiting to go
 * out names its person, whether they or their agent filed it; one whose filer
 * stands for no person goes to the pod's owner, so none is left that nobody
 * reads; one that names a person, or is no message, is left as it is.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import * as schema from "./schema/index.js";
import { pgliteSchemaDdl } from "../../api/src/__tests__/pglite-ddl.js";

const M0601 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../migrations/0601_waiting_messages_name_their_person.sql"
  ),
  "utf8"
);

// [case, target, created_by, agent, subject before, subject after]
const CASES: Array<
  [string, string, string, string | null, string | null, string | null]
> = [
  ["filed by the person", "messaging", "ana", null, null, "ana"],
  ["filed as their agent", "messaging", "bot", "bot", null, "ana"],
  [
    "filed by one gone, through an agent",
    "messaging",
    "gone",
    "bot",
    null,
    "ana",
  ],
  ["of nobody known", "messaging", "gone", null, null, "own"],
  [
    "through an agent nobody owns",
    "messaging",
    "orphan",
    "orphan",
    null,
    "own",
  ],
  ["that names somebody", "messaging", "bot", "bot", "ben", "ben"],
  ["an ordinary request", "entity", "ana", null, null, null],
];

describe("0601: a waiting message names its person", () => {
  it("writes the person where there is none, twice without harm", async () => {
    const pg = new PGlite();
    await pg.exec(
      pgliteSchemaDdl([schema.proposals, schema.users, schema.podMembers])
    );
    await pg.exec(
      `INSERT INTO users (id, email, user_type, created_by_user_id) VALUES
         ('ana', 'ana@x', 'human', NULL), ('ben', 'ben@x', 'human', NULL), ('bot', 'bot@x', 'agent', 'ana'),
         ('own', 'own@x', 'human', NULL), ('orphan', 'orphan@x', 'agent', NULL)`
    );
    await pg.exec(
      `INSERT INTO pod_members (user_id, pod_role) VALUES ('own', 'owner')`
    );
    const ids = new Map<string, (typeof CASES)[number]>();
    for (const c of CASES) {
      const id = randomUUID();
      ids.set(id, c);
      await pg.query(
        `INSERT INTO proposals (id, target_type, target_id, created_by, agent_user_id, subject_user_id) VALUES ($1, $2, 't', $3, $4, $5)`,
        [id, c[1], c[2], c[3], c[4]]
      );
    }
    await pg.exec(M0601);
    await pg.exec(M0601);
    for (const [id, c] of ids) {
      const { rows } = await pg.query(
        `SELECT subject_user_id AS s FROM proposals WHERE id = $1`,
        [id]
      );
      expect(rows, c[0]).toEqual([{ s: c[5] }]);
    }
  });

  it("leaves no waiting message that nobody reads", async () => {
    const pg = new PGlite();
    await pg.exec(
      pgliteSchemaDdl([schema.proposals, schema.users, schema.podMembers])
    );
    await pg.exec(
      `INSERT INTO users (id, email, user_type, created_by_user_id) VALUES
         ('own', 'own@x', 'human', NULL), ('orphan', 'orphan@x', 'agent', NULL)`
    );
    await pg.exec(
      `INSERT INTO pod_members (user_id, pod_role) VALUES ('own', 'owner')`
    );
    for (const [by, agent] of [
      ["gone", null],
      ["orphan", "orphan"],
      ["own", null],
    ] as const)
      await pg.query(
        `INSERT INTO proposals (id, target_type, target_id, created_by, agent_user_id) VALUES ($1, 'messaging', 't', $2, $3)`,
        [randomUUID(), by, agent]
      );
    await pg.exec(M0601);
    const { rows } = await pg.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM proposals WHERE target_type = 'messaging' AND subject_user_id IS NULL`
    );
    expect(rows).toEqual([{ n: 0 }]);
  });
});
