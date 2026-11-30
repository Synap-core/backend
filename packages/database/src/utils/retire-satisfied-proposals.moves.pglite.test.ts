/**
 * A status move, BY ANY ACTOR, expires the undecided AGENT transition
 * proposals it made stale (review backend F16; wave 73ecd5cb D1). Before this
 * rule only a person's move did: an automation that moved a finding to
 * `fixed` left an agent's pending "move it to fixed" pending, and the
 * person's approval later failed "Stale".
 *
 * Each row rules a wrong rule out:
 *  - a human-authored proposal, another facet's, one expecting the status
 *    just reached (still answerable), an already-decided one, another
 *    target's: all stay;
 *  - every actor class (person, agent, system: an automation's
 *    `lifecycle-move`, a hold resume, a reaction, a webhook) retires the same
 *    rows: the rule reads the move, never who made it;
 *  - a proposal a PERSON commented on or revised stays pending for them
 *    (Renovate's rule); one its own agent revised does not count as touched
 *    (the doors write `by` = the person, the agent as `actingAgentUserId`);
 *  - a LATE delivery of a move the thing has since left retires nothing (the
 *    rule acts on the status the thing holds now);
 *  - the proposal whose approval made the move is never expired by it;
 *  - it only RETIRES: a proposal into a human-only status that is still
 *    answerable is left pending and nothing is approved;
 *  - a failed approval of a now-stale move ends too (plan 8032a127 D2).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeLifecyclePglite } from "../services/lifecycle/__tests__/lifecycle-pglite.js";
import { retireProposalsSatisfiedBy } from "./retire-satisfied-proposals.js";

let h: Awaited<ReturnType<typeof makeLifecyclePglite>>;

let db: any;

beforeAll(async () => {
  h = await makeLifecyclePglite();
  db = h.db;
}, 120_000);
afterAll(async () => h?.pg.close());

let n = 0;
/** A fresh entity id per case, so cases never see each other's rows. */
const entity = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

