/**
 * The three-ledger join, unit level.
 *
 * A session's outputs live in `produced` edges, `artifacts` rows and
 * `expected_outputs` jsonb, and until this door they were reconciled by a
 * kind-string GUESS in the frontend. These pin the precedence that replaces it:
 * ID JOIN first, PROPOSAL LINEAGE second, kind matching only as a last resort
 * for an expected output that carries no lineage at all.
 */
import { describe, it, expect } from "vitest";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  joinSessionOutputs,
  type JoinArtifactRow,
  type JoinProducedRow,
  type JoinProposalRow,
} from "../session-outputs.js";

const ENTITY_A = "11111111-1111-4111-8111-111111111111";
const DOC_A = "22222222-2222-4222-8222-222222222222";
const DOC_B = "33333333-3333-4333-8333-333333333333";
const PROPOSAL = "44444444-4444-4444-8444-444444444444";

const t = (min: number) => new Date(Date.UTC(2026, 8, 4, 12, min));

const artifact = (over: Partial<JoinArtifactRow>): JoinArtifactRow => ({
  id: "row-id",
  kind: "entity",
  refId: ENTITY_A,
  cellKey: null,
  title: "Artifact title",
  originKind: "agent",
  state: "working",
  createdAt: t(1),
  ...over,
});

const empty = {
  artifacts: [] as JoinArtifactRow[],
  produced: [] as JoinProducedRow[],
  expectedOutputs: [] as ExpectedOutput[],
  proposals: [] as JoinProposalRow[],
  titles: new Map<string, string>(),
};

describe("joinSessionOutputs — id join", () => {
  it("collapses an artifact row and a produced edge naming the same object", () => {
    const { outputs } = joinSessionOutputs({
      ...empty,
      artifacts: [artifact({})],
      produced: [{ toType: "entity", toId: ENTITY_A, createdAt: t(5) }],
    });
    expect(outputs).toHaveLength(1);
    expect(outputs[0]!.source).toEqual(["artifact", "produced_edge"]);
    // The EARLIEST sighting is when the session produced it.
    expect(outputs[0]!.producedAt).toEqual(t(1));
  });

  it("navigates by refId, never the artifact row id", () => {
    const { outputs } = joinSessionOutputs({
      ...empty,
      artifacts: [artifact({})],
    });
    expect(outputs[0]!.refId).toBe(ENTITY_A);
    expect(outputs[0]!.id).toBe(`entity:${ENTITY_A}`);
    expect(outputs[0]!.refId).not.toBe("row-id");
  });

  it("a cell artifact has no backing object — its own row id is the coordinate", () => {
    const { outputs } = joinSessionOutputs({
      ...empty,
      artifacts: [
        artifact({
          id: "cell-row",
          kind: "cell",
          refId: null,
          cellKey: "table-view",
        }),
      ],
    });
    expect(outputs[0]!.refId).toBe("table-view");
  });

  it("prefers the live title over the artifact's stored copy", () => {
    const { outputs } = joinSessionOutputs({
      ...empty,
      artifacts: [artifact({ title: "Stale" })],
      titles: new Map([[`entity:${ENTITY_A}`, "Renamed since"]]),
    });
    expect(outputs[0]!.title).toBe("Renamed since");
  });
});

