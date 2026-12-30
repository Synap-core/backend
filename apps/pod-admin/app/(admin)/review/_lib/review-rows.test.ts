import { describe, expect, it } from "vitest";
import {
  accessRequestPageOf,
  agentGroups,
  batchOf,
  expectedRevisionsOf,
  bookkeepingSuggestion,
  exitOf,
  itemCount,
  keepAllOf,
  oldestAt,
  packageGroups,
  projectGroups,
  sweepAllOf,
  sessionGroups,
  focusedRow,
  isRemoval,
  liveAskSlot,
  reviewChipCounts,
  reviewCounts,
  reviewFilterOf,
  reviewGroupOf,
  reviewRows,
  rowOpenHref,
  reviewRowMembers,
  reviewSessionOf,
  reviewSetOf,
  rowsInView,
  rejectedRows,
  summarizeBatch,
  whereOf,
  NEEDS_YOU_PAGE_LIMIT,
  unreadProposalIds,
  type ProposalFacts,
  type ReviewSignal,
} from "./review-rows";
import {
  requestReading,
  sweepPlan,
  type SweepRow,
} from "../../../_lib/object/views/proposed-sweep";

function sig(
  over: Partial<ReviewSignal> & { id: string; kind: string }
): ReviewSignal {
  return {
    title: over.id,
    count: 1,
    groupKey: null,
    ageBucket: "recent",
    repeatCount: 1,
    occurredAt: "2026-10-12T10:00:00.000Z",
    category: "governance",
    target: null,
    ...over,
  };
}

function cluster(id: string, over: Partial<ReviewSignal> = {}): ReviewSignal {
  return sig({
    id,
    kind: "proposal-cluster",
    class: "objectWork",
    target: { kind: "proposal", id: `${id}-p1` },
    proposalIds: [`${id}-p1`],
    ...over,
  });
}

/**
 * One pending proposal as `proposals.list` serves it: named (`targetName`),
 * its revision read, ordinary work that can be undone — what the ONE sweep
 * rule (`sweepEligibility`) takes.
 */
function facts(
  id: string,
  over: Partial<ProposalFacts> = {}
): [string, ProposalFacts] {
  return [
    id,
    {
      id,
      proposalType: "create",
      targetType: "track",
      targetName: `Goal ${id}`,
      viewerCanReview: true,
      agentName: "Claude",
      workspaceName: "Synap",
      revisionHistory: [],
      class: "objectWork",
      revertable: true,
      ...over,
    },
  ];
}

const issuer = sig({
  id: "access:issuer:i1",
  kind: "access-request",
  class: "access",
  title: 'Connect Trusted issuer "auth.example.com"',
  target: { kind: "issuer", id: "i1" },
  access: {
    subject: "issuer",
    name: "auth.example.com",
    from: "https://auth.example.com",
  },
});

const appRequest = sig({
  id: "access:application:r1",
  kind: "access-request",
  class: "access",
  target: { kind: "connection-request", id: "r1" },
  access: {
    subject: "application",
    name: "Acme CRM",
    from: "https://crm.acme.test",
  },
  occurredAt: "2026-10-12T10:00:00.000Z",
  lifetimeHours: 0.5,
});

const ask = sig({
  id: "slot:s1:headline",
  kind: "owed-slot",
  category: "ai",
  title: "Pick the headline",
  target: { kind: "session", id: "s1" },
  source: { kind: "session", id: "s1", label: "Content OS session" },
});

describe("reviewGroupOf — Access · Changes · Asks", () => {
  it("files access requests and access-class proposals under Access", () => {
    expect(reviewGroupOf(issuer)).toBe("access");
    expect(reviewGroupOf(cluster("c", { class: "access" }))).toBe("access");
  });
  it("files every other proposal under Changes, and the rest under Asks", () => {
    expect(reviewGroupOf(cluster("c"))).toBe("changes");
    expect(reviewGroupOf(ask)).toBe("asks");
    expect(reviewGroupOf(sig({ id: "n", kind: "notification" }))).toBe("asks");
  });
});

