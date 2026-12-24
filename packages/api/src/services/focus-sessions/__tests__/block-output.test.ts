/**
 * THE OWNERSHIP PAIR — handing one declared deliverable to the human, and
 * taking it back.
 *
 * `mergeExpectedOutputs` cannot express either move. Inside
 * `SERVER_OWNED_OUTPUT_FIELDS` silence means KEEP, so nothing can ever unset
 * `owner`; outside it, every wholesale patch by a client that has not heard of
 * the field ERASES it. So the codebase's answer is a targeted stamper, the same
 * shape `stampDelegated`/`stampReturned` already are — and these pin the four
 * properties that make the pair honest:
 *
 *   1. all four ownership fields move TOGETHER, both ways;
 *   2. `owedSince` is server-observed, never caller-authored, and does not reset
 *      when the same blocker is re-declared;
 *   3. neither ever writes `status` — declaring you cannot do the work is the
 *      opposite of having done it;
 *   4. the agent may not `completeOutput` a slot it handed to the human.
 *
 * Pure functions only — the DB half is the two lines of `updateExpectedOutputsLocked`
 * its siblings already share.
 */
import { describe, it, expect } from "vitest";
import type { ExpectedOutput } from "@synap/playbooks";
import { stampBlocked, stampUnblocked } from "../block-output.js";
import {
  classifyOwedAsk,
  type NeedsYouSessionFacts,
  type NeedsYouSlotFacts,
} from "@synap-core/types/needs-you";
import {
  addOutputWireSchema,
  applyOutputMutations,
  CLIENT_DECLARABLE_OUTPUT_FIELDS,
  reconcileOwedSince,
  withEvidenceVerdict,
  type AddOutputParams,
} from "../update-session.js";

const AT = new Date("2026-09-08T09:00:00.000Z");

const slots = (): ExpectedOutput[] => [
  { kind: "document", label: "Launch brief", delegatedTo: "researcher" },
  { kind: "entity", label: "Signed NDA" },
];

describe("stampBlocked — the slot becomes the human's", () => {
  it("writes owner, reason, why and owedSince together", () => {
    const [, blocked] = stampBlocked(
      slots(),
      "Signed NDA",
      "physical",
      "Someone has to sign the paper copy",
      AT
    );
    expect(blocked).toEqual({
      kind: "entity",
      label: "Signed NDA",
      owner: "human",
      blockedReason: "physical",
      why: "Someone has to sign the paper copy",
      owedSince: AT.toISOString(),
    });
  });

  it("never stamps status — a blocker is not a delivery", () => {
    const [, blocked] = stampBlocked(slots(), "Signed NDA", "decision");
    expect(blocked).not.toHaveProperty("status");
  });

  it("matches the label trimmed + case-insensitively, and only that slot", () => {
    const [untouched, blocked] = stampBlocked(
      slots(),
      "  signed nda ",
      "credential"
    );
    expect(blocked.owner).toBe("human");
    // The sibling keeps its delegation — a stamp on one slot is a stamp on one.
    expect(untouched).toEqual({
      kind: "document",
      label: "Launch brief",
      delegatedTo: "researcher",
    });
  });

  it("carries every OTHER field of the slot through — spread, never re-list", () => {
    const stored: ExpectedOutput = {
      kind: "entity",
      label: "Signed NDA",
      icon: "file",
      claimedDone: true,
      delegatedTo: "researcher",
      delegatedAt: "2026-09-07T10:00:00.000Z",
      returnedReason: "Missing the numbers",
      returnedAt: "2026-09-07T11:00:00.000Z",
    };
    const [blocked] = stampBlocked([stored], "Signed NDA", "policy", null, AT);
    expect(blocked).toMatchObject(stored);
    expect(blocked.owner).toBe("human");
  });

  it("does not reset owedSince when the same blocker is re-declared", () => {
    const once = stampBlocked(slots(), "Signed NDA", "physical", "a", AT);
    const twice = stampBlocked(
      once,
      "Signed NDA",
      "physical",
      "a",
      new Date("2026-09-09T09:00:00.000Z")
    );
    // The owed feed ages rows by this stamp; re-declaring must not make the
    // oldest owed slot look brand new.
    expect(twice[1]!.owedSince).toBe(AT.toISOString());
  });

  it("a re-asked slot drops the person's Later on the old ask: the new question is in their headline", () => {
    // The person set the first ask aside for a week, then answered it; the
    // agent asks again on the same slot.
    const asked: ExpectedOutput = {
      kind: "ask",
      label: "Signed NDA",
      owner: "human",
      blockedReason: "decision",
      askedBy: "agent-1",
      owedSince: "2026-09-07T09:00:00.000Z",
      laterUntil: "2026-09-15T08:00:00.000Z",
      answer: { text: "yes", answeredAt: "2026-09-07T10:00:00.000Z" },
    } as ExpectedOutput;
    const [reasked] = stampBlocked(
      [asked],
      "Signed NDA",
      "decision",
      "again",
      AT,
      undefined,
      {
        mode: "confirm",
        prompt: "Still signed?",
      }
    );
    expect(reasked).not.toHaveProperty("laterUntil");
    expect(
      classifyOwedAsk(
        reasked as NeedsYouSlotFacts,
        {
          status: "active",
          turnInFlight: false,
          lastAgentActivityAt: null,
        } as NeedsYouSessionFacts,
        AT
      )
    ).not.toBe("review_later");
  });

  it("drops a blank `why` rather than storing an empty line", () => {
    const [, blocked] = stampBlocked(slots(), "Signed NDA", "decision", "   ");
    expect(blocked).not.toHaveProperty("why");
  });
});