describe("joinSessionOutputs — expected outputs", () => {
  it("proposal lineage beats the kind guess", () => {
    // Two documents. The kind guess would claim the FIRST; the approved
    // proposal names the SECOND, and evidence wins.
    const { outputs, pendingExpected } = joinSessionOutputs({
      ...empty,
      artifacts: [
        artifact({ id: "a1", kind: "document", refId: DOC_A, createdAt: t(1) }),
        artifact({ id: "a2", kind: "document", refId: DOC_B, createdAt: t(2) }),
      ],
      expectedOutputs: [
        {
          kind: "document",
          label: "Spec",
          status: "done",
          satisfiedByProposalId: PROPOSAL,
        },
      ],
      proposals: [
        {
          id: PROPOSAL,
          targetType: "document",
          targetId: DOC_B,
          agentUserId: "agent-1",
        },
      ],
    });
    expect(pendingExpected).toEqual([]);
    expect(outputs.find((o) => o.refId === DOC_A)!.expected).toBeUndefined();
    expect(outputs.find((o) => o.refId === DOC_B)!.expected).toEqual({
      kind: "document",
      label: "Spec",
      status: "done",
      satisfiedByProposalId: PROPOSAL,
    });
  });

  it("falls back to kind matching ONLY when there is no lineage to read", () => {
    const { outputs, pendingExpected } = joinSessionOutputs({
      ...empty,
      artifacts: [artifact({ kind: "document", refId: DOC_A })],
      expectedOutputs: [{ kind: "document", label: "Spec", claimedDone: true }],
    });
    expect(pendingExpected).toEqual([]);
    expect(outputs[0]!.expected).toEqual({
      kind: "document",
      label: "Spec",
      claimedDone: true,
    });
    expect(outputs[0]!.source).toEqual(["artifact", "expected"]);
  });

  it("a declared deliverable with nothing behind it is pendingExpected", () => {
    const { outputs, pendingExpected } = joinSessionOutputs({
      ...empty,
      artifacts: [artifact({ kind: "entity", refId: ENTITY_A })],
      expectedOutputs: [{ kind: "document", label: "Spec" }],
    });
    expect(outputs[0]!.expected).toBeUndefined();
    expect(pendingExpected).toEqual([{ kind: "document", label: "Spec" }]);
  });

  it("lineage pointing at an object this session never produced stays pending", () => {
    // The stamp says done; no produced object carries that coordinate. Reporting
    // it as delivered would be the self-certifying lie the door exists to stop.
    const { pendingExpected } = joinSessionOutputs({
      ...empty,
      artifacts: [artifact({ kind: "document", refId: DOC_A })],
      expectedOutputs: [
        {
          kind: "document",
          label: "Spec",
          status: "done",
          satisfiedByProposalId: PROPOSAL,
        },
      ],
      proposals: [
        {
          id: PROPOSAL,
          targetType: "document",
          targetId: DOC_B,
          agentUserId: null,
        },
      ],
    });
    expect(pendingExpected).toHaveLength(1);
  });

  it("one object satisfies at most one deliverable", () => {
    const { outputs, pendingExpected } = joinSessionOutputs({
      ...empty,
      artifacts: [artifact({ kind: "document", refId: DOC_A })],
      expectedOutputs: [
        { kind: "document", label: "Spec" },
        { kind: "document", label: "Summary" },
      ],
    });
    expect(outputs[0]!.expected!.label).toBe("Spec");
    expect(pendingExpected.map((e) => e.label)).toEqual(["Summary"]);
  });
});

describe("joinSessionOutputs — provenance", () => {
  it("reads agent provenance from the artifact ledger", () => {
    const { outputs } = joinSessionOutputs({
      ...empty,
      artifacts: [artifact({ originKind: "agent" })],
    });
    expect(outputs[0]!.producedBy).toBe("agent");
  });

  it("a produced edge carries no origin — the satisfying proposal supplies it", () => {
    const { outputs } = joinSessionOutputs({
      ...empty,
      produced: [{ toType: "entity", toId: ENTITY_A, createdAt: t(3) }],
      expectedOutputs: [
        {
          kind: "entity",
          label: "Client record",
          satisfiedByProposalId: PROPOSAL,
        },
      ],
      proposals: [
        {
          id: PROPOSAL,
          targetType: "entity",
          targetId: ENTITY_A,
          agentUserId: "agent-1",
        },
      ],
    });
    expect(outputs[0]!.source).toEqual(["produced_edge", "expected"]);
    expect(outputs[0]!.producedBy).toBe("agent");
  });

  it("orders outputs oldest first", () => {
    const { outputs } = joinSessionOutputs({
      ...empty,
      artifacts: [
        artifact({ id: "a2", kind: "document", refId: DOC_B, createdAt: t(9) }),
        artifact({ id: "a1", kind: "document", refId: DOC_A, createdAt: t(2) }),
      ],
    });
    expect(outputs.map((o) => o.refId)).toEqual([DOC_A, DOC_B]);
  });
});

/**
 * Rule 3 — DECLARED LABEL. A person attaching an object they made by hand
 * leaves no proposal, so lineage cannot speak for them. Without an explicit
 * label claim the join could only ever put such an output on the FIRST declared
 * slot of its kind, which is wrong the moment two documents are declared.
 */
