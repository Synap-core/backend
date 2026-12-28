/**
 * TRIPWIRE — the AGENT ACTOR survives approval into the applied record.
 *
 * THE DEFECT THIS EXISTS TO PREVENT (measured 2026-09-07, fixed in the same
 * pass): approving an agent's proposal recorded the resulting rows as the
 * HUMAN's work.
 *
 *   · `applyProposalApproval` builds an internal composite caller whose
 *     `userId` is the APPROVER, and handed it to `entities.create` /
 *     `relations.create` with NO `agentUserId` — although `proposal.agentUserId`
 *     was in scope and `Context.agentUserId` already existed.
 *   · `stampProvenance` (packages/database/src/utils/stamp-provenance.ts)
 *     therefore derived `createdByKind: "human"` and wrote `agent_user_id NULL`.
 *   · The ASYNC materializer path (jobs/workers/materializer.ts) stamped
 *     `ai_agent` from the SAME proposal envelope. Provenance forked on
 *     governance state — the one thing a governance system must never do.
 *
 * The founder's constraint, verbatim: "an agent never does something under my
 * identity — it should be an agent, possibly linked to me." That is RFC 8693
 * DELEGATION: the actor keeps its own identity and acts FOR a human. The three
 * roles and where each lives once a proposal is applied:
 *
 *   actor        → `<row>.agent_user_id`         (the agent)
 *   authorizer   → `<row>.created_by_user_id`    (the approving human)
 *   approver-join→ `<row>.source_proposal_id` ⋈ `proposals.reviewed_by`
 *
 * WHY A SOURCE SCAN AND NOT A BEHAVIOURAL TEST: both doors are DB-backed tRPC
 * procedures and this repo has no migrated local Postgres, so the behavioural
 * assertion cannot RUN on the gate — and a guard that does not run is not a
 * guard. This scans the two producers instead, in the same spirit as
 * `capability-drift.projection-parity.tripwire.test.ts` (which parses the
 * applier's own `.set({...})` out of source).
 *
 * WHAT THIS PROVES / DOES NOT: it proves the actor is FORWARDED at each of the
 * three seams that dropped it. It does not prove the column write — that needs
 * a live database.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const SRC = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(SRC, rel), "utf8");

describe("TRIPWIRE: the approve path carries the agent actor", () => {
  it("applyProposalApproval seeds BOTH composite-caller branches with proposal.agentUserId", () => {
    const src = read("routers/proposals/apply-approval.ts");

    // Two branches build `compositeCtx` — workspace-scoped and pod-wide. Both
    // must carry the actor; seeding only one re-opens the fork for exactly half
    // the proposals (measured live: ~70% carry a NULL workspace, so the pod-wide
    // branch is the COMMON one).
    const seeded =
      src.match(/agentUserId:\s*proposal\.agentUserId\s*\?\?\s*null/g) ?? [];
    expect(
      seeded.length,
      "both compositeCtx branches (workspace-scoped and pod-wide) must set `agentUserId: proposal.agentUserId ?? null` — the approver is NOT the actor"
    ).toBe(2);
  });

  it("entities.create stamps the actor from ctx, not only from its own input", () => {
    const src = read("routers/entities/create.ts");

    // The delegated door cannot use `input.agentUserId`: `materializeCompositeGraph`
    // builds the create input from the proposal's ops, never from the caller. The
    // actor arrives on the CONTEXT, so the resolution must read both.
    expect(
      src,
      "entities.create must resolve the actor as `input.agentUserId ?? ctx.agentUserId` — reading input alone drops every proposal-approved write"
    ).toMatch(
      /const\s+actingAgentUserId\s*=\s*input\.agentUserId\s*\?\?\s*ctx\.agentUserId/
    );

    // …and that resolution must reach the provenance stamp. Pin the ARGUMENT
    // crossing the door (the same thing materialize-entity-provenance.test.ts
    // pins), not the whole call shape.
    const stamp = src.match(/stampProvenance\(\{[\s\S]*?\}\)/)?.[0] ?? "";
    expect(
      stamp,
      "no stampProvenance(...) call found in entities/create.ts"
    ).not.toBe("");
    expect(
      stamp,
      "the provenance stamp must receive `actingAgentUserId`; passing `input.agentUserId` here is the original defect"
    ).toContain("agentUserId: actingAgentUserId");
    expect(
      stamp,
      "the provenance stamp must carry sourceProposalId — it is the JOIN that recovers the APPROVER (proposals.reviewedBy) from the applied row"
    ).toContain("sourceProposalId:");
  });

  it("relations.create forwards the actor into the repository AND the event spine", () => {
    const src = read("routers/relations.ts");

    // RelationRepository.create has stamped all five provenance columns since
    // Wave B3; this router held `ctx.agentUserId` (it passes it to the governance
    // gate) but never forwarded it — so EVERY agent-authored edge was written
    // `created_by_kind = 'human'`, on the inline path as well as the approve path.
    //
    // Scoped to the individual CALL BLOCKS rather than counted file-wide: a bare
    // file-wide count is absorbed by the pre-existing `ctx.agentUserId` forward
    // into `checkPermissionOrPropose`, so deleting a forward this guard exists
    // for would still have passed. Measured while writing it — the count form
    // read 2 after a deletion and stayed green.
    const block = (call: string, from = 0) => {
      const at = src.indexOf(call, from);
      expect(
        at,
        `call site not found in relations.ts: ${call}`
      ).toBeGreaterThan(-1);
      return { at, text: src.slice(at, at + 2500) };
    };

    // EVERY edge written here, not just the first: each site hands the actor to
    // the ROW (the first argument) and to the FACT (the second). The bulk
    // `createMany` loop is the one left; the single create and the `visible_to`
    // door moved out and are pinned right below.
    expect(src, "a bare repository create drops the fact").not.toContain(
      "relationRepo.create("
    );
    let cursor = 0;
    let sites = 0;
    while (src.indexOf("createRelationOwing(", cursor) !== -1) {
      const { at } = block("createRelationOwing(", cursor);
      const text = src.slice(at, src.indexOf(");", at));
      sites++;
      expect(
        text.match(/agentUserId:\s*ctx\.agentUserId/g) ?? [],
        `createRelationOwing( at index ${at} must name the actor on the row and on the fact`
      ).toHaveLength(2);
      cursor = at + 1;
    }
    expect(
      sites,
      "expected at least the bulk createMany door in relations.ts"
    ).toBeGreaterThanOrEqual(1);

    // The moved `relations.create` writer: the single link writer must still
    // carry the acting agent into the row. It sees a `caller` (the router's
    // ctx), not a `ctx`. Its fact and log row are pinned with the event spine
    // below.
    const writer = read("services/links/relation-writer.ts");
    const writerAt = writer.indexOf("relationRepo.create(");
    expect(
      writerAt,
      "the link writer's relationRepo.create( was not found"
    ).toBeGreaterThan(-1);
    expect(
      writer.slice(writerAt, writerAt + 2500),
      "the link writer's relationRepo.create must receive the acting agent"
    ).toMatch(/agentUserId:\s*caller\.agentUserId/);

    // The moved `visible_to` writer: the share core forwards the actor too.
    const share = read("services/sharing/share-service.ts");
    const shareAt = share.indexOf("await createRelationOwing(");
    expect(
      shareAt,
      "the share core's visible_to writer was not found"
    ).toBeGreaterThan(-1);
    expect(
      share.slice(shareAt, shareAt + 900),
      "the share core's createRelationOwing must receive the acting agent"
    ).toMatch(/agentUserId:\s*opts\.agentUserId/);

    // The create's one `events` row is its echo, under the receipt below.
    expect(
      writer,
      "the link writer's echo must carry its receipt's columns"
    ).toMatch(/echoAsRow\(events, "relation\.create\.completed"/);

    // EVENT SPINE: every relation fact (`oweEvent(tx, {`) and its completed log
    // row names the acting agent: a completed `auditLog` row, or, where the
    // repository echo is the fact's one row, its receipt. Each window is bounded to the call itself, so one door's compliance never
    // vouches for another's.
    const calls = (text: string, open: string, close = "});"): string[] => {
      const out: string[] = [];
      let from = 0;
      for (;;) {
        const at = text.indexOf(open, from);
        if (at === -1) return out;
        const end = text.indexOf(close, at);
        out.push(text.slice(at, end === -1 ? at + 1200 : end));
        from = at + 1;
      }
    };
    for (const [file, text, actor, min] of [
      ["routers/relations.ts", src, /agentUserId:\s*ctx\.agentUserId/, 2],
      [
        "services/links/relation-writer.ts",
        writer,
        // `actor`: the row-and-fact writers the other doors call.
        /agentUserId:\s*(?:caller|actor)\.agentUserId/,
        1,
      ],
    ] as const) {
      const owes = calls(text, "oweEvent(tx, {");
      const logs = [
        ...calls(text, "auditLog({").filter(
          (c) =>
            c.includes('subjectType: "relation"') &&
            c.includes('phase: "completed"')
        ),
        ...calls(text, "entityFactReceipt({", "}),"),
      ];
      // NON-VACUITY: a renamed door would find no call and prove nothing.
      expect(owes.length, `${file}: relation facts`).toBeGreaterThanOrEqual(
        min
      );
      expect(logs.length, `${file}: their log rows`).toBeGreaterThanOrEqual(
        min
      );
      for (const call of [...owes, ...logs]) {
        expect(
          call,
          `${file}: an event drops the acting agent, so the row and its own event disagree about who acted`
        ).toMatch(actor);
      }
    }
  });
});
