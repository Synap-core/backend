/**
 * TRIPWIRE: nobody approves a change they cannot see (review 0d30741a
 * must-fix 1, review 8a3cf0d7 must-fix 1 and 2).
 *
 * Three doors offered Approve over a change the reader was not shown:
 *  - the object page's bar over an empty change view (fixed in #1970);
 *  - the request's own page, where `EmptyChange`'s door led, with the bar
 *    still drawn over nothing;
 *  - Review's rows titled only "Update", with their own Approve and an
 *    "Approve all" over their group, by a rule of their own that the session
 *    page did not share.
 *
 * Pinned here:
 *  - SOURCE (comments stripped): the request body builds its decision bar
 *    ONCE, as `footer`, and builds it as nothing when the waiting change
 *    draws nothing (`blindChange`, derived from `hasChange`), so no layout,
 *    the object's or the request's own, can draw it over an empty change.
 *    The only other bar is the vault step's own (`vaultBefore`: a "Next"
 *    over a step, with no Approve and no change), so exactly those two;
 *  - BEHAVIOUR: a request whose title names nothing is never swept by the
 *    ONE sweep rule (`sweepPlan`, the session page's Approve all), never
 *    approved from a Review row, never picked for a batch, and never taken
 *    by its Approve all (`reviewSections`), while the same change naming
 *    its object is (anti-vacuity).
 *
 * Not covered: a new component drawing its own Approve button over a list
 * of requests without these doors; the one-decision-bar tripwire keeps the
 * bar's verbs in one file.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../scripts/strip-comments.mjs";
import {
  sweepPlan,
  type SweepRow,
} from "../app/_lib/object/views/proposed-sweep";
import { reviewSections } from "../app/(admin)/review/_lib/review-jobs";
import {
  reviewRows,
  type ProposalFacts,
  type ReviewSignal,
} from "../app/(admin)/review/_lib/review-rows";
import {
  proposedRecord,
  recordHasContent,
} from "../app/proposal/[id]/proposal-record-model";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const BODY = "app/proposal/[id]/ProposalReviewCard.tsx";
const body = stripComments(readFileSync(join(APP_ROOT, BODY), "utf8"), "ts");

/** The bar's one construction: nothing over a change nothing draws. */
const BLIND = /const blindChange\s*=\s*status === "pending" && !hasChange\b/;
const FOOTER =
  /const footer\s*=\s*blindChange\s*\?\s*null\s*:\s*\(\s*<DecisionFooter\b/;
/** The vault step's bar: a step's "Next", never a change's verbs. */
const VAULT_BAR = /vaultBefore\s*\?\s*\(\s*<DecisionFooter\b/;

describe("TRIPWIRE: no bar over a change nothing draws, on any layout", () => {
  it("can still see what it hunts (non-vacuity)", () => {
    expect(
      FOOTER.test("const footer = blindChange ? null : (\n  <DecisionFooter x")
    ).toBe(true);
    expect(FOOTER.test("const footer = (\n  <DecisionFooter x")).toBe(false);
    expect(
      BLIND.test(
        'const blindChange = status === "pending" && !hasChange && !applying;'
      )
    ).toBe(true);
  });

  it("the request body derives the guard from what it draws", () => {
    expect(body).toMatch(BLIND);
  });

  it("the change's bar is built once, and as nothing over an empty change", () => {
    // Two bars exist: the change's (`footer`) and the vault step's own.
    // A third, or the change's drawn outside `footer`, is the hole.
    expect(body.match(/<DecisionFooter\b/g)?.length).toBe(2);
    expect(body).toMatch(FOOTER);
    expect(body).toMatch(VAULT_BAR);
  });
});

/** A request as `proposals.list` serves it, its change a bare reference. */
function update(id: string, targetName: string | null): SweepRow {
  const payload = { properties: { session: "c70a1d86" } };
  return {
    id,
    proposalType: "update",
    targetType: "entity",
    targetName,
    data: { data: payload },
    request: { data: payload },
    createdAt: "2026-12-15T10:00:00.000Z",
    viewerCanReview: true,
    revisionHistory: [],
    class: "objectWork",
    revertable: true,
  };
}

function reviewRowOf(p: SweepRow) {
  const signal: ReviewSignal = {
    id: `cluster:${p.id}`,
    kind: "proposal-cluster",
    title: "Update",
    count: 1,
    groupKey: null,
    ageBucket: "recent",
    repeatCount: 1,
    occurredAt: "2026-12-15T10:00:00.000Z",
    category: "governance",
    class: "objectWork",
    target: { kind: "proposal", id: p.id },
    proposalIds: [p.id],
  };
  const fact: ProposalFacts = {
    id: p.id,
    proposalType: p.proposalType,
    targetType: p.targetType,
    targetName: p.targetName ?? null,
    viewerCanReview: true,
    data: p.data,
    requestData: p.request?.data,
    revisionHistory: p.revisionHistory,
    class: p.class ?? null,
    revertable: p.revertable,
  };
  return reviewRows([signal], new Map([[p.id, fact]]))[0]!;
}

describe("TRIPWIRE: no Approve from a list over a change its row cannot name", () => {
  const blind = update("blind", null);
  const named = update("named", "backend#1950");

  it("the session page's Approve all leaves it out", () => {
    expect(sweepPlan([blind, named], null).sweep.map((r) => r.id)).toEqual([
      "named",
    ]);
  });

  it("Review offers no row Approve, no pick, no group Approve all", () => {
    const row = reviewRowOf(blind);
    expect(row.title).toBe("Update");
    expect(row.inlineApprove).toBe(false);
    expect(row.batchIds).toBeNull();
    expect(reviewSections([row]).ready).toEqual([]);
  });

  it("the same change naming its object is approved from its row (anti-vacuity)", () => {
    const row = reviewRowOf(named);
    expect(row.inlineApprove).toBe(true);
    expect(
      reviewSections([row]).ready.flatMap((r) => r.batchIds ?? [])
    ).toEqual(["named"]);
  });
});

describe("TRIPWIRE: what counts as a drawn change", () => {
  const draws = (path: string, after: unknown) => {
    const record = proposedRecord({
      changes: [{ path, label: path, operation: "update", after }],
      action: "update",
      kind: "person",
    });
    return !!record && recordHasContent(record);
  };
  const ID = "7d4f6c0e-6a1b-4a8e-9a53-3f2b1c0d9e11";

  it("a change of home space is drawn, so it can be approved", () => {
    expect(draws("homeWorkspaceId", ID)).toBe(true);
  });

  it("plumbing alone is still not a change (no bar)", () => {
    expect(draws("batchId", ID)).toBe(false);
    expect(draws("properties.sessionId", ID)).toBe(false);
  });
});