describe("joinSessionOutputs — declared label", () => {
  it("an artifact's expectedLabel claims THAT slot, not the first of its kind", () => {
    const { outputs, pendingExpected } = joinSessionOutputs({
      ...empty,
      artifacts: [
        artifact({
          kind: "document",
          refId: DOC_A,
          originKind: "user",
          expectedLabel: "Summary",
        }),
      ],
      expectedOutputs: [
        { kind: "document", label: "Spec" },
        { kind: "document", label: "Summary" },
      ],
    });
    expect(outputs).toHaveLength(1);
    expect(outputs[0]!.expected!.label).toBe("Summary");
    expect(outputs[0]!.producedBy).toBe("human");
    expect(pendingExpected.map((e) => e.label)).toEqual(["Spec"]);
  });

  it("claiming a slot never stamps it done", () => {
    const { outputs } = joinSessionOutputs({
      ...empty,
      artifacts: [
        artifact({ kind: "document", refId: DOC_A, expectedLabel: "Spec" }),
      ],
      expectedOutputs: [{ kind: "document", label: "Spec" }],
    });
    expect(outputs[0]!.expected).toEqual({ kind: "document", label: "Spec" });
    expect(outputs[0]!.expected!.status).toBeUndefined();
  });

  it("a label claim outranks the kind guess for a DIFFERENT object", () => {
    // DOC_A is older, so the kind fallback would have taken it for "Spec".
    const { outputs } = joinSessionOutputs({
      ...empty,
      artifacts: [
        artifact({ kind: "document", refId: DOC_A, createdAt: t(1) }),
        artifact({
          kind: "document",
          refId: DOC_B,
          createdAt: t(2),
          expectedLabel: "Spec",
        }),
      ],
      expectedOutputs: [{ kind: "document", label: "Spec" }],
    });
    const spec = outputs.find((o) => o.expected?.label === "Spec");
    expect(spec!.refId).toBe(DOC_B);
  });

  it("a guess may not overrule a claim for a different slot", () => {
    const { outputs, pendingExpected } = joinSessionOutputs({
      ...empty,
      artifacts: [
        artifact({ kind: "document", refId: DOC_A, expectedLabel: "Nope" }),
      ],
      expectedOutputs: [{ kind: "document", label: "Spec" }],
    });
    // The artifact said it was "Nope"; letting the kind guess file it under
    // "Spec" anyway would make the claim inert and the report wrong.
    expect(outputs[0]!.expected).toBeUndefined();
    expect(pendingExpected.map((e) => e.label)).toEqual(["Spec"]);
  });

  it("proposal lineage still wins over a label claim", () => {
    const { outputs } = joinSessionOutputs({
      ...empty,
      artifacts: [
        artifact({ kind: "document", refId: DOC_A, createdAt: t(1) }),
        artifact({
          kind: "document",
          refId: DOC_B,
          createdAt: t(2),
          expectedLabel: "Spec",
        }),
      ],
      expectedOutputs: [
        { kind: "document", label: "Spec", satisfiedByProposalId: PROPOSAL },
      ],
      proposals: [
        {
          id: PROPOSAL,
          targetType: "document",
          targetId: DOC_A,
          agentUserId: null,
        },
      ],
    });
    const spec = outputs.find((o) => o.expected?.label === "Spec");
    expect(spec!.refId).toBe(DOC_A);
  });
});

describe("joinSessionOutputs — lineage vs the object's own claim (BUG #9)", () => {
  const P1 = "55555555-5555-4555-8555-555555555555";
  const P2 = "66666666-6666-4666-8666-666666666666";
  // The LIVE rows of session fc9dd524: the approvals carried no claim and were
  // stamped first-of-kind, so lineage CROSSES the two documents, while each
  // document's artifact names its own slot.
  const crossed = (claims: [string | undefined, string | undefined]) =>
    joinSessionOutputs({
      ...empty,
      artifacts: [
        artifact({
          kind: "document",
          refId: DOC_A,
          createdAt: t(1),
          expectedLabel: claims[0],
        }),
        artifact({
          kind: "document",
          refId: DOC_B,
          createdAt: t(2),
          expectedLabel: claims[1],
        }),
      ],
      expectedOutputs: [
        {
          kind: "document",
          label: "Current-state map",
          satisfiedByProposalId: P1,
        },
        {
          kind: "document",
          label: "Prior-art study",
          satisfiedByProposalId: P2,
        },
      ],
      proposals: [
        { id: P1, targetType: "document", targetId: DOC_A, agentUserId: null },
        { id: P2, targetType: "document", targetId: DOC_B, agentUserId: null },
      ],
    });
  const bound = (r: ReturnType<typeof crossed>) =>
    Object.fromEntries(r.outputs.map((o) => [o.refId, o.expected?.label]));

  it("an object's claim on ANOTHER declared slot outranks crossed lineage", () => {
    // DOC_A is the prior-art doc (created first), DOC_B the current-state doc.
    expect(bound(crossed(["prior-art study ", "Current-state map"]))).toEqual({
      [DOC_A]: "Prior-art study",
      [DOC_B]: "Current-state map",
    });
  });

  it("lineage still decides when the object claimed nothing, or a stale label", () => {
    expect(bound(crossed([undefined, undefined]))).toEqual({
      [DOC_A]: "Current-state map",
      [DOC_B]: "Prior-art study",
    });
    expect(bound(crossed(["A since-reworded slot", undefined]))).toEqual({
      [DOC_A]: "Current-state map",
      [DOC_B]: "Prior-art study",
    });
  });
});