describe("stampUnblocked — the agent takes it back", () => {
  it("clears all four ownership fields together", () => {
    const blocked = stampBlocked(
      slots(),
      "Signed NDA",
      "credential",
      "key",
      AT
    );
    const [, reclaimed] = stampUnblocked(blocked, "Signed NDA");
    expect(reclaimed).toEqual({ kind: "entity", label: "Signed NDA" });
  });

  it("DELETES owner rather than writing 'agent'", () => {
    // An absent `owner` and a stored `agent` must stay indistinguishable, or
    // "the agent never said" stops being readable.
    const blocked = stampBlocked(slots(), "Signed NDA", "credential", "k", AT);
    const [, reclaimed] = stampUnblocked(blocked, "Signed NDA");
    expect(Object.keys(reclaimed)).not.toContain("owner");
  });

  it("leaves the deliverable itself — and every other slot — alone", () => {
    const blocked = stampBlocked(slots(), "Signed NDA", "capability", "k", AT);
    const [sibling, reclaimed] = stampUnblocked(blocked, "signed nda");
    expect(sibling).toEqual(slots()[0]);
    expect(reclaimed.label).toBe("Signed NDA");
    expect(reclaimed).not.toHaveProperty("status");
  });
});

describe("stampUnblocked — the blocker on the hand-back (plan e7f753db §9)", () => {
  const THING = "33333333-3333-4333-8333-333333333333";
  const withBlocker = (clearedBy: ExpectedOutput["clearedBy"]) =>
    stampBlocked(
      [
        {
          kind: "decision",
          label: "Send the invite?",
          blocks: { entityId: THING, to: "contacted" },
          blockerKey: "not_connected",
          ...(clearedBy ? { clearedBy } : {}),
        },
      ],
      "Send the invite?",
      "decision",
      "Ada is not a LinkedIn contact yet",
      AT
    );

  it("a blocker the answer clears goes with the ownership", () => {
    for (const clearedBy of [{ answer: true as const }, undefined]) {
      const [back] = stampUnblocked(withBlocker(clearedBy), "Send the invite?");
      expect(back).not.toHaveProperty("blocks");
      expect(back).not.toHaveProperty("blockerKey");
      expect(back).not.toHaveProperty("clearedBy");
    }
  });

  it("a blocker an agent's run clears STAYS: the thing is still blocked until the run delivers", () => {
    for (const clearedBy of [
      { intent: "request_connection" },
      { playbookId: "11111111-1111-4111-8111-111111111111" },
      { capability: "linkedin.invite" },
    ]) {
      const [back] = stampUnblocked(withBlocker(clearedBy), "Send the invite?");
      expect(back).not.toHaveProperty("owner");
      expect(back).toMatchObject({
        blocks: { entityId: THING, to: "contacted" },
        blockerKey: "not_connected",
        clearedBy,
      });
    }
  });
});