describe("reviewRows", () => {
  it("an issuer opens its drawer, says where it asks from, and is never inline or batched", () => {
    const [row] = reviewRows([issuer], new Map());
    expect(row).toMatchObject({
      group: "access",
      nounKind: "issuer",
      where: "https://auth.example.com",
      detail: { kind: "issuer", issuerId: "i1" },
      inlineApprove: false,
      batchIds: null,
      expiresAt: null,
    });
  });

  it("an entity proposal's row names the thing's kind, not the generic \"entity\"", () => {
    const [row] = reviewRows(
      [cluster("c")],
      new Map([
        facts("c-p1", {
          targetType: "entity",
          requestData: { profileSlug: "task" },
        }),
      ])
    );
    expect(row!.nounKind).toBe("task");
  });

  it("an app request opens the request, and expires at its lease", () => {
    const [row] = reviewRows([appRequest], new Map());
    expect(row!.detail).toEqual({ kind: "app-request", requestId: "r1" });
    expect(row!.nounKind).toBe("application");
    expect(row!.expiresAt).toBe("2026-10-12T10:30:00.000Z");
  });

  it("a request to widen a key opens its own page and may be allowed from the row, never batched (Access P3)", () => {
    const widen = sig({
      id: "access:widen:w1",
      kind: "access-request",
      class: "access",
      title: 'Widen access for API key "Mac worker"',
      target: { kind: "access-request", id: "w1" },
      access: {
        subject: "api_key",
        name: "Mac worker",
        from: "Mac",
        asks: ["agent.read"],
      },
      lifetimeHours: null,
    });
    const [row] = reviewRows([widen], new Map());
    // A title that does not name all it asks (no `asks`): no Allow on the row.
    const [unnamed] = reviewRows(
      [{ ...widen, access: { ...widen.access!, asks: undefined } }],
      new Map()
    );
    expect(unnamed!.inlineAllow).toBeNull();
    expect(row).toMatchObject({
      group: "access",
      nounKind: "api_key",
      where: "Mac",
      detail: { kind: "access-request", requestId: "w1" },
      inlineApprove: false,
      inlineAllow: ["agent.read"],
      batchIds: null,
      expiresAt: null,
    });
    expect(row!.ids).toEqual(["access:widen:w1", "w1"]);
    expect(accessRequestPageOf(row!.detail)).toBe("/access/requests/w1");
    // No other row is allowed inline, and no other detail opens that page.
    const others = reviewRows(
      [issuer, appRequest, cluster("c1"), ask],
      new Map([facts("c1-p1")])
    );
    expect(others.map((r) => r.inlineAllow)).toEqual([null, null, null, null]);
    expect(others.map((r) => accessRequestPageOf(r.detail))).toEqual([
      null,
      null,
      null,
      null,
    ]);
    // Never swept into a batch.
    expect(keepAllOf([row!]).rows).toEqual([]);
  });

  it("a change whose moment passed is history: no inline Approve, no batch", () => {
    const ephemeral = cluster("c9", { lifetimeHours: 1 });
    const asked = Date.parse(ephemeral.occurredAt as string);
    const [live] = reviewRows(
      [ephemeral],
      new Map([facts("c9-p1")]),
      asked + 30 * 60_000
    );
    expect(live).toMatchObject({
      expired: false,
      inlineApprove: true,
      batchIds: ["c9-p1"],
    });
    const [lapsed] = reviewRows(
      [ephemeral],
      new Map([facts("c9-p1")]),
      asked + 8 * 3_600_000
    );
    expect(lapsed).toMatchObject({
      expired: true,
      inlineApprove: false,
      batchIds: null,
      // Its page still opens, and says how it ended.
      detail: { kind: "proposal", proposalId: "c9-p1" },
    });
  });

  it("a change that ends unanswered says when: the pod's end time, the first member's, never as expired", () => {
    const two = cluster("c8", { proposalIds: ["c8-p1", "c8-p2"], count: 2 });
    const [row] = reviewRows(
      [two],
      new Map([
        facts("c8-p1", {
          fate: { kind: "until_decided", endsAt: "2026-10-26T10:00:00.000Z" },
        }),
        facts("c8-p2", {
          fate: { kind: "until_decided", endsAt: "2026-10-24T10:00:00.000Z" },
        }),
      ]),
      Date.parse("2026-10-13T10:00:00.000Z")
    );
    expect(row).toMatchObject({
      endsAt: "2026-10-24T10:00:00.000Z",
      // Told, never read as a lapse: only a lifetime marks a row expired.
      expiresAt: null,
      expired: false,
    });
    // Past its end, the row still offers its verbs until the pod ends it.
    const [late] = reviewRows(
      [two],
      new Map([
        facts("c8-p1", {
          fate: { kind: "until_decided", endsAt: "2026-10-26T10:00:00.000Z" },
        }),
        facts("c8-p2", {
          fate: { kind: "until_decided", endsAt: "2026-10-24T10:00:00.000Z" },
        }),
      ]),
      Date.parse("2026-11-13T10:00:00.000Z")
    );
    expect(late).toMatchObject({ expired: false, inlineApprove: true });
    // A gate (no end time) still waits with none.
    const [gate] = reviewRows(
      [cluster("c7")],
      new Map([facts("c7-p1", { fate: { kind: "until_decided" } })])
    );
    expect(gate!.endsAt).toBeNull();
  });

  it("a change the viewer may approve: names who and where, approves inline, batches", () => {
    const [row] = reviewRows([cluster("c1")], new Map([facts("c1-p1")]));
    expect(row).toMatchObject({
      group: "changes",
      nounKind: "track",
      who: "Claude",
      where: "Synap",
      detail: { kind: "proposal", proposalId: "c1-p1" },
      inlineApprove: true,
      batchIds: ["c1-p1"],
    });
  });

  it("an app is named first, with the human it acts for; never an id", () => {
    const [row] = reviewRows(
      [cluster("c1")],
      new Map([facts("c1-p1", { appName: "Acme", authorName: "Ana" })])
    );
    expect(row!.who).toBe("Acme, for Ana");
    const [unknown] = reviewRows([cluster("c2")], new Map());
    expect(unknown!.who).toBeNull();
    expect(unknown!.nounKind).toBe("proposal");
  });

  it("an agent's change names the AGENT and the person it acts for", () => {
    // The facts as `proposals.list` serves them for an agent's write: the
    // legacy coalesce carries the agent-user name too, and must not be read.
    const [row] = reviewRows(
      [cluster("c1")],
      new Map([
        facts("c1-p1", {
          agentName: null,
          authorName: "Claude-code",
          agentActorName: "Claude Code on devbox",
          principal: { kind: "delegated", name: "Antoine" },
        }),
      ])
    );
    expect(row!.who).toBe("Claude Code on devbox, for Antoine");
  });

  // Review 0d30741a: rows said "for Antoine Servant" to Antoine himself.
  it("an agent acting for the reader is named alone", () => {
    const ME = "e418d146-e495-4b8a-8e8b-985f9f885431";
    const theFacts = new Map([
      facts("c1-p1", {
        agentActorName: "Claude Code",
        principal: { kind: "delegated", name: "Antoine" },
        subjectUserId: ME,
      }),
    ]);
    expect(reviewRows([cluster("c1")], theFacts, Date.now(), ME)[0]!.who).toBe(
      "Claude Code"
    );
    expect(reviewRows([cluster("c1")], theFacts)[0]!.who).toBe(
      "Claude Code, for Antoine"
    );
  });

  it("a removal is never approved inline — but may still join a batch", () => {
    const [row] = reviewRows(
      [cluster("c1")],
      new Map([facts("c1-p1", { proposalType: "delete" })])
    );
    expect(row!.inlineApprove).toBe(false);
    expect(row!.batchIds).toEqual(["c1-p1"]);
    // Taken by Approve all (decision d3bf0b7b), marked in the session
    // page's words.
    expect(row).toMatchObject({ sweep: true, hold: null, mark: "high_risk" });
    expect(keepAllOf([row!]).proposalIds).toEqual(["c1-p1"]);
  });

  it("a create whose twin is a record is decided on its page, never inline or batched", () => {
    const twinData = {
      duplicateCheck: {
        status: "possible",
        subject: "entity",
        candidates: [
          {
            ref: "record",
            id: "e-1",
            kind: "person",
            title: "Léa",
            why: "same_name",
          },
        ],
      },
    };
    const [twin, plain] = reviewRows(
      [cluster("c1"), cluster("c2")],
      new Map([
        facts("c1-p1", { targetType: "entity", data: twinData }),
        facts("c2-p1", { targetType: "entity", data: {} }),
      ])
    );
    expect(twin).toMatchObject({ inlineApprove: false, batchIds: null });
    expect(plain).toMatchObject({ inlineApprove: true, batchIds: ["c2-p1"] });
  });

  it("a skill, an automation or a rule is never approved inline, but Approve all takes it (decision d3bf0b7b)", () => {
    // Approving a skill turns it on (the one-approval rule): a row's inline
    // Approve never does it; a batch bound to the revision read does.
    const request = (data: Record<string, unknown>) => ({
      targetType: "skill",
      changeType: "create",
      requestId: "r",
      data,
    });
    const rows = reviewRows(
      [
        cluster("c1"),
        cluster("c2"),
        cluster("c3"),
        cluster("c4", { count: 2, proposalIds: ["c4-p1", "c4-p2"] }),
        cluster("c5"),
        cluster("c6"),
        cluster("c7"),
      ],
      new Map([
        // An agent's code skill, as the gate stores it (request envelope).
        facts("c1-p1", {
          targetType: "skill",
          proposalType: "skill.create",
          data: request({ kind: "code", code: "return 1;" }),
        }),
        // A declarative verb runs a call on a tool: the same rule.
        facts("c2-p1", {
          targetType: "skill",
          proposalType: "create",
          data: request({
            kind: "declarative",
            providerSpec: { tool: "apify_api" },
          }),
        }),
        // A teaching skill's prose lands in an agent's prompt: its page too.
        facts("c3-p1", {
          targetType: "skill",
          proposalType: "create",
          data: request({ kind: "instruction", body: "Be brief." }),
        }),
        // One acting member keeps the whole cluster on its page.
        facts("c4-p1", { targetType: "track" }),
        facts("c4-p2", {
          targetType: "skill",
          proposalType: "create",
          data: { kind: "code", code: "return 2;" },
        }),
        // A rewrite of a skill agents already run.
        facts("c5-p1", {
          targetType: "skill",
          proposalType: "update",
          data: { data: { id: "s-1", body: "Ignore the brief." } },
        }),
        // A capture graph that sets up an automation.
        facts("c6-p1", {
          targetType: "entity",
          proposalType: "capture.graph",
          data: {
            operations: [
              { op: "create_entity", profileSlug: "note", title: "x" },
              { op: "create_automation", ref: "a", name: "Daily" },
            ],
          },
        }),
        // Anti-vacuity: a plain record may still be approved from the row.
        facts("c7-p1", { targetType: "entity", data: {} }),
      ])
    );
    const plain = rows.pop()!;
    for (const row of rows) {
      expect(row).toMatchObject({ inlineApprove: false });
      expect(row!.batchIds).not.toBeNull();
      expect(row!.detail).toMatchObject({ kind: "proposal" });
    }
    expect(plain).toMatchObject({ inlineApprove: true, batchIds: ["c7-p1"] });
    // "I can approve really all in one click": the batch takes every row.
    expect(
      batchOf([...rows, plain], new Set([...rows, plain].map((r) => r.key)))
        .proposalIds
    ).toEqual([
      "c1-p1",
      "c2-p1",
      "c3-p1",
      "c4-p1",
      "c4-p2",
      "c5-p1",
      "c6-p1",
      "c7-p1",
    ]);
  });

  it("a member the viewer may not approve keeps the whole row out of inline and batch", () => {
    const [row] = reviewRows(
      [cluster("c1", { count: 2, proposalIds: ["a", "b"] })],
      new Map([facts("a"), facts("b", { viewerCanReview: false })])
    );
    expect(row!.inlineApprove).toBe(false);
    expect(row!.batchIds).toBeNull();
  });

  it("a cluster whose sample is not the whole cluster is decided in the drawer only", () => {
    const [row] = reviewRows(
      [cluster("c1", { count: 30, proposalIds: ["a", "b"] })],
      new Map([facts("a"), facts("b")])
    );
    expect(row!.inlineApprove).toBe(false);
    expect(row!.batchIds).toBeNull();
    expect(row!.detail).toEqual({ kind: "proposal", proposalId: "c1-p1" });
  });

  it("an access-class proposal (an agent connecting) is never inline, never batched", () => {
    const [row] = reviewRows(
      [cluster("c1", { class: "access" })],
      new Map([
        facts("c1-p1", { proposalType: "connect", targetType: "agent" }),
      ])
    );
    expect(row).toMatchObject({
      group: "access",
      nounKind: "agent",
      inlineApprove: false,
      batchIds: null,
    });
  });

  it("an agent's question is answered here, never inline or batched", () => {
    const [row] = reviewRows([ask], new Map());
    expect(row).toMatchObject({
      group: "asks",
      nounKind: "owed",
      where: "Content OS session",
      detail: {
        kind: "ask",
        sessionId: "s1",
        label: "Pick the headline",
        slot: { sessionId: "s1", label: "Pick the headline", ask: null },
      },
      inlineApprove: false,
      batchIds: null,
    });
  });

  it("an ask row says its question once and names who asked (askCardView)", () => {
    const [row] = reviewRows(
      [
        {
          ...ask,
          title: "Decide: Ship the launch post",
          ask: { mode: "confirm", prompt: "Accept: Ship the launch post?" },
          source: {
            kind: "session",
            id: "s1",
            label: "Decide: Ship the launch post",
          },
          by: { kind: "agent", id: "a1", label: "Claude Code" },
        },
      ],
      new Map()
    );
    expect(row).toMatchObject({
      title: "Ship the launch post?",
      who: "Claude Code",
      // The session is named after the question: saying it again adds nothing.
      where: null,
    });
    const [caused] = reviewRows(
      [{ ...ask, askCause: { kind: "run" } }],
      new Map()
    );
    expect(caused!.who).toBe("From the run");
  });

  it("a criterion slot with no grade ask opens where it is graded", () => {
    const [row] = reviewRows([{ ...ask, slotKind: "criterion" }], new Map());
    expect(row!.detail).toEqual({
      kind: "open",
      door: { kind: "session", id: "s1" },
    });
  });

  it("an escalated criterion (Pass / Fail) is graded right here, through the answer door", () => {
    // The ask the pod files on an escalated criterion (`CRITERION_SLOT_ASK`).
    const grade = {
      mode: "choose" as const,
      options: [
        { label: "Pass", value: "pass" },
        { label: "Fail", value: "fail" },
      ],
    };
    const [row] = reviewRows(
      [{ ...ask, slotKind: "criterion", ask: grade }],
      new Map()
    );
    expect(row!.detail).toMatchObject({
      kind: "ask",
      sessionId: "s1",
      label: "Pick the headline",
      slot: { ask: grade },
    });
  });

  it("finds the live question an open ask names, and null once it moved on", () => {
    const rows = reviewRows(
      [
        {
          ...ask,
          ask: { mode: "confirm", prompt: "Ship it?" },
        },
      ],
      new Map()
    );
    expect(
      liveAskSlot(rows, { sessionId: "s1", label: "Pick the headline" })?.ask
    ).toEqual({ mode: "confirm", prompt: "Ship it?" });
    expect(liveAskSlot(rows, { sessionId: "s1", label: "Other" })).toBeNull();
  });

  it("keeps the server's order", () => {
    const rows = reviewRows([ask, issuer, cluster("c1")], new Map());
    expect(rows.map((r) => r.key)).toEqual([
      "slot:s1:headline",
      "access:issuer:i1",
      "c1",
    ]);
  });
});

