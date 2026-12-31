/**
 * Migration 0605 on a REAL pod's database (DATABASE_URL): one made by the
 * migrations a pod has run, with its constraints, triggers and the `events`
 * hypertable, and with whatever rows it holds. The same cases as the PGlite test
 * (`conversation-files-0605.ts`), in ONE transaction that is rolled
 * back: the database is left as it was. PRACTICE POD ONLY: the migration runs over
 * every row there and holds its locks until the rollback. For a real pod there is
 * the dry run (`scripts/0605-dry-run.sql`).
 *
 * Probed once at load, as advisory-lock.live.test.ts does: no database is
 * reported SKIPPED, never PASSED.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "../client-pg.js";
import {
  filesNow,
  homeOf,
  LEAVING,
  putBack,
  seedConversationFiles,
  toldTo,
  type Query,
} from "./conversation-files-0605.js";

const M0605 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../migrations/0605_conversation_files_leave_the_space.sql"
  ),
  "utf8"
);

async function probe(): Promise<boolean> {
  if (!process.env.DATABASE_URL) return false;
  try {
    await sql`SELECT 1 FROM _migrations LIMIT 1`;
    return true;
  } catch {
    return false;
  }
}
const onAPod = await probe();

describe("0605 on a pod: live gate", () => {
  it("probed the database", () => {
    expect(typeof onAPod).toBe("boolean");
  });
});

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe.skipIf(!onAPod)("0605 on a pod (live, rolled back)", () => {
  it("does on a pod's own tables what it does on bare ones", async () => {
    const UNDO = new Error("rolled back on purpose");
    await sql
      .begin(async (tx) => {
        const q: Query = async (text, params) =>
          (await tx.unsafe(text, params as never)) as unknown as Array<
            Record<string, unknown>
          >;
        const seeded = await seedConversationFiles(q);
        await tx.unsafe(M0605);
        const once = await filesNow(q, seeded);
        expect(once.now).toEqual(once.expected);
        const back = await putBack(q, seeded);
        await tx.unsafe(M0605);
        expect(await homeOf(q, back)).toBe(seeded.space);
        const told = await toldTo(q, seeded.owner);
        expect(told.map((n) => String(n.body).split(" ")[0])).toEqual([
          String(LEAVING),
        ]);
        throw UNDO;
      })
      .catch((err: unknown) => {
        if (err !== UNDO) throw err;
      });
  });
});
