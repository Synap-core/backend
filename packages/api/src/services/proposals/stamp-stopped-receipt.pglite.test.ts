/**
 * `stampStoppedReceipt` on a real Postgres (PGlite): the statement itself. It
 * writes the receipt into an undecided row beside what the row already holds,
 * and never touches a row a concurrent approval has already approved.
 *
 * Seam: the real materializer over a door that refuses the second record, then
 * the real writer. The table is derived from the schema (`pglite-ddl.ts`).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { pgliteSchemaDdl } from "../../__tests__/pglite-ddl.js";
import { materializeCompositeGraph } from "../../utils/materialize-composite.js";
import { stampStoppedReceipt } from "./stamp-materialized.js";

const OPERATIONS = [
  { op: "create_entity", ref: "a", profileSlug: "note", title: "First" },
  { op: "create_entity", ref: "b", profileSlug: "note", title: "Broken" },
] as unknown as CompositeProposalOperation[];

let client: PGlite;

beforeAll(async () => {
  client = new PGlite();
  await client.exec(pgliteSchemaDdl([schema.proposals]));
}, 60_000);

async function stampOn(
  status: string,
  data: Record<string, unknown> | null,
  /** The record the attempt loaded, before the row became what it is now. */
  older: unknown = data?.materialized
) {
  const id = randomUUID();
  await client.query(
    `insert into proposals (id, status, target_type, target_id, proposal_type, data)
     values ($1, $2, 'entity', 't', 'edit', ('{"actsWithAccountOf":null}'::jsonb || $3::jsonb))`,
    [id, status, JSON.stringify(data ?? {})]
  );
  const err = await materializeCompositeGraph(
    OPERATIONS,
    {
      create: async (input: { title?: string }) => {
        if (input.title === "Broken") throw new Error("refused");
        return { status: "created", id: "ent-1" };
      },
    } as never,
    {} as never
  ).then(
    () => null,
    (e: unknown) => e
  );
  await stampStoppedReceipt({
    proposalId: id,
    err,
    older,
    database: drizzle(client, { schema }) as never,
  });
  const { rows } = await client.query<{ data: Record<string, any> }>(
    `select data from proposals where id = $1`,
    [id]
  );
  return rows[0]!.data;
}

describe("stampStoppedReceipt", () => {
  it("adds the receipt to an undecided row, and keeps the rest of its data", async () => {
    const data = await stampOn("pending", {
      summary: "Import",
      materialized: { entityIds: ["earlier"] },
    });
    expect(data.summary).toBe("Import");
    expect(data.materialized.entityIds).toEqual(["earlier"]);
    expect(
      data.materialized.receipt.map((e: { key: string; state: string }) => [
        e.key,
        e.state,
      ])
    ).toEqual([
      ["a", "landed"],
      ["b", "not_run"],
    ]);
    expect((await stampOn("pending", null)).materialized.receipt).toHaveLength(
      2
    );
  });

  it("writes nothing on a row another attempt approved", async () => {
    const approved = {
      materialized: {
        receipt: [
          { key: "a", opIndex: 0, op: "create_entity", state: "landed" },
          { key: "b", opIndex: 1, op: "create_entity", state: "landed" },
          // On no plan of the stopped attempt: its receipt could never hold it,
          // so any write to this row loses it.
          {
            key: "approved-only",
            opIndex: 9,
            op: "create_entity",
            state: "landed",
          },
        ],
      },
    };
    // The losing attempt loaded the row while it was pending, with no record
    // (`null`): its own receipt says "b" did not run. Loading the approved
    // record instead must not matter either.
    for (const older of [null, approved.materialized]) {
      expect(await stampOn("approved", approved, older)).toEqual(approved);
    }
  });
});