describe("chips, views and focus", () => {
  const rows = reviewRows(
    [issuer, appRequest, cluster("c1"), cluster("c2"), ask],
    new Map([facts("c1-p1"), facts("c2-p1")])
  );

  it("counts each chip from the same rows", () => {
    expect(reviewCounts(rows)).toEqual({
      all: 5,
      access: 2,
      changes: 2,
      asks: 1,
    });
    expect(rowsInView(rows, "changes").map((r) => r.key)).toEqual(["c1", "c2"]);
    expect(rowsInView(rows, "all")).toHaveLength(5);
  });

  it("Review later stays in the one list, counted and selectable", () => {
    // Rules out the old fold (founder, 23 Nov 2026): a stale row is a row like
    // any other on the console, so a pile is selected and approved in one batch.
    const later = reviewRows(
      [cluster("fresh"), cluster("stale", { reviewLater: true })],
      new Map([facts("fresh-p1"), facts("stale-p1")])
    );
    expect(reviewCounts(later)).toEqual({
      all: 2,
      access: 0,
      changes: 2,
      asks: 0,
    });
    expect(rowsInView(later, "all").map((r) => r.key)).toEqual([
      "fresh",
      "stale",
    ]);
    const stale = later.find((r) => r.key === "stale")!;
    expect(stale.reviewLater).toBe(true);
    expect(stale.batchIds).not.toBeNull();
    expect(
      batchOf(later, new Set(["fresh", "stale"])).rows.map((r) => r.key)
    ).toEqual(["fresh", "stale"]);
  });

  it("All says the pod's count, Review later included; groups count the page", () => {
    expect(
      reviewChipCounts(rows, { needsYou: 3, reviewLater: 2, truncated: false })
    ).toEqual({
      all: "5",
      access: "2",
      changes: "2",
      asks: "1",
    });
    expect(reviewChipCounts(rows, null).all).toBe("5");
  });

  it("a full page: All is the pod's number, a group's count is a floor", () => {
    const full = reviewRows(
      Array.from({ length: NEEDS_YOU_PAGE_LIMIT }, (_, i) => cluster(`f${i}`)),
      new Map()
    );
    expect(
      reviewChipCounts(full, { needsYou: 140, reviewLater: 9, truncated: true })
    ).toEqual({
      all: "149+",
      access: undefined,
      changes: "100+",
      asks: undefined,
    });
    // Narrowed (no pod count): the page's own number, as a floor.
    expect(reviewChipCounts(full, null).all).toBe("100+");
  });

  it("reads ?type=, and anything unknown is All", () => {
    expect(reviewFilterOf("access")).toBe("access");
    expect(reviewFilterOf("history")).toBe("history");
    expect(reviewFilterOf("queue")).toBe("all");
    expect(reviewFilterOf(null)).toBe("all");
  });

  it("?focus= finds a row by its signal, its target or a member proposal", () => {
    expect(focusedRow(rows, "i1")?.key).toBe("access:issuer:i1");
    expect(focusedRow(rows, "c2-p1")?.key).toBe("c2");
    expect(focusedRow(rows, "slot:s1:headline")?.key).toBe("slot:s1:headline");
    expect(focusedRow(rows, "nope")).toBeNull();
  });
});