/**
 * `automation` and `playbook` joined the `artifacts.kind` enum in 0246. A
 * session whose whole point was "set up the follow-up rule" produced an
 * automation, and the ledger had no value to record it under.
 *
 * The join's coordinate is `normalizeObjectKind(kind):refId`, so what has to
 * hold is a ROUND TRIP: the kind the door wrote must survive normalization and
 * still key the live title `resolveTitles` looked up. A kind that normalized to
 * something else (the way `workflow` normalizes to `automation`) would produce
 * an output whose title silently fell back to the stored copy.
 */
describe("joinSessionOutputs — automation and playbook outputs", () => {
  const AUTOMATION = "55555555-5555-4555-8555-555555555555";
  const PLAYBOOK = "66666666-6666-4666-8666-666666666666";

  it("round-trips an automation artifact and takes its live name", () => {
    const { outputs } = joinSessionOutputs({
      ...empty,
      artifacts: [
        artifact({ kind: "automation", refId: AUTOMATION, title: "Stale" }),
      ],
      // The key `resolveTitles` writes for `automations.name`.
      titles: new Map([[`automation:${AUTOMATION}`, "Renewal follow-up"]]),
    });
    expect(outputs).toHaveLength(1);
    expect(outputs[0]!.kind).toBe("automation");
    expect(outputs[0]!.id).toBe(`automation:${AUTOMATION}`);
    expect(outputs[0]!.refId).toBe(AUTOMATION);
    expect(outputs[0]!.title).toBe("Renewal follow-up");
  });

  it("round-trips a playbook artifact and takes its live name", () => {
    const { outputs } = joinSessionOutputs({
      ...empty,
      artifacts: [
        artifact({ kind: "playbook", refId: PLAYBOOK, title: "Stale" }),
      ],
      titles: new Map([[`playbook:${PLAYBOOK}`, "Client onboarding"]]),
    });
    expect(outputs).toHaveLength(1);
    expect(outputs[0]!.kind).toBe("playbook");
    expect(outputs[0]!.id).toBe(`playbook:${PLAYBOOK}`);
    expect(outputs[0]!.refId).toBe(PLAYBOOK);
    expect(outputs[0]!.title).toBe("Client onboarding");
  });

  it("collapses an automation artifact and a `produced` edge naming it", () => {
    // The edge ledger writes `toType` from a different vocabulary — `workflow`
    // normalizes onto `automation`, so both must land on ONE output rather than
    // two rows for the same rule.
    const { outputs } = joinSessionOutputs({
      ...empty,
      artifacts: [artifact({ kind: "automation", refId: AUTOMATION })],
      produced: [{ toType: "workflow", toId: AUTOMATION, createdAt: t(5) }],
    });
    expect(outputs).toHaveLength(1);
    expect(outputs[0]!.source).toEqual(["artifact", "produced_edge"]);
  });

  it("satisfies a declared automation slot by id join", () => {
    const { outputs } = joinSessionOutputs({
      ...empty,
      artifacts: [artifact({ kind: "automation", refId: AUTOMATION })],
      expectedOutputs: [{ kind: "automation", label: "The rule" }],
    });
    const slot = outputs.find((o) => o.expected?.label === "The rule");
    expect(slot!.refId).toBe(AUTOMATION);
  });
});

/**
 * THE PROJECTION MUST NOT NARROW.
 *
 * `SessionOutput.expected` used to be a hand-enumerated subset of
 * `ExpectedOutput`, re-listed field by field at the assignment. Every field the
 * list had not heard of was DROPPED for any slot that matched a produced object
 * — so `delegatedTo`, `delegatedAt`, `returnedReason`, `returnedAt` and
 * `owedSince` were readable in `pendingExpected` and invisible the moment the
 * deliverable landed. Advertised-and-unreadable, and it grew back twice by
 * someone adding three more names to the same list.
 *
 * The assertion is therefore WHOLE-OBJECT, never a field checklist: a new field
 * on `ExpectedOutput` is covered by this test the day it is added, without
 * anyone remembering to extend it.
 */
