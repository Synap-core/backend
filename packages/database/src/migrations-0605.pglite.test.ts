/**
 * REAL-POSTGRES (PGlite) test for migration 0605: the stored files of a
 * conversation with somebody outside lose the space they were saved for (the
 * file, its document, its events), and one somebody placed keeps it. The cases
 * are `__tests__/conversation-files-0605.ts`. Also: what a file lost is written on
 * it, a second run changes nothing, one put back stays, its owner is told once,
 * and the dry run counts what the migration then does.
 *
 * Cannot see: a compressed `events` chunk, or the constraints a pod's own
 * migrations made (`__tests__/migration-0605.live.test.ts`).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import * as schema from "./schema/index.js";
import { pgliteSchemaDdl } from "../../api/src/__tests__/pglite-ddl.js";
import {
  filesNow,
  homeOf,
  LEAVING,
  putBack,
  seedConversationFiles,
  toldTo,
  type Query,
} from "./__tests__/conversation-files-0605.js";

const read = (path: string) =>
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), path), "utf8");
const M0605 = read("../migrations/0605_conversation_files_leave_the_space.sql");
const DRY_RUN = read("../scripts/0605-dry-run.sql");

const selection = (sql: string) =>
  /-- <files of private conversations>\n([\s\S]+?)-- <\/files of private conversations>/.exec(
    sql
  )![1];

describe("0605: a conversation's files leave the space", () => {
  it("the dry run asks for the files the migration changes, word for word", () => {
    expect(selection(DRY_RUN)).toBe(selection(M0605));
  });

  it("takes the space off those only, writes it down, and can be undone", async () => {
    const pg = new PGlite();
    await pg.exec(
      pgliteSchemaDdl([
        schema.users,
        schema.podMembers,
        schema.workspaces,
        schema.entities,
        schema.documents,
        schema.channels,
        schema.messages,
        schema.channelContextItems,
        schema.notifications,
        schema.events,
      ])
    );
    const q: Query = async (sql, params) =>
      (await pg.query<Record<string, unknown>>(sql, params)).rows;
    const seeded = await seedConversationFiles(q);
    const dryRun = async () =>
      (await q(DRY_RUN))
        .filter((r) => ["1-total", "5-events"].includes(r.section as string))
        .map((r) => Number(r.n));

    expect(await dryRun()).toEqual([LEAVING, LEAVING]);
    await pg.exec(M0605);
    const once = await filesNow(q, seeded);
    expect(once.now).toEqual(once.expected);
    expect(await dryRun()).toEqual([0, 0]);

    const back = await putBack(q, seeded);
    await pg.exec(M0605);
    expect(await homeOf(q, back)).toBe(seeded.space);

    const told = await toldTo(q, seeded.owner);
    expect(told).toHaveLength(1);
    expect(told[0]!.body).toMatch(
      new RegExp(
        `^${LEAVING} files .*no longer show them to anybody.*Nothing was deleted.*put them back`
      )
    );
  });

  it("files an agent saved tell the person it works for, never the agent", async () => {
    const pg = new PGlite();
    await pg.exec(
      pgliteSchemaDdl([
        schema.users,
        schema.podMembers,
        schema.workspaces,
        schema.entities,
        schema.documents,
        schema.channels,
        schema.messages,
        schema.channelContextItems,
        schema.notifications,
        schema.events,
      ])
    );
    const q: Query = async (sql, params) =>
      (await pg.query<Record<string, unknown>>(sql, params)).rows;
    const seeded = await seedConversationFiles(q);
    const agent = "agent-of-the-owner";
    await q(
      `INSERT INTO users (id, email, name, user_type, created_by_user_id) VALUES ($1, $2, 'Bot', 'agent', $3)`,
      [agent, `${agent}@x.test`, seeded.owner]
    );
    await q(`UPDATE entities SET user_id = $1 WHERE user_id = $2`, [
      agent,
      seeded.owner,
    ]);
    await pg.exec(M0605);
    expect(await toldTo(q, agent)).toEqual([]);
    const told = await toldTo(q, seeded.owner);
    expect(told).toHaveLength(1);
    expect(told[0]!.body).toMatch(new RegExp(`^${LEAVING} files `));
  });
});