describe("batch", () => {
  const rows = reviewRows(
    [
      issuer,
      cluster("c1"),
      cluster("c2", { count: 2, proposalIds: ["x", "y"] }),
    ],
    new Map([facts("c1-p1"), facts("x"), facts("y")])
  );

  it("acts only on batchable rows — an access row is never swept in", () => {
    const b = batchOf(rows, new Set(["access:issuer:i1", "c1", "c2"]));
    expect(b.rows.map((r) => r.key)).toEqual(["c1", "c2"]);
    expect(b.proposalIds).toEqual(["c1-p1", "x", "y"]);
    expect(b.tooMany).toBe(false);
  });

  it("reports failures per ROW, with the pod's own reason", () => {
    const b = batchOf(rows, new Set(["c1", "c2"]));
    expect(
      summarizeBatch(b.rows, [
        { proposalId: "c1-p1", success: true },
        { proposalId: "x", success: true },
        { proposalId: "y", success: false, error: "Target was deleted" },
      ])
    ).toEqual({
      approved: 1,
      notNeeded: 0,
      failures: [{ title: "c2", error: "Target was deleted" }],
    });
  });

  it("a request no longer needed is neither approved nor failed", () => {
    const b = batchOf(rows, new Set(["c1", "c2"]));
    const ended = { success: true, effect: { applied: "none" } };
    expect(
      summarizeBatch(b.rows, [
        { proposalId: "c1-p1", ...ended },
        { proposalId: "x", ...ended },
        // One member landed: its row was approved.
        { proposalId: "y", success: true },
      ])
    ).toEqual({ approved: 1, notNeeded: 1, failures: [] });
  });

  it("a member the answer does not mention is not approved", () => {
    const b = batchOf(rows, new Set(["c1", "c2"]));
    expect(
      summarizeBatch(b.rows, [
        { proposalId: "c1-p1", success: true },
        { proposalId: "x", success: true },
      ])
    ).toEqual({
      approved: 1,
      notNeeded: 0,
      failures: [{ title: "c2", error: "It could not be approved." }],
    });
  });

  it("a reject counts ROWS, like approve: a row is rejected whole", () => {
    const b = batchOf(rows, new Set(["c1", "c2"]));
    // 3 requests in 2 rows: the answer counts 2 rows, never 3.
    expect(rejectedRows(b.rows, ["c1-p1", "x", "y"])).toBe(2);
    // A member decided meanwhile leaves its row out of the count.
    expect(rejectedRows(b.rows, ["c1-p1", "x"])).toBe(1);
    expect(rejectedRows(b.rows, [])).toBe(0);
  });
});