async function proposal(
  target: string,
  opts: {
    agent?: string | null;
    facetId?: string | null;
    expectedFrom: string | null;
    to?: string;
    status?: string;
    comments?: unknown[];
    revisions?: unknown[];
  }
) {
  const [row] = (
    await h.pg.query<{ id: string }>(
      `INSERT INTO proposals (workspace_id, target_type, target_id, proposal_type, data, status, agent_user_id, created_by, comments, revision_history)
       VALUES ('w1', 'entity', $1, 'transition', $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        target,
        JSON.stringify({
          data: {
            entityId: target,
            facetId: opts.facetId ?? null,
            expectedFrom: opts.expectedFrom,
            to: opts.to ?? "won",
          },
        }),
        opts.status ?? "pending",
        opts.agent === undefined ? "agent-1" : opts.agent,
        "u1",
        JSON.stringify(opts.comments ?? []),
        JSON.stringify(opts.revisions ?? []),
      ]
    )
  ).rows;
  return row.id;
}
const rowOf = async (id: string) =>
  (
    await h.pg.query<{ status: string; data: Record<string, unknown> }>(
      `SELECT status, data FROM proposals WHERE id = $1`,
      [id]
    )
  ).rows[0];

/** The thing's status NOW (the column the move writes): its kind's, or a facet's. */
async function holdsStatus(
  entityId: string,
  status: string,
  facetId?: string | null
) {
  await h.pg.query(
    `INSERT INTO entities (id, user_id, type, status) VALUES ($1, 'u1', 'deal', $2)
     ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status`,
    [entityId, facetId ? null : status]
  );
  if (facetId)
    await h.pg.query(
      `INSERT INTO entity_facets (id, entity_id, profile_id, user_id, status)
       VALUES ($1, $2, '00000000-0000-4000-8000-0000000000aa', 'u1', $3)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status`,
      [facetId, entityId, status]
    );
}

/** A move that landed (the thing now holds `to`), then its delivery. */
const move = async (
  subjectId: string,
  to: string,
  extra: { facetId?: string | null; proposalId?: string | null } = {}
) => {
  await holdsStatus(subjectId, to, extra.facetId);
  return deliver(subjectId, to, extra);
};

/** The delivery alone: what the reactor hands the rule for a stored move. */
const deliver = (
  subjectId: string,
  to: string,
  extra: { facetId?: string | null; proposalId?: string | null } = {}
) =>
  retireProposalsSatisfiedBy(
    {
      kind: "status_move",
      transition: { subjectType: "entity", subjectId, to, ...extra },
    },
    db
  );

/** A revision as every revise door writes it: `by` is the HUMAN key owner. */
const revision = (actingAgentUserId?: string) => ({
  at: "2026-11-27T00:00:00Z",
  by: "u1",
  ...(actingAgentUserId ? { actingAgentUserId } : {}),
  before: {},
  patch: {},
});

describe("retireProposalsSatisfiedBy: status_move", () => {
  it("expires only this lifecycle's undecided agent proposals that expect another status", async () => {
    const E = entity();
    const stale = await proposal(E, { expectedFrom: "draft" });
    const human = await proposal(E, { agent: null, expectedFrom: "draft" });
    const facet = await proposal(E, {
      facetId: "00000000-0000-4000-8000-0000000000f1",
      expectedFrom: "draft",
    });
    const sameTo = await proposal(E, { expectedFrom: "negotiating" });
    const decided = await proposal(E, {
      expectedFrom: "draft",
      status: "rejected",
    });
    const other = await proposal(entity(), { expectedFrom: "draft" });

    const ids = await move(E, "negotiating");
    expect(ids).toEqual([stale]);
    const s = await rowOf(stale);
    expect(s.status).toBe("expired");
    expect(s.data).toMatchObject({ ended: { reason: "lifecycle_move" } });
    // The legacy end keys are no longer written: `data.ended` is the one stamp.
    for (const key of ["expiredBy", "supersededByTransitionId"])
      expect(s.data).not.toHaveProperty(key);
    for (const id of [human, facet, sameTo, other])
      expect((await rowOf(id)).status).toBe("pending");
    expect((await rowOf(decided)).status).toBe("rejected");
  });

  // The live case (27 Nov): an automation moved finding f40e7783 to `fixed`
  // while three agent proposals "fixing → fixed" waited. The rule never reads
  // who moved, so the transition carries no actor: every class is the same call
  // (the reactor's test proves each actor's move reaches it).
  it("an agent's, a system's or an automation's move retires them too (every actor)", async () => {
    const E = entity();
    const same = await proposal(E, { expectedFrom: "fixing", to: "fixed" });
    const earlier = await proposal(E, { expectedFrom: "open", to: "fixing" });
    const ids = await move(E, "fixed");
    expect(ids.sort()).toEqual([same, earlier].sort());
    for (const id of [same, earlier]) {
      const r = await rowOf(id);
      expect(r.status).toBe("expired");
      expect(r.data).toMatchObject({ ended: { reason: "lifecycle_move" } });
    }
  });

  it("a proposal with no from-status is stale once the thing has one (the replay compares null)", async () => {
    const E = entity();
    const none = await proposal(E, { expectedFrom: null });
    expect(await move(E, "won")).toEqual([none]);
    expect((await rowOf(none)).status).toBe("expired");
  });

  // The revise doors record `by` = the key OWNER (a person) for every
  // revision, and the agent beside it as `actingAgentUserId`
  // (`mergeProposalRevision`): only that field tells an agent's own revision
  // from a person's.
  it("leaves pending what a person commented on or revised; its own agent's revision does not count", async () => {
    const E = entity();
    const commented = await proposal(E, {
      expectedFrom: "draft",
      comments: [{ by: "u1", text: "wait for the release" }],
    });
    const revisedByPerson = await proposal(E, {
      expectedFrom: "draft",
      revisions: [revision()],
    });
    const revisedByAnotherAgent = await proposal(E, {
      expectedFrom: "draft",
      revisions: [revision("agent-2")],
    });
    const revisedByItsAgent = await proposal(E, {
      expectedFrom: "draft",
      revisions: [revision("agent-1")],
    });
    const revisedByItsAgentThenAPerson = await proposal(E, {
      expectedFrom: "draft",
      revisions: [revision("agent-1"), revision()],
    });
    const ids = await move(E, "won");
    expect(ids).toEqual([revisedByItsAgent]);
    for (const id of [
      commented,
      revisedByPerson,
      revisedByAnotherAgent,
      revisedByItsAgentThenAPerson,
    ])
      expect((await rowOf(id)).status).toBe("pending");
  });

  // A late delivery (the outbox retries a failed one after a later move, in
  // any order): open → fixing fails to deliver, fixing → open lands, the
  // agent files "open → fixed", then the first move is delivered.
  it("a late delivery of a move the thing has since left retires nothing", async () => {
    const E = entity();
    const before = await proposal(E, { expectedFrom: "open", to: "fixed" });
    await holdsStatus(E, "open"); // T1 open → fixing, then T2 fixing → open
    const after = await proposal(E, { expectedFrom: "open", to: "fixed" });
    expect(await deliver(E, "fixing")).toEqual([]); // T1, late
    for (const id of [before, after])
      expect((await rowOf(id)).status).toBe("pending");
    // T2's own delivery: both expect `open`, still answerable.
    expect(await deliver(E, "open")).toEqual([]);
    // A thing that is gone retires nothing either.
    expect(await deliver(entity(), "fixing")).toEqual([]);
  });

  it("a role's move reads the facet's status, not the kind's", async () => {
    const E = entity();
    const F = "00000000-0000-4000-8000-0000000000f9";
    const stale = await proposal(E, { facetId: F, expectedFrom: "draft" });
    await holdsStatus(E, "negotiating", F);
    // The kind's own status is not the facet's: a late facet delivery is
    // still judged on the facet.
    await h.pg.query(
      `UPDATE entity_facets SET status = 'draft' WHERE id = $1`,
      [F]
    );
    expect(await deliver(E, "negotiating", { facetId: F })).toEqual([]);
    expect(await move(E, "negotiating", { facetId: F })).toEqual([stale]);
  });

  it("never expires the proposal whose approval made the move", async () => {
    const E = entity();
    const approving = await proposal(E, { expectedFrom: "draft", to: "won" });
    const twin = await proposal(E, { expectedFrom: "draft", to: "won" });
    const ids = await move(E, "won", { proposalId: approving });
    expect(ids).toEqual([twin]);
    expect((await rowOf(approving)).status).toBe("pending");
  });

  it("only retires: a still-answerable move into a human-only status is neither applied nor ended", async () => {
    const E = entity();
    // `won` is the human-only step: the person reached `negotiating`; the
    // agent asks to go on to `won` from there.
    const answerable = await proposal(E, {
      expectedFrom: "negotiating",
      to: "won",
    });
    const stale = await proposal(E, { expectedFrom: "draft", to: "won" });
    const ids = await move(E, "negotiating");
    expect(ids).toEqual([stale]);
    expect((await rowOf(answerable)).status).toBe("pending");
    expect((await rowOf(stale)).status).toBe("expired");
    // Nothing was applied: the path writes `expired` and nothing else.
    const applied = (
      await h.pg.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM proposals WHERE target_id = $1 AND status IN ('approved', 'auto_approved')`,
        [E]
      )
    ).rows[0];
    expect(applied?.n).toBe(0);
  });

  it("a failed approval of a now-stale move ends too (plan 8032a127 D2)", async () => {
    const E = entity();
    const failed = await proposal(E, {
      expectedFrom: "draft",
      status: "approval_failed",
    });
    expect(await move(E, "won")).toEqual([failed]);
    expect((await rowOf(failed)).status).toBe("expired");
  });

  it("a goal's, a session's or a run's move retires nothing yet", async () => {
    const E = entity();
    const p = await proposal(E, { expectedFrom: "draft" });
    // Same id, and a thing that holds the move's `to`: only the subject type
    // keeps the rule off.
    await holdsStatus(E, "done");
    for (const subjectType of [
      "track",
      "focus_session",
      "playbook_run",
    ] as const) {
      const ids = await retireProposalsSatisfiedBy(
        {
          kind: "status_move",
          transition: { subjectType, subjectId: E, to: "done" },
        },
        db
      );
      expect(ids).toEqual([]);
    }
    expect((await rowOf(p)).status).toBe("pending");
  });
});