describe("joinSessionOutputs — a matched slot is projected WHOLE", () => {
  const fullSlot: Required<ExpectedOutput> = {
    kind: "entity",
    label: "The dossier",
    icon: "file",
    key: "the-dossier",
    anchor: {
      kind: "document",
      documentId: "44444444-4444-4444-4444-444444444444",
    },
    handedBackAt: "2026-09-08T16:00:00.000Z",
    satisfiedByEvidence: {
      kind: "ref",
      id: "document:44444444-4444-4444-4444-444444444444",
      at: "2026-09-08T12:30:00.000Z",
    },
    owner: "human",
    blockedReason: "credential",
    why: "The Stripe restricted key for the live account",
    unblocks: "Live payments start",
    unblocksTarget: { output: "deploy" },
    blocks: { entityId: "55555555-5555-4555-8555-555555555555", to: "live" },
    blockerKey: "no_live_key",
    clearedBy: { answer: true },
    ref: { kind: "document", id: "44444444-4444-4444-4444-444444444444" },
    ask: { mode: "confirm", prompt: "Use the live account?" },
    owedSince: "2026-09-08T09:00:00.000Z",
    askVersion: 2,
    criterionKey: "no-stale",
    outputKey: "the-dossier",
    paramName: "channel",
    status: "done",
    claimedDone: true,
    satisfiedByProposalId: PROPOSAL,
    delegatedTo: "researcher",
    delegatedAt: "2026-09-08T10:00:00.000Z",
    returnedReason: "Missing the numbers",
    returnedAt: "2026-09-08T11:00:00.000Z",
    attestedBy: "44444444-4444-4444-4444-444444444444",
    attestedAt: "2026-09-08T12:00:00.000Z",
    retiredAt: "2026-09-08T13:00:00.000Z",
    retiredReason: "session_cancelled",
    answerPickedUpAt: "2026-09-08T15:00:00.000Z",
    answerHistory: [
      {
        text: "Earlier: the US account",
        messageId: null,
        answeredBy: "22222222-2222-2222-2222-222222222222",
        answeredAt: "2026-08-01T14:00:00.000Z",
      },
    ],
    decisionId: "66666666-6666-6666-6666-666666666666",
    relationToSubject: "made_for",
    lands: { target: "subject_document_section", section: "Dossier" },
    optional: true,
    subjectEdge: {
      status: "skipped",
      relationType: "made_for",
      reason: "relation type not defined",
      at: "2026-09-08T16:00:00.000Z",
    },
    answer: {
      text: "Use the EU account",
      messageId: "55555555-5555-5555-5555-555555555555",
      answeredBy: "44444444-4444-4444-4444-444444444444",
      answeredAt: "2026-09-08T14:00:00.000Z",
      question: "Which Stripe account?",
      value: { type: "confirm", confirmed: true },
    },
    pendingRelay: {
      text: "Yes",
      relayedBy: "77777777-7777-7777-7777-777777777777",
      relayedAt: "2026-09-08T14:30:00.000Z",
    },
    askedBy: "77777777-7777-7777-7777-777777777777",
    askCause: { kind: "run" },
    keptOwedAt: "2026-09-08T17:00:00.000Z",
    laterUntil: "2026-09-08T18:00:00.000Z",
    subjectKey: "deploy-target:eu",
    resolvesWhen: { moves: "pr:synap-core/backend#1694" },
    lapsesAt: "2026-09-22T09:00:00.000Z",
    onLapse: "recommended",
    resolvedBy: {
      ref: "pr:synap-core/backend#1694",
      eventId: "88888888-8888-4888-8888-888888888888",
      at: "2026-09-10T09:00:00.000Z",
    },
    mergedInto: {
      sessionId: "99999999-9999-4999-8999-999999999999",
      key: "stripe-account",
    },
    parkedAt: "2026-09-02T09:00:00.000Z",
    foldedInto: { key: "head", at: "2026-09-02T09:00:00.000Z" },
  };

  it("carries EVERY declared field onto the matched output", () => {
    const { outputs } = joinSessionOutputs({
      ...empty,
      artifacts: [artifact({})],
      expectedOutputs: [fullSlot],
    });
    expect(outputs).toHaveLength(1);
    // Whole-object: no subset may be enumerated here either.
    expect(outputs[0]!.expected).toEqual(fullSlot);
  });

  it("reads the same matched as unmatched — pendingExpected is the control", () => {
    const { pendingExpected } = joinSessionOutputs({
      ...empty,
      expectedOutputs: [fullSlot],
    });
    expect(pendingExpected[0]).toEqual(fullSlot);
  });
});