describe("completeOutput — the agent may not close the human's slot", () => {
  it("refuses to mark a human-owned slot done", () => {
    const stored = stampBlocked(slots(), "Signed NDA", "physical", "sign", AT);
    const [, after] = applyOutputMutations(stored, {
      completeOutput: "Signed NDA",
    }).outputs;
    // `owner: 'human'` is the agent's own statement that it CANNOT do this. A
    // door that then lets the same caller mark it done makes the declaration a
    // way to close work nobody did.
    expect(after).not.toHaveProperty("status");
  });

  it("still CLAIMS a slot the agent owns — a claim, never the `done` verdict (A3)", () => {
    const [after] = applyOutputMutations(slots(), {
      completeOutput: "Launch brief",
    }).outputs;
    expect(after.claimedDone).toBe(true);
    // The verdict is the evidence door's (`satisfyClaimsByEvidence`), never
    // the agent's own mark.
    expect(after.status).not.toBe("done");
  });

  // ── THE REFUSAL MUST BE REPORTED, NOT JUST PERFORMED ──────────────────────
  // The floor above worked and said nothing: the row came back unchanged with
  // no refusal field anywhere, so an agent parsed it as success and moved on
  // believing it had delivered the work. Asserting "status stayed pending" only
  // pins the floor; these pin the REPORT, and specifically that a refusal is
  // tellable apart from a label that simply matched nothing (a documented,
  // legal no-op the tool description advertises).
  it("REPORTS the refusal — refused, with an actionable sentence", () => {
    const stored = stampBlocked(slots(), "Signed NDA", "physical", "sign", AT);
    const { completeOutput } = applyOutputMutations(stored, {
      completeOutput: "Signed NDA",
    });
    expect(completeOutput).toBeDefined();
    expect(completeOutput?.result).toBe("refused");
    expect(completeOutput?.completed).toBe(0);
    expect(completeOutput?.refusedHumanOwned).toBe(1);
    expect(completeOutput?.message).toBeTruthy();
    expect(completeOutput?.message).toContain("Signed NDA");
  });

  it("tells a REFUSAL apart from a label that matched NOTHING", () => {
    const stored = stampBlocked(slots(), "Signed NDA", "physical", "sign", AT);
    const refused = applyOutputMutations(stored, {
      completeOutput: "Signed NDA",
    }).completeOutput;
    const missed = applyOutputMutations(stored, {
      completeOutput: "No such deliverable",
    }).completeOutput;

    // Both leave the array untouched — which is exactly why the verdicts must
    // differ. One is "you are not allowed"; the other is "you spelled it wrong".
    expect(refused?.result).toBe("refused");
    expect(missed?.result).toBe("no_match");
    expect(missed?.refusedHumanOwned).toBe(0);
    expect(missed?.completed).toBe(0);
    expect(missed?.message).toBeTruthy();
    expect(refused?.message).not.toBe(missed?.message);
  });

  it("reports a recorded claim, a verified one, and nothing at all when unasked", () => {
    const claimed = applyOutputMutations(slots(), {
      completeOutput: "Launch brief",
    }).completeOutput;
    expect(claimed?.result).toBe("claimed");
    expect(claimed?.completed).toBe(1);
    // A claim with no evidence says what would verify it.
    expect(claimed?.message).toContain("evidence");

    // Once the evidence verdict closed it: a plain success, no message — an
    // always-present message is the one callers learn to ignore.
    const verified = withEvidenceVerdict(claimed, [
      { key: "launch-brief", label: "Launch brief" },
    ]);
    expect(verified?.result).toBe("completed");
    expect(verified?.verified).toBe(1);
    expect(verified?.message).toBeUndefined();
    // A verdict on ANOTHER slot does not verify this claim.
    expect(
      withEvidenceVerdict(claimed, [{ key: "other", label: "Other" }])?.result
    ).toBe("claimed");

    // A patch that never mentioned completeOutput must not manufacture a report.
    expect(
      applyOutputMutations(slots(), {
        addOutput: { kind: "document", label: "Notes" },
      }).completeOutput
    ).toBeUndefined();
  });

  it("an ALREADY-met slot reads completed — no claim left, no 'waits for review' (finding 3790d851)", () => {
    const met: ExpectedOutput[] = [
      {
        kind: "document",
        label: "Launch brief",
        key: "launch-brief",
        status: "done",
        satisfiedByEvidence: {
          kind: "output",
          id: "document:doc-1",
          at: "2026-10-28T12:00:00.000Z",
        },
      },
      { kind: "entity", label: "Signed NDA" },
    ];
    for (const ref of ["Launch brief", "launch-brief"]) {
      const { outputs, completeOutput } = applyOutputMutations(met, {
        completeOutput: ref,
      });
      expect(completeOutput).toEqual({
        label: ref,
        completed: 1,
        verified: 1,
        refusedHumanOwned: 0,
        result: "completed",
      });
      // Nothing to record on a met slot: no claim stamped over the verdict.
      expect(outputs[0]).not.toHaveProperty("claimedDone");
      // The evidence verdict never runs for a done slot; a report it is handed
      // anyway stays completed.
      expect(withEvidenceVerdict(completeOutput, [])?.result).toBe("completed");
    }
  });

  it("claims an unblocked slot once the agent has reclaimed it", () => {
    const blocked = stampBlocked(slots(), "Signed NDA", "physical", "s", AT);
    const reclaimed = stampUnblocked(blocked, "Signed NDA");
    const [, after] = applyOutputMutations(reclaimed, {
      completeOutput: "Signed NDA",
    }).outputs;
    expect(after.claimedDone).toBe(true);
  });
});

