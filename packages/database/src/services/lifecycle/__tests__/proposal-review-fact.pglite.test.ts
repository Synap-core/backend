/**
 * A proposal's REVIEW owes its fact in the move's own statement (durable
 * events W-d, E-β2): `transitionProposal` into `approved` / `rejected`
 * writes one `event_outbox` row of `proposal.approved.completed` /
 * `proposal.rejected.completed` beside the move and its transition, on a
 * real Postgres (PGlite). Before, `emitProposalReviewed` emitted it after
 * the commit, fire-and-forget, and a crash or a queue outage lost it.
 *
 *  - an approval / a rejection of a proposal in a space owes ONE fact, in
 *    the shape its delivery fans out (`delivery: "full"`);
 *  - a self-move, any other move, a pod-wide proposal, or a workspace id
 *    that is not a uuid owes none (and the move itself still happens);
 *  - inside a caller's transaction, a rollback takes the move AND the fact.
 *
 * Negative control: drop the review CTE from `transitionProposal` and the
 * "owes ONE" cases go red; owe it on another connection and the rollback
 * case goes red.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { PgTable } from "drizzle-orm/pg-core";
import { eq } from "drizzle-orm";
import * as schema from "../../../schema/index.js";
import { ddlFor } from "./lifecycle-pglite.js";
import {
  PROPOSAL_REVIEW_FACT_ACTIONS,
  proposalReviewFactType,
  transitionProposal,
} from "../../../utils/proposal-transition.js";

let pg: PGlite;
let db: any;
const OWNER = "u-owner";
const REVIEWER = "u-reviewer";
const WORKSPACE = randomUUID();
const SESSION = randomUUID();

beforeAll(async () => {
  pg = new PGlite();
  for (const t of [
    schema.proposals,
    schema.lifecycleTransitionOutbox,
    schema.eventOutbox,
  ]) {
    await pg.exec(ddlFor(t as unknown as PgTable));
  }
  db = drizzle(pg, { schema });
}, 120_000);
afterAll(async () => pg?.close());

async function proposal(
  status: string,
  workspaceId: string | null = WORKSPACE
): Promise<string> {
  const r = await pg.query<{ id: string }>(
    `INSERT INTO proposals (target_type, target_id, proposal_type, data, status, workspace_id, proposed_by_user_id, session_id)
     VALUES ('entity', $1, 'update', '{}'::jsonb, $2, $3, $4, $5::uuid) RETURNING id`,
    [randomUUID(), status, workspaceId, OWNER, SESSION]
  );
  return r.rows[0]!.id;
}

interface OwedRow {
  id: string;
  type: string;
  subject_key: string;
  payload: Record<string, unknown>;
  user_id: string;
  workspace_id: string | null;
}

const owedFacts = async (id: string) =>
  (
    await pg.query<OwedRow>(
      `SELECT id, type, subject_key, payload, user_id, workspace_id
         FROM event_outbox WHERE subject_key = $1`,
      [`proposal:${id}`]
    )
  ).rows;

const statusOf = async (id: string) =>
  (
    await pg.query<{ status: string }>(
      `SELECT status FROM proposals WHERE id = $1`,
      [id]
    )
  ).rows[0]?.status;

describe("a proposal's review owes its fact in the move's statement", () => {
  it.each(["approved", "rejected"] as const)(
    "%s: ONE owed fact, the reviewer's, in the shape its delivery fans out",
    async (to) => {
      const id = await proposal("pending");
      const rows = await transitionProposal(db, {
        to,
        set: { reviewedBy: REVIEWER },
        where: eq(schema.proposals.id, id),
      }).returning({ status: schema.proposals.status });
      expect(rows).toEqual([{ status: to }]);
      const owed = await owedFacts(id);
      expect(owed).toHaveLength(1);
      expect(owed[0]).toMatchObject({
        type: `proposal.${to}.completed`,
        subject_key: `proposal:${id}`,
        user_id: REVIEWER,
        workspace_id: WORKSPACE,
        payload: {
          subjectType: "proposal",
          subjectId: id,
          action: to,
          data: { proposalStatus: to },
          sessionId: SESSION,
          delivery: "full",
        },
      });
    }
  );

  it("the moves that owe a review fact are exactly approved and rejected", () => {
    expect(PROPOSAL_REVIEW_FACT_ACTIONS).toEqual({
      approved: "approved",
      rejected: "rejected",
    });
    expect(proposalReviewFactType("approved")).toBe(
      "proposal.approved.completed"
    );
  });

  it("a failed approval retried and approved owes the approval once", async () => {
    const id = await proposal("approval_failed");
    await transitionProposal(db, {
      to: "approved",
      set: { reviewedBy: REVIEWER },
      where: eq(schema.proposals.id, id),
    });
    expect((await owedFacts(id)).map((r) => r.type)).toEqual([
      "proposal.approved.completed",
    ]);
  });

  it("a self-move (a second reject) owes no second fact", async () => {
    const id = await proposal("rejected");
    await transitionProposal(db, {
      to: "rejected",
      set: { reviewedBy: REVIEWER },
      where: eq(schema.proposals.id, id),
    });
    expect(await owedFacts(id)).toEqual([]);
  });

  it.each(["expired", "withdrawn", "approval_failed"] as const)(
    "%s is no review: no review fact",
    async (to) => {
      const id = await proposal("pending");
      await transitionProposal(db, {
        to,
        where: eq(schema.proposals.id, id),
      });
      expect(await statusOf(id)).toBe(to);
      expect(await owedFacts(id)).toEqual([]);
    }
  );

  it("a pod-wide proposal owes none (the emit never fired for one), and still moves", async () => {
    const id = await proposal("pending", null);
    await transitionProposal(db, {
      to: "approved",
      set: { reviewedBy: REVIEWER },
      where: eq(schema.proposals.id, id),
    });
    expect(await statusOf(id)).toBe("approved");
    expect(await owedFacts(id)).toEqual([]);
  });

  it("a workspace id that is not a uuid owes none and never breaks the move", async () => {
    const id = await proposal("pending", "not-a-uuid");
    await transitionProposal(db, {
      to: "rejected",
      set: { reviewedBy: REVIEWER },
      where: eq(schema.proposals.id, id),
    });
    expect(await statusOf(id)).toBe("rejected");
    expect(await owedFacts(id)).toEqual([]);
  });

  it("inside a caller's transaction, the rollback takes the move AND the fact", async () => {
    const id = await proposal("pending");
    await expect(
      db.transaction(async (tx: any) => {
        await transitionProposal(tx, {
          to: "approved",
          set: { reviewedBy: REVIEWER },
          where: eq(schema.proposals.id, id),
        });
        throw new Error("rolled back");
      })
    ).rejects.toThrow("rolled back");
    expect(await statusOf(id)).toBe("pending");
    expect(await owedFacts(id)).toEqual([]);
  });
});