/**
 * A slot's `ref` is a POINTER THE DECLARER SUPPLIED — where to go for a thing
 * that may not exist yet. The produced object, once it lands, is the thing
 * ITSELF. So the two must not compete for the card, and the slot must not
 * become a second row beside the object it was declared for.
 */
describe("joinSessionOutputs — a declared `ref` never forks the card", () => {
  const declared: ExpectedOutput = {
    kind: "entity",
    label: "The dossier",
    owner: "human",
    blockedReason: "credential",
    why: "The Stripe restricted key for the live account",
    // Deliberately a DIFFERENT object from the artifact below: if the join ever
    // keyed on `ref`, this would split into two rows.
    ref: { kind: "document", id: DOC_B },
  };

  it("lists ONCE when nothing was produced — the ref is not an output", () => {
    const { outputs, pendingExpected } = joinSessionOutputs({
      ...empty,
      expectedOutputs: [declared],
    });
    expect(outputs).toEqual([]);
    expect(pendingExpected).toEqual([declared]);
  });

  it("lists ONCE when an artifact matches the slot, and the ARTIFACT is what the card opens", () => {
    const { outputs, pendingExpected } = joinSessionOutputs({
      ...empty,
      artifacts: [artifact({ refId: ENTITY_A, expectedLabel: "The dossier" })],
      expectedOutputs: [declared],
    });
    expect(outputs).toHaveLength(1);
    expect(pendingExpected).toEqual([]);
    // The produced object wins the card's identity — `kind`/`refId` are what
    // navigation uses, and they are the artifact's, not the declared pointer's.
    expect(outputs[0]!.kind).toBe("entity");
    expect(outputs[0]!.refId).toBe(ENTITY_A);
    // The declared pointer is still readable underneath, whole.
    expect(outputs[0]!.expected).toEqual(declared);
  });
});

/**
 * (2b) DECISION LINEAGE: a slot the person DECIDED by answering names the
 * decision its answer filed (`decisionId`); that produced entity is its
 * evidence and the slot leaves `pendingExpected`. Rivals ruled out: "kind
 * fallback finds it" (a `decision` slot never matches an `entity` output by
 * kind, so the 2 Nov session read `evidence: []`), and "any decisionId is
 * lineage" (an ask the reactor opened FOR a decision would vanish from the
 * room's ask cards before the person answered).
 */
describe("joinSessionOutputs — decision lineage", () => {
  const DECISION = "55555555-5555-4555-8555-555555555555";
  const OTHER_DECISION = "66666666-6666-4666-8666-666666666666";
  const answer = {
    text: "Graph node",
    messageId: null,
    answeredBy: "u1",
    answeredAt: "2026-11-02T02:04:59.349Z",
    askSnapshot: { mode: "choose", chosenKey: "Graph node" },
  } as unknown as ExpectedOutput["answer"];
  const produced: JoinProducedRow[] = [
    { toType: "entity", toId: OTHER_DECISION, createdAt: t(1) },
    { toType: "entity", toId: DECISION, createdAt: t(2) },
  ];

  it("a decided slot is joined to the decision its answer filed, by id", () => {
    const slot: ExpectedOutput = {
      key: "d4-tasks",
      kind: "decision",
      label: "Tasks model",
      decisionId: DECISION,
      answer,
    };
    const { outputs, pendingExpected } = joinSessionOutputs({
      ...empty,
      produced,
      expectedOutputs: [slot],
    });
    expect(pendingExpected).toEqual([]);
    const joined = outputs.find((o) => o.expected);
    expect(joined?.id).toBe(`entity:${DECISION}`);
    expect(joined?.expected).toMatchObject({ key: "d4-tasks" });
    expect(joined?.source).toContain("expected");
  });

  it("an OPEN ask on a decision (no answer yet) stays pending", () => {
    const slot: ExpectedOutput = {
      key: "d4-tasks",
      kind: "decision",
      label: "Tasks model",
      owner: "human",
      decisionId: DECISION,
    };
    const { outputs, pendingExpected } = joinSessionOutputs({
      ...empty,
      produced,
      expectedOutputs: [slot],
    });
    expect(pendingExpected.map((e) => e.key)).toEqual(["d4-tasks"]);
    expect(outputs.some((o) => o.expected)).toBe(false);
  });
});