describe("addOutput — declaring a blocked slot stamps its clock", () => {
  it("stamps owedSince when the new slot is declared human-owned", () => {
    const [added] = applyOutputMutations([], {
      addOutput: {
        kind: "entity",
        label: "Signed NDA",
        owner: "human",
        blockedReason: "physical",
        why: "Someone has to sign it",
      },
    }).outputs;
    expect(added.owedSince).toEqual(expect.any(String));
    expect(added.status).toBe("pending");
  });

  it("leaves an ordinary new slot with no owner and no clock", () => {
    const [added] = applyOutputMutations([], {
      addOutput: { kind: "document", label: "Launch brief" },
    }).outputs;
    expect(added).not.toHaveProperty("owner");
    expect(added).not.toHaveProperty("owedSince");
  });

  // Finding 7bf164fd: the wire accepted `blocks`/`blockerKey`/`clearedBy` and
  // the merge, listing fields by hand, dropped them — while the same slot
  // declared through `outcomes` kept them.
  it("keeps the slot's blocker: what it holds up, its key and what clears it", () => {
    const THING = "33333333-3333-4333-8333-333333333333";
    const [added] = applyOutputMutations([], {
      addOutput: {
        kind: "decision",
        label: "Send the invite?",
        owner: "human",
        blockedReason: "decision",
        why: "Ada is not a LinkedIn contact yet",
        unblocks: "the outreach step",
        blocks: { entityId: THING, to: "contacted" },
        blockerKey: "not_connected",
        clearedBy: { intent: "request_connection" },
      },
    }).outputs;
    expect(added).toMatchObject({
      status: "pending",
      blocks: { entityId: THING, to: "contacted" },
      blockerKey: "not_connected",
      clearedBy: { intent: "request_connection" },
    });
  });

  // `Required<AddOutputParams>` makes a newly declarable field a type error
  // here until it has a sample, so the round-trip below covers it by existing.
  it("carries EVERY declarable field from the wire into the stored slot", () => {
    const every: Required<AddOutputParams> = {
      kind: "decision",
      label: "Send the invite?",
      icon: "send",
      owner: "human",
      blockedReason: "decision",
      why: "Ada is not a LinkedIn contact yet",
      unblocks: "the outreach step",
      unblocksTarget: { criterion: "invite-sent" },
      ref: { kind: "entity", id: "44444444-4444-4444-8444-444444444444" },
      ask: {
        mode: "choose",
        options: [
          { label: "Invite now", value: "now", recommended: true },
          { label: "Wait", value: "wait" },
        ],
      },
      relationToSubject: "produced_for",
      lands: { target: "subject_document_section", section: "Invite" },
      optional: true,
      blocks: { entityId: "33333333-3333-4333-8333-333333333333" },
      blockerKey: "not_connected",
      clearedBy: { answer: true },
      subjectKey: "deploy-target:eu",
    };
    // The MCP door and the approval executor both parse through this schema
    // before `applyOutputMutations`: the path under test is wire → store.
    const parsed = addOutputWireSchema.parse(every);
    const [added] = applyOutputMutations([], { addOutput: parsed }).outputs;
    for (const field of CLIENT_DECLARABLE_OUTPUT_FIELDS) {
      expect(parsed[field], `wire kept ${field}`).toBeDefined();
      expect(added[field], `stored ${field}`).toEqual(parsed[field]);
    }
    expect(added.status).toBe("pending");
  });

  it("a null ref/ask clears nothing on a new slot: it carries no key", () => {
    const [added] = applyOutputMutations([], {
      addOutput: { kind: "document", label: "Notes", ref: null, ask: null },
    }).outputs;
    expect(added).not.toHaveProperty("ref");
    expect(added).not.toHaveProperty("ask");
  });
});