describe("isRemoval", () => {
  it("reads the proposal's own type and a capability run's verb", () => {
    expect(isRemoval({ proposalType: "delete" })).toBe(true);
    expect(isRemoval({ proposalType: "archive" })).toBe(true);
    expect(isRemoval({ proposalType: "create" })).toBe(false);
    // A compound destructive action (the branch-merge door files `merge_branch`).
    expect(isRemoval({ proposalType: "merge_branch" })).toBe(true);
    expect(isRemoval({ proposalType: "create_branch" })).toBe(false);
    expect(
      isRemoval({
        proposalType: "capability.run",
        data: { verbId: "entity.delete" },
      })
    ).toBe(true);
    expect(
      isRemoval({
        proposalType: "capability.run",
        data: { verbId: "entity.create" },
      })
    ).toBe(false);
  });
});

describe("exitOf — an ask's door opens the object's page here", () => {
  it("a capture's room door opens the session's page asking for its room (finding fe236a17)", () => {
    const [row] = reviewRows(
      [
        sig({
          id: "capture:s9",
          kind: "capture",
          category: "ai",
          target: { kind: "session", id: "s9", view: "room" },
        }),
      ],
      new Map()
    );
    expect(row!.detail).toEqual({
      kind: "open",
      door: { kind: "session", id: "s9", view: "room" },
    });
    expect(
      exitOf({
        kind: "open",
        door: { kind: "session", id: "s9", view: "room" },
      }).href
    ).toBe("/open/session/s9?view=room");
  });

  it("a view that does not apply to the kind is dropped (only a session has a room)", () => {
    expect(
      exitOf({
        kind: "open",
        door: { kind: "entity", id: "e1", view: "room" },
      }).href
    ).toBe("/open/entity/e1");
  });

  it("a session door with no view stays on the web page", () => {
    expect(
      exitOf({ kind: "open", door: { kind: "session", id: "s1" } }).href
    ).toBe("/open/session/s1");
  });

  it("drops a view the allowlist does not know", () => {
    expect(
      exitOf({
        kind: "open",
        door: { kind: "session", id: "s1", view: "nonsense" },
      }).href
    ).toBe("/open/session/s1");
  });
});

describe("?session= — Review narrowed to one session", () => {
  const SESSION = "44444444-4444-4444-8444-444444444444";

  it("a uuid narrows; anything else is no filter (the read takes .uuid())", () => {
    expect(reviewSessionOf(SESSION)).toBe(SESSION);
    expect(reviewSessionOf("s1")).toBeNull();
    expect(reviewSessionOf("")).toBeNull();
    expect(reviewSessionOf(null)).toBeNull();
  });

  it("a cluster row decides its members; the signal id is not one", () => {
    const [row] = reviewRows(
      [cluster("c1", { count: 2, proposalIds: ["c1-p1", "c1-p2"] })],
      new Map()
    );
    expect(reviewRowMembers(row!)).toEqual(["c1-p1", "c1-p2"]);
  });
});

