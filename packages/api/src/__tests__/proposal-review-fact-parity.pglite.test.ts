/**
 * PARITY: the review fact `transitionProposal` owes in its move's statement
 * (a hand-built `event_outbox` row in a CTE, `@synap/database`) is the row
 * `oweEvent` (`@synap/events`) writes for the same fact. The CTE cannot call
 * `oweEvents` (it runs inside the move's one SQL statement, and the database
 * package does not import the events one), so it restates its shape; this
 * suite fails the moment the two drift:
 *
 *   - the same columns set, to the same values (type, subject key, user,
 *     workspace, cause, dedupe key, delivery bookkeeping);
 *   - the same payload, key for key;
 *   - the type passes `oweEvent`'s own refusals (catalogued, its delivery
 *     mode `full` matching the catalog): `oweEvent` owes it here, so a type or
 *     delivery the door would refuse goes red.
 *
 * Real `event_outbox` (migration 0502) on PGlite; both rows are owed by the
 * real code, the review's by `transitionProposal`, the other by `oweEvent`.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import * as schema from "@synap/database/schema";
import { transitionProposal } from "@synap/database";
import { oweEvent } from "@synap/events";
import { pgliteSchemaDdl } from "./pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const OWNER = "u-owner";
const REVIEWER = "u-reviewer";
const WORKSPACE = randomUUID();
const SESSION = randomUUID();

let pg: PGlite;
let db: any;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(
    pgliteSchemaDdl([schema.proposals, schema.lifecycleTransitionOutbox])
  );
  // The real outbox: its defaults and bookkeeping columns, as a pod has them.
  await pg.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await pg.exec(M0502);
  db = drizzle(pg, { schema });
}, 120_000);
afterAll(async () => pg?.close());

interface OutboxRow {
  id: string;
  seq: number;
  type: string;
  subject_key: string;
  payload: Record<string, unknown>;
  user_id: string;
  workspace_id: string | null;
  cause: unknown;
  dedupe_key: string | null;
  event_id: string | null;
  delivered: string[];
  attempts: number;
  last_error: string | null;
  claimed_until: string | null;
  emitted_at: string | null;
  parked_at: string | null;
  created_at: string;
}

const rowsOf = async (subjectKey: string) =>
  (
    await pg.query<OutboxRow>(
      `SELECT * FROM event_outbox WHERE subject_key = $1 ORDER BY seq`,
      [subjectKey]
    )
  ).rows;

/** A row with what differs between any two owes (its id, order and time) left out. */
const comparable = ({
  id: _id,
  seq: _seq,
  created_at: _at,
  ...rest
}: OutboxRow) => rest;

describe("the review fact's row is the row oweEvent writes for it", () => {
  it.each(["approved", "rejected"] as const)(
    "%s: same columns, same payload, a type oweEvent owes",
    async (to) => {
      const r = await pg.query<{ id: string }>(
        `INSERT INTO proposals (target_type, target_id, proposal_type, data, status, workspace_id, proposed_by_user_id, session_id)
         VALUES ('entity', $1, 'update', '{}'::jsonb, 'pending', $2, $3, $4::uuid) RETURNING id`,
        [randomUUID(), WORKSPACE, OWNER, SESSION]
      );
      const id = r.rows[0]!.id;

      await transitionProposal(db, {
        to,
        set: { reviewedBy: REVIEWER },
        where: eq(schema.proposals.id, id),
      });
      const [review] = await rowsOf(`proposal:${id}`);
      expect(review, "the move owed no review fact").toBeDefined();

      // The same fact through the owe door (its catalog and delivery
      // refusals run here: a refused type throws).
      await oweEvent(db, {
        subjectType: "proposal",
        action: to,
        subjectId: id,
        userId: REVIEWER,
        workspaceId: WORKSPACE,
        sessionId: SESSION,
        data: { proposalStatus: to },
        source: null,
        delivery: "full",
      });
      const rows = await rowsOf(`proposal:${id}`);
      expect(rows).toHaveLength(2);
      const owed = rows[1]!;

      expect(Object.keys(review!.payload).sort()).toEqual(
        Object.keys(owed.payload).sort()
      );
      expect(comparable(review!)).toEqual(comparable(owed));
    }
  );
});