/**
 * THE INVARIANT AT BIRTH. `createFocusSession` writes `expectedOutputs`
 * verbatim, so a session opened with an already-blocked slot carried the
 * human's ownership with no clock — the one door that could violate
 * "present IFF owner === 'human'" before it was ever read. Pinned on the pure
 * reconciler the create path now maps through, so the rule has one answer.
 */
describe("reconcileOwedSince — one answer at every door", () => {
  it("stamps a human-owned slot and leaves an agent-owned one bare", () => {
    expect(
      reconcileOwedSince({ kind: "entity", label: "NDA", owner: "human" }, AT)
        .owedSince
    ).toBe(AT.toISOString());
    expect(
      reconcileOwedSince({ kind: "entity", label: "NDA" }, AT)
    ).not.toHaveProperty("owedSince");
  });

  it("drops a stale ask when the owner is no longer the human (stampUnblocked's rule)", () => {
    const back = reconcileOwedSince(
      {
        kind: "entity",
        label: "NDA",
        owner: "agent",
        ask: { mode: "confirm" },
        owedSince: "2026-09-01T00:00:00.000Z",
      },
      AT
    );
    expect(back).not.toHaveProperty("ask");
    expect(back).not.toHaveProperty("owedSince");
    // …and the human's own slot keeps it.
    expect(
      reconcileOwedSince(
        {
          kind: "entity",
          label: "NDA",
          owner: "human",
          ask: { mode: "confirm" },
        },
        AT
      ).ask
    ).toEqual({ mode: "confirm" });
  });

  it("strips a clock a caller invented for an agent-owned slot", () => {
    expect(
      reconcileOwedSince(
        { kind: "entity", label: "NDA", owedSince: "1999-01-01T00:00:00.000Z" },
        AT
      )
    ).not.toHaveProperty("owedSince");
  });
});