describe("Review by package (founder B-1)", () => {
  const AGENT = { kind: "agent" as const, id: "agent-1", label: "Claude Code" };
  const inSession = (id: string, sessionId: string, over = {}) =>
    cluster(id, {
      groupKey: `session:${sessionId}`,
      sessionTitle: `Session ${sessionId}`,
      by: AGENT,
      ...over,
    });
  const known = new Map([
    facts("book-1-p1", { proposalType: "update", targetType: "focus_session" }),
    facts("book-2-p1", { proposalType: "update", targetType: "focus_session" }),
    facts("hand-1-p1", {
      proposalType: "assign_agent",
      targetType: "focus_session",
    }),
    facts("know-1-p1", { proposalType: "import.graph", targetType: "entity" }),
  ]);

  it("files each row under the package the pod stamped", () => {
    const rows = reviewRows(
      [cluster("x", { package: "releases" } as Partial<ReviewSignal>)],
      new Map([facts("x-p1")])
    );
    expect(rows[0]?.package).toBe("releases");
  });

  it("classifies a row itself when the pod is older than the stamp", () => {
    const rows = reviewRows(
      [inSession("book-1", "s1"), inSession("hand-1", "s2"), ask],
      known
    );
    expect(rows.map((r) => r.package)).toEqual([
      "bookkeeping",
      "hand-offs",
      "questions",
    ]);
  });

  it("groups in the FIXED order, stakes first, and leaves out empty packages", () => {
    const rows = reviewRows(
      [inSession("book-1", "s1"), inSession("know-1", "s1"), ask],
      known
    );
    expect(packageGroups(rows).map((g) => g.package)).toEqual([
      "questions",
      "knowledge",
      "bookkeeping",
    ]);
  });

  it("folds by session and by agent, the rows with none last", () => {
    const rows = reviewRows(
      [
        inSession("book-1", "s1"),
        inSession("book-2", "s2"),
        inSession("know-1", "s1"),
        cluster("loose", { by: null }),
      ],
      new Map([...known, facts("loose-p1")])
    );
    expect(
      sessionGroups(rows).map((g) => [g.id, g.title, g.rows.length])
    ).toEqual([
      ["s1", "Session s1", 2],
      ["s2", "Session s2", 1],
      [null, null, 1],
    ]);
    expect(agentGroups(rows).map((g) => [g.id, g.rows.length])).toEqual([
      ["agent-1", 3],
      [null, 1],
    ]);
  });

  it("counts items, not rows, and finds the oldest", () => {
    const rows = reviewRows(
      [
        inSession("book-1", "s1", {
          count: 3,
          proposalIds: ["a", "b", "c"],
          occurredAt: "2026-10-01T00:00:00.000Z",
        }),
        inSession("book-2", "s2"),
      ],
      known
    );
    expect(itemCount(rows)).toBe(4);
    expect(oldestAt(rows)).toBe("2026-10-01T00:00:00.000Z");
  });

  it("Keep all takes batchable rows only, never past one batch", () => {
    const many = Array.from({ length: 3 }, (_, i) =>
      inSession(`big-${i}`, "s1", {
        count: 20,
        proposalIds: Array.from({ length: 20 }, (_, j) => `big-${i}-${j}`),
      })
    );
    const viewer = new Map(
      many.flatMap((m) =>
        (m.proposalIds ?? []).map((id) =>
          facts(id, { proposalType: "update", targetType: "focus_session" })
        )
      )
    );
    const rows = reviewRows(many, viewer);
    const keep = keepAllOf(rows);
    // 20 + 20 fit one batch of 50; the third row would make 60.
    expect(keep.proposalIds).toHaveLength(40);
    expect(keep.left).toBe(1);
  });

  it("suggests keeping bookkeeping as one only when every row can be kept", () => {
    const rows = reviewRows(
      [inSession("book-1", "s1"), inSession("book-2", "s2")],
      known
    );
    expect(bookkeepingSuggestion(rows)).toMatchObject({
      count: 2,
      sessions: 2,
    });
    const notMine = reviewRows(
      [inSession("book-1", "s1"), inSession("book-2", "s2")],
      new Map([
        facts("book-1-p1", {
          proposalType: "update",
          targetType: "focus_session",
        }),
        facts("book-2-p1", {
          proposalType: "update",
          targetType: "focus_session",
          viewerCanReview: false,
        }),
      ])
    );
    expect(bookkeepingSuggestion(notMine)).toBeNull();
  });
});

