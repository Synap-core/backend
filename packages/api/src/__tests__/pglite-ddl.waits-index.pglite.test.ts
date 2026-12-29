/**
 * The PGlite fixture's `waits` carries the migration's one-waiting-row index
 * (finding 38fe083b): through the one write door, a second waiting Wait for
 * the same key is refused (`exists`, one row), as in production; an ended
 * Wait never blocks the next one. Driven through BOTH fixture entries, the
 * table list (`pgliteSchemaDdl`) and the add-on (`pgliteWaitsDdl`).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { createWait, fireWait, registerWaitFactDoor } from "@synap/database";
import { historyWaitFactDoor } from "@synap/database/testing/fact-doors";
import {
  pgliteSchemaDdl,
  pgliteWaitsDdl,
  waitsUniqueIndexDdl,
} from "./pglite-ddl.js";

// No @synap/events here, whose Wait door this package's writers need.
beforeAll(() => registerWaitFactDoor(historyWaitFactDoor));

async function store(ddl: string) {
  const client = new PGlite();
  await client.exec(ddl);
  const db = drizzle(client, { schema });
  const count = async (subjectId: string) =>
    (
      await client.query<{ n: number }>(
        `select count(*)::int as n from waits where subject_id = $1 and state = 'waiting'`,
        [subjectId]
      )
    ).rows[0]!.n;
  return { db, count };
}

const wait = (subjectId: string) => ({
  userId: "u1",
  subjectType: "focus_session" as const,
  subjectId,
  until: { moves: `focus_session:${randomUUID()}` },
  then: { kind: "notify" as const },
  origin: "test",
});

describe("the fixture's waits table refuses a second waiting Wait for one key", () => {
  it("names the migration's own index statement", () => {
    expect(waitsUniqueIndexDdl()).toMatch(
      /^CREATE UNIQUE INDEX IF NOT EXISTS "uq_waits_waiting"[\s\S]*WHERE "state" = 'waiting';$/
    );
  });

  for (const [entry, ddl] of [
    ["pgliteSchemaDdl", () => pgliteSchemaDdl([schema.waits, schema.events])],
    ["pgliteWaitsDdl", () => pgliteWaitsDdl()],
  ] as const) {
    it(`${entry}: the second create answers exists with the first's id; after it ends, a new one is made`, async () => {
      const { db, count } = await store(ddl());
      const subject = randomUUID();
      const input = wait(subject);
      const first = await createWait(db as never, input);
      expect(first.status).toBe("created");
      const second = await createWait(db as never, input);
      expect(second).toMatchObject({
        status: "exists",
        wait: {
          id: first.status === "created" ? first.wait.id : "",
        },
      });
      expect(await count(subject)).toBe(1);

      // An ended Wait never blocks the next one on the same key.
      await fireWait(db as never, {
        id: first.status === "created" ? first.wait.id : "",
      });
      expect((await createWait(db as never, input)).status).toBe("created");
      expect(await count(subject)).toBe(1);
    });
  }
});