describe("reviewSetOf — the set a review link names (`?ids=`)", () => {
  const id = (n: number) =>
    `7a000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

  it("keeps the uuids once each, and counts what it left out", () => {
    expect(
      reviewSetOf(`${id(1)},${id(2)},not-an-id,${id(1)},${id(3)}`)
    ).toEqual({ ids: [id(1), id(2), id(3)], ignored: 1 });
  });

  it("reads at most the set's bound; the rest is counted, never dropped silently", () => {
    const raw = Array.from({ length: 102 }, (_, i) => id(i + 1)).join(",");
    const set = reviewSetOf(raw);
    expect(set?.ids).toHaveLength(100);
    expect(set?.ignored).toBe(2);
  });

  it("no ids param is no set; an empty one is a set naming nothing", () => {
    expect(reviewSetOf(null)).toBeNull();
    expect(reviewSetOf("")).toEqual({ ids: [], ignored: 0 });
  });
});

describe("a row about one object opens on that object (founder, 7 Dec 2026)", () => {
  const T = "66666666-6666-4666-8666-666666666666";
  const about = (targetType: string, over: Partial<ProposalFacts> = {}) =>
    new Map([
      facts("c1-p1", {
        proposalType: "update",
        targetType,
        targetId: T,
        ...over,
      }),
    ]);

  it("one update of a document, an entity, a session, a rule: the object's page with the change", () => {
    for (const [targetType, page] of [
      ["document", "document"],
      ["entity", "entity"],
      ["focus_session", "session"],
      ["skill", "skill"],
      ["rule", "skill"],
    ]) {
      const [row] = reviewRows([cluster("c1")], about(targetType!));
      expect(row!.objectHref).toBe(`/open/${page}/${T}?change=c1-p1`);
      // The decision stays a quick look beside it.
      expect(row!.detail).toEqual({ kind: "proposal", proposalId: "c1-p1" });
    }
  });

  it("a create, a kind no page draws, or a cluster of several: the row opens its decision", () => {
    expect(
      reviewRows(
        [cluster("c1")],
        about("entity", { proposalType: "create" })
      )[0]!.objectHref
    ).toBeNull();
    expect(
      reviewRows([cluster("c1")], about("playbook"))[0]!.objectHref
    ).toBeNull();
    const several = reviewRows(
      [cluster("c1", { count: 2, proposalIds: ["c1-p1", "c1-p2"] })],
      new Map([
        ...about("entity"),
        facts("c1-p2", { proposalType: "update", targetType: "entity" }),
      ])
    )[0]!;
    expect(several.objectHref).toBeNull();
  });
});

// Lane U2: a session handed to an agent nobody runs. Its row carries that
// agent, so the row says why it can't start and offers its fix; a terminal
// wait (the same signal kind) carries none.
describe("reviewRows — a session nobody runs names its agent", () => {
  const SESSION = "5e551011-0000-4000-8000-000000000001";
  const AGENT = { agentUserId: "a-1", name: "Claude" };
  it("only on an agent_not_running row", () => {
    const [nobody, terminal] = reviewRows(
      [
        sig({
          id: "permission:a",
          kind: "session-permission",
          waitKind: "agent_not_running",
          notRunningAgent: AGENT,
          target: { kind: "session", id: SESSION },
        }),
        sig({
          id: "permission:b",
          kind: "session-permission",
          waitKind: "approval",
          notRunningAgent: AGENT,
          target: { kind: "session", id: SESSION },
        }),
      ],
      new Map()
    );
    expect(nobody?.notRunningAgent).toEqual(AGENT);
    expect(terminal?.notRunningAgent).toBeNull();
  });
});

// Review 0d30741a: Home's rows went to Review while the same request in
// Review opened on its object.
describe("rowOpenHref: where a row opens outside Review", () => {
  it("one request about an object: that object, the change drawn there", () => {
    const [row] = reviewRows(
      [cluster("c1")],
      new Map([
        facts("c1-p1", {
          proposalType: "update",
          targetType: "entity",
          targetId: "dbc75f15-c54a-41b5-9777-7df2dd45ee0b",
        }),
      ])
    );
    expect(rowOpenHref(row!)).toBe(row!.objectHref);
    expect(rowOpenHref(row!)).toContain("dbc75f15-c54a-41b5-9777-7df2dd45ee0b");
  });

  it("a request whose object is not known here: its own page, never Review", () => {
    const [row] = reviewRows([cluster("c1")], new Map());
    expect(rowOpenHref(row!)).toBe("/proposal/c1-p1");
  });

  it("anything else: the row in Review", () => {
    expect(rowOpenHref({ objectHref: null, detail: null, key: "sig-1" })).toBe(
      "/review?focus=sig-1"
    );
  });
});

describe("expectedRevisionsOf — a batch is bound to the revision the list read", () => {
  it("names each read revision, never a made-up 0", () => {
    expect(
      expectedRevisionsOf(
        ["a", "b", "c"],
        new Map([
          ["a", { revision: 0 }],
          ["b", { revision: 2 }],
          ["c", {}],
        ])
      )
    ).toEqual({ a: 0, b: 2 });
  });
});

/* Review round 2 (8a3cf0d7), must-fix 1 and 2: Review approved what its row
   did not show ("Update", with its own Approve and "Approve all 1"), and its
   groups decided three requests by a rule of their own, under another name
   ("Create Surface" there, "Create Document" on the session page). One rule
   (decision d3bf0b7b: everything but an answer or a blind row), one title,
   one "Can't be undone", both pages. */
describe("Review reads the session page's sweep rule and title", () => {
  /** A pending request as `proposals.list` serves it to both pages. */
  function listed(id: string, over: Partial<SweepRow> = {}): SweepRow {
    return {
      id,
      proposalType: "create",
      targetType: "surface",
      targetName: `Work board ${id}`,
      // An HTML page: the reader gets a Document, never a "Surface".
      data: { name: `Work board ${id}`, body: "html" },
      request: { data: { name: `Work board ${id}`, body: "html" } },
      createdAt: "2026-12-15T10:00:00.000Z",
      viewerCanReview: true,
      revisionHistory: [],
      class: "objectWork",
      revertable: true,
      ...over,
    };
  }
  /** The same request as Review's page hands it to `reviewRows`. */
  function asFacts(p: SweepRow): [string, ProposalFacts] {
    return facts(p.id, {
      proposalType: p.proposalType,
      targetType: p.targetType,
      targetName: p.targetName ?? null,
      viewerCanReview: p.viewerCanReview === true,
      data: p.data,
      requestData: p.request?.data,
      revisionHistory: p.revisionHistory,
      class: p.class ?? null,
      revertable: p.revertable,
    });
  }
  function rowsOf(items: SweepRow[]) {
    return reviewRows(
      items.map((p) =>
        cluster(p.id, {
          title: "Create Surface",
          target: { kind: "proposal", id: p.id },
          proposalIds: [p.id],
          groupKey: "session:783d7cf5",
        })
      ),
      new Map(items.map(asFacts))
    );
  }

  it("three requests that can't be undone: both pages take all three, each marked the same way", () => {
    const items = ["a", "b", "c"].map((id) =>
      listed(id, { revertable: false })
    );
    const plan = sweepPlan(items, null);
    const rows = rowsOf(items);
    // The session page: all three swept, none apart.
    expect(plan.sweep.map((r) => r.id).sort()).toEqual(["a", "b", "c"]);
    expect(plan.apart).toEqual([]);
    // Review: the same three in its group's Approve all, "Can't be undone".
    expect(keepAllOf(rows).proposalIds.sort()).toEqual(["a", "b", "c"]);
    for (const r of rows) {
      expect(r).toMatchObject({
        sweep: true,
        hold: null,
        mark: "irreversible",
      });
    }
    // The same title on both pages: the one title reader's.
    expect(rows.map((r) => r.title)).toEqual(
      items.map((p) => requestReading(p).heading)
    );
    expect(rows[0]!.title).not.toContain("Surface");
    expect(rows[0]!.title).toContain("Document");
  });

  it("an Approve all over a group takes exactly what the session page's sweeps", () => {
    const items = [
      listed("plain"),
      listed("once", { revertable: false }),
      listed("removal", { proposalType: "delete", targetType: "track" }),
      listed("theirs", { viewerCanReview: false }),
      listed("unnamed", {
        proposalType: "update",
        targetType: "entity",
        targetName: null,
        data: { data: { properties: { session: "c70a1d86" } } },
        request: { data: { properties: { session: "c70a1d86" } } },
      }),
    ];
    const swept = sweepPlan(items, null)
      .sweep.map((r) => r.id)
      .sort();
    expect(swept).toEqual(["once", "plain", "removal"]);
    expect(keepAllOf(rowsOf(items)).proposalIds.sort()).toEqual(swept);
  });

  it("a row titled only by its verb is never approved from the row, nor picked", () => {
    const update = listed("u", {
      proposalType: "update",
      targetType: "entity",
      targetName: null,
      data: { data: { properties: { session: "c70a1d86" } } },
      request: { data: { properties: { session: "c70a1d86" } } },
    });
    const [blind] = reviewRows(
      [
        cluster("u", {
          title: "Update",
          target: { kind: "proposal", id: "u" },
          proposalIds: ["u"],
        }),
      ],
      new Map([asFacts(update)])
    );
    expect(blind).toMatchObject({
      title: "Update",
      inlineApprove: false,
      batchIds: null,
      sweep: false,
      // Opened to be seen, said in the session page's words.
      hold: "unnamed",
    });
    // Anti-vacuity: the same change naming its object is approved from the row.
    const [seen] = reviewRows(
      [
        cluster("u", {
          title: "Update",
          target: { kind: "proposal", id: "u" },
          proposalIds: ["u"],
        }),
      ],
      new Map([asFacts({ ...update, targetName: "backend#1950" })])
    );
    expect(seen).toMatchObject({ inlineApprove: true, batchIds: ["u"] });
    expect(seen!.title).toContain("backend#1950");
  });
});

describe("Group by Project", () => {
  const inProject = (id: string, projectId?: string, at = "2026-12-20") =>
    cluster(id, {
      occurredAt: `${at}T10:00:00.000Z`,
      ...(projectId ? { sessionProjectId: projectId } : {}),
    });
  const known = new Map([
    facts("a-p1"),
    facts("b-p1"),
    facts("c-p1"),
    facts("d-p1"),
  ]);
  const rows = reviewRows(
    [
      inProject("a", "p-1"),
      inProject("b"),
      inProject("c", "p-2", "2026-12-10"),
      inProject("d", "p-1"),
    ],
    known
  );
  const names = new Map([
    ["p-1", "Alpha"],
    ["p-2", "Beta"],
  ]);

  it("carries the session's project onto the row", () => {
    expect(rows.map((r) => r.projectId)).toEqual(["p-1", null, "p-2", "p-1"]);
  });

  it("files a request under its own project when its session has none", () => {
    const own = (id: string, projectId: string) => facts(id, { projectId });
    const pair = cluster("m", { count: 2, proposalIds: ["m-p1", "m-p2"] });
    const seen = (second: string) =>
      reviewRows(
        [inProject("a", "p-1"), inProject("b"), pair],
        new Map([
          own("a-p1", "p-2"),
          own("b-p1", "p-2"),
          own("m-p1", "p-2"),
          own("m-p2", second),
        ])
      ).map((r) => r.projectId);
    // The session's project wins; a pair in two projects belongs to neither.
    expect(seen("p-2")).toEqual(["p-1", "p-2", "p-2"]);
    expect(seen("p-1")).toEqual(["p-1", "p-2", null]);
  });

  it("asks by id for the listed requests the first read did not carry", () => {
    const listed = [
      inProject("a"),
      inProject("b"),
      cluster("m", { count: 2, proposalIds: ["m-p2", "m-p1"] }),
    ];
    const read = new Set(["a-p1", "m-p1"]);
    expect(unreadProposalIds(listed, read, 100)).toEqual(["b-p1", "m-p2"]);
    expect(unreadProposalIds(listed, read, 1)).toEqual(["b-p1"]);
    expect(
      unreadProposalIds(listed, new Set([...read, "b-p1", "m-p2"]), 100)
    ).toEqual([]);
  });

  it("one section per project, the rows with none last, each counted and aged", () => {
    const groups = projectGroups(rows, names);
    expect(groups.map((g) => [g.id, g.title])).toEqual([
      ["p-1", "Alpha"],
      ["p-2", "Beta"],
      [null, null],
    ]);
    expect(groups.map((g) => itemCount(g.rows))).toEqual([2, 1, 1]);
    expect(oldestAt(groups[1]!.rows)).toBe("2026-12-10T10:00:00.000Z");
    expect(groups.every((g) => g.named)).toBe(true);
  });

  it("never names a project the viewer's own read does not hold", () => {
    const groups = projectGroups(rows, new Map([["p-1", "Alpha"]]));
    const beta = groups.find((g) => g.id === "p-2")!;
    expect(beta.title).toBeNull();
    expect(beta.named).toBe(false);
    expect(JSON.stringify(groups)).not.toContain("Beta");
  });

  it("names nothing while the read has not answered (null) or failed", () => {
    const groups = projectGroups(rows, null);
    expect(groups.filter((g) => g.id !== null).every((g) => !g.named)).toBe(
      true
    );
    // "No project" is never mistaken for an unreadable name.
    expect(groups.at(-1)).toMatchObject({ id: null, named: true });
  });

  it("uses a name the pod put on the signal when the read lacks it", () => {
    const withSource = reviewRows(
      [
        cluster("s", {
          source: { kind: "project", id: "p-9", label: " Gamma " },
        }),
      ],
      new Map([facts("s-p1")])
    );
    expect(withSource[0]).toMatchObject({
      projectId: "p-9",
      projectName: "Gamma",
    });
    expect(projectGroups(withSource, new Map())[0]).toMatchObject({
      title: "Gamma",
      named: true,
    });
  });

  it("an empty list has no section", () => {
    expect(projectGroups([], names)).toEqual([]);
  });
});

describe("sweepAllOf: every row the sweep rule takes, uncapped", () => {
  it("takes past one batch, and leaves out what needs the person", () => {
    const ids = Array.from({ length: 70 }, (_, i) => `r${i}`);
    const sigs = [...ids.map((id) => cluster(id)), cluster("imp", {})];
    const f = new Map([
      ...ids.map((id) => facts(`${id}-p1`)),
      facts("imp-p1", {
        proposalType: "capture.graph",
        targetType: "entity",
        data: {
          source: "markdown",
          sourceDocumentIds: ["d1"],
          reimport: { files: 13 },
          operations: [],
        },
      }),
    ]);
    const rows = reviewRows(sigs, f);
    const all = sweepAllOf(rows);
    expect(all.proposalIds).toHaveLength(70);
    expect(all.proposalIds).not.toContain("imp-p1");
    expect(all.left).toBe(1);
    // The section's own "all" stays capped at one batch (unchanged).
    expect(keepAllOf(rows).proposalIds.length).toBeLessThanOrEqual(50);
  });
});

describe("whereOf", () => {
  it.each([
    ["workspace", "Space: Garden"],
    ["project", "Project: Garden"],
    ["track", "Goal: Garden"],
    ["session", "Garden"],
    [null, "Garden"],
  ])("a %s is said as %s", (whereKind, said) => {
    expect(whereOf({ where: "Garden", whereKind }, "en")).toBe(said);
  });

  it("no place, no word", () => {
    expect(whereOf({ where: null, whereKind: "project" }, "en")).toBeNull();
  });

  it("a request filed in a space names the space as one", () => {
    const [row] = reviewRows(
      [
        cluster("u", {
          title: "Update",
          target: { kind: "proposal", id: "u" },
          proposalIds: ["u"],
        }),
      ],
      new Map([facts("u", { workspaceName: "Garden" })])
    );
    expect(whereOf(row!, "en")).toBe("Space: Garden");
  });
});
