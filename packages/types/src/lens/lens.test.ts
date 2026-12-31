/**
 * The lens view-model. Fixture rows are chosen where candidate rules DISAGREE
 * (guards-and-tests.md): a draft inside the needs-you lens (a naive
 * "needs-you ⇒ blocking" rule says blocking), a proposal cluster (a naive
 * "proposals are Proposed" rule says proposed), a system notification (a
 * naive rule makes it a row), an ancestor source (a naive "equal only" rule
 * shows it), a failed blocking read (a naive `?? 0` says All clear).
 */
import { describe, expect, it } from "vitest";
import { needsYouBucketOf, needsYouRows } from "../needs-you/index.js";
import { resolveUnitState, unitStateInputOfWaitKind } from "../units/state.js";
import type { ActivityRow } from "../activity/index.js";
import {
  ATTENTION_CLASSES,
  LENS_CAPS,
  LENS_SCOPE_HAS_PULSE,
  LENS_SECTION_LABELS,
  LENS_SECTION_ORDER,
  LENS_SCOPE_FACT_KIND,
  batchHappened,
  capLensRows,
  lensCapShown,
  encodeLensScope,
  happenedAtRest,
  lensHeaderModel,
  lensRowOfHappening,
  lensRowExpiry,
  lensRowsChangeMessage,
  lensRowOfNeedsYou,
  LENS_EXPIRY_URGENT_MS,
  lensScopeFactLabel,
  lensSections,
  lensStatusBanner,
  parseLensScope,
  partitionNeedsYou,
  placeSignal,
  STATUS_BANNER_NOTIFICATION_TYPES,
  visibleSource,
  type LensNeedsYouSignal,
  type LensScope,
} from "./index.js";

function sig(
  over: Partial<LensNeedsYouSignal> & { id: string; kind: string }
): LensNeedsYouSignal {
  return {
    title: over.id,
    count: 1,
    groupKey: null,
    ageBucket: "recent",
    repeatCount: 1,
    occurredAt: "2026-10-04T10:00:00.000Z",
    ...over,
  };
}

describe("placeSignal — the approved Proposed definition", () => {
  it("an agent DRAFT in the needs-you lens is PROPOSED, not blocking", () => {
    expect(placeSignal({ kind: "draft-asks" }, "needs-you")).toBe("proposed");
  });
  it("a pending proposal cluster (an agent paused on it included) is BLOCKING", () => {
    expect(placeSignal({ kind: "proposal-cluster" }, "needs-you")).toBe(
      "blocking"
    );
  });
  it("a system-HEALTH type is the banner; invite / unknown / untyped system rows and governance are blocking", () => {
    expect(STATUS_BANNER_NOTIFICATION_TYPES.size).toBeGreaterThan(0);
    for (const t of STATUS_BANNER_NOTIFICATION_TYPES) {
      expect(
        placeSignal(
          { kind: "notification", category: "system", notificationType: t },
          "needs-you"
        )
      ).toBe("banner");
    }
    for (const notificationType of [
      "workspace.invite",
      "system.issuer_pending_approval",
      "system.some_future_type",
      undefined,
    ]) {
      expect(
        placeSignal(
          { kind: "notification", category: "system", notificationType },
          "needs-you"
        )
      ).toBe("blocking");
    }
    expect(
      placeSignal({ kind: "notification", category: "governance" }, "needs-you")
    ).toBe("blocking");
  });
  it("owed slots and session reviews are blocking; suggestions are proposed", () => {
    expect(placeSignal({ kind: "owed-slot" }, "needs-you")).toBe("blocking");
    expect(placeSignal({ kind: "session-review" }, "needs-you")).toBe(
      "blocking"
    );
    expect(
      placeSignal({ kind: "notification", category: "ai" }, "suggestions")
    ).toBe("proposed");
    expect(placeSignal({ kind: "event" }, "history")).toBe("happened");
  });
  it("partitionNeedsYou is stable and three-way", () => {
    const page = [
      sig({ id: "a", kind: "owed-slot" }),
      sig({ id: "b", kind: "draft-asks" }),
      sig({
        id: "c",
        kind: "notification",
        category: "system",
        notificationType: "pod.resource_warning",
      }),
      sig({
        id: "e",
        kind: "notification",
        category: "system",
        notificationType: "workspace.invite",
      }),
      sig({ id: "d", kind: "proposal-cluster" }),
    ];
    const p = partitionNeedsYou(page);
    expect(p.blocking.map((s) => s.id)).toEqual(["a", "e", "d"]);
    expect(p.proposed.map((s) => s.id)).toEqual(["b"]);
    expect(p.banners.map((s) => s.id)).toEqual(["c"]);
  });
  it("system.intelligence_degraded is NOT a user status banner (operator-only, P4)", () => {
    // It used to be the canonical banner example. It is now an operator
    // notice (registry `informational`): the server never puts it on the
    // needs-you lens, and the client list no longer names it.
    expect(
      STATUS_BANNER_NOTIFICATION_TYPES.has("system.intelligence_degraded")
    ).toBe(false);
    expect(STATUS_BANNER_NOTIFICATION_TYPES.has("pod.resource_warning")).toBe(
      true
    );
  });
});

describe("sections and caps", () => {
  it("order is fixed: produced above happened, proposed below the work", () => {
    expect(LENS_SECTION_ORDER.indexOf("produced")).toBeLessThan(
      LENS_SECTION_ORDER.indexOf("happened")
    );
    expect(LENS_SECTION_ORDER.indexOf("structure")).toBeLessThan(
      LENS_SECTION_ORDER.indexOf("proposed")
    );
    // Needs you opens every lens but a goal's…
    for (const scope of ["pod", "workspace", "project", "session"] as const) {
      expect(lensSections(scope)[0], scope).toBe("blocking");
    }
  });
  it("a goal (track) answers how close · what waits on you · who is on it · what it made (W5)", () => {
    const track = lensSections("track");
    const at = (s: (typeof track)[number]) => track.indexOf(s);
    expect(track[0]).toBe("doneWhen");
    expect(at("doneWhen")).toBeLessThan(at("blocking"));
    expect(at("blocking")).toBeLessThan(at("participants"));
    expect(at("participants")).toBeLessThan(at("produced"));
    expect(LENS_SECTION_LABELS.doneWhen).toBe("Done when");
    expect(LENS_SECTION_LABELS.participants).toBe("Who's on it");
  });
  it("Done when and Who's on it exist on a goal only — every other scope keeps its order", () => {
    for (const scope of ["pod", "workspace", "project", "session"] as const) {
      expect(lensSections(scope), scope).not.toContain("doneWhen");
      expect(lensSections(scope), scope).not.toContain("participants");
    }
    // The project order is exactly the pre-W5 order (rival: the keys leak
    // into every scope through the one shared list).
    expect(lensSections("project")).toEqual([
      "blocking",
      "happening",
      "produced",
      "structure",
      "proposed",
      "happened",
    ]);
  });
  it("structure exists on project/track only; data only when the scope owns it", () => {
    expect(lensSections("session")).not.toContain("structure");
    expect(lensSections("pod")).not.toContain("structure");
    expect(lensSections("track")).toContain("structure");
    expect(lensSections("project", { ownsData: true })).toContain("data");
    expect(lensSections("project")).not.toContain("data");
  });
  it("every class has a cap", () => {
    for (const c of ATTENTION_CLASSES) expect(LENS_CAPS[c]).toBeGreaterThan(0);
  });
  it("capLensRows counts hidden ITEMS in row units (a session card counts its items)", () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({ id: i, count: 1 }));
    rows.push({ id: 6, count: 3 }); // the 7th row: a session card owing 3
    const c = capLensRows(rows, "blocking");
    expect(c.shown).toHaveLength(5);
    expect(c.hiddenRows).toBe(2);
    expect(c.hiddenItems).toBe(4);
    expect(c.total).toBe(9);
  });
  it("a cap never hides exactly ONE row: it is drawn instead of a 'Show all' (critique L P1-3)", () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ id: i }));
    expect(capLensRows(six, "happening").shown).toHaveLength(6);
    expect(capLensRows(six, "happening").hiddenRows).toBe(0);
    expect(lensCapShown(6, 5)).toBe(6);
    expect(lensCapShown(7, 5)).toBe(5);
    expect(lensCapShown(3, 5)).toBe(3);
    expect(lensCapShown(1, 0)).toBe(0); // a list folded shut stays shut
  });
});

describe("visibleSource — shown only when it adds something", () => {
  const session = { kind: "session" as const, id: "s1", label: "Backup run" };
  const project = { kind: "project" as const, id: "p1", label: "Synap" };
  it("hidden when the source IS the scope", () => {
    expect(
      visibleSource({ source: session }, { kind: "session", sessionId: "s1" })
    ).toBeNull();
  });
  it("hidden when the scope sits INSIDE the source (its own project, on a session page)", () => {
    const scope: LensScope = {
      kind: "session",
      sessionId: "s1",
      projectId: "p1",
    };
    expect(visibleSource({ source: project }, scope)).toBeNull();
  });
  it("shown when MORE specific than the scope, and everywhere on Home", () => {
    expect(
      visibleSource({ source: session }, { kind: "project", projectId: "p1" })
    ).toBe(session);
    expect(visibleSource({ source: project }, { kind: "pod" })).toBe(project);
  });
  it("a space filtered by its project hides that project's source (it says nothing new)", () => {
    const scope: LensScope = {
      kind: "workspace",
      workspaceId: "w",
      projectId: "p1",
    };
    expect(visibleSource({ source: project }, scope)).toBeNull();
    expect(
      visibleSource(
        { source: project },
        { kind: "workspace", workspaceId: "w" }
      )
    ).toBe(project);
    expect(visibleSource({ source: session }, scope)).toBe(session);
  });
  it("a different session on a session page is shown", () => {
    expect(
      visibleSource({ source: session }, { kind: "session", sessionId: "s2" })
    ).toBe(session);
  });
});

describe("scope address", () => {
  it("round-trips every kind; pod/workspace/project spelled by the activity door", () => {
    const scopes: LensScope[] = [
      { kind: "pod" },
      { kind: "workspace", workspaceId: "w" },
      { kind: "project", projectId: "p" },
      { kind: "track", trackId: "t" },
      { kind: "session", sessionId: "s" },
    ];
    for (const s of scopes)
      expect(parseLensScope(encodeLensScope(s))).toEqual(s);
    expect(encodeLensScope({ kind: "project", projectId: "p" })).toBe(
      "project:p"
    );
    // A space × project scope addresses the SPACE (the project rides on the
    // surface lens, not in the token).
    expect(
      encodeLensScope({ kind: "workspace", workspaceId: "w", projectId: "p" })
    ).toBe("workspace:w");
    expect(parseLensScope("nonsense:")).toBeUndefined();
  });
});

describe("lensRowOfNeedsYou — one item = one row, through needsYouRows", () => {
  it("a STOPPED session is one session row with 'Resume or close', never its ask's verbs (E1)", () => {
    const { folds } = needsYouRows([
      sig({
        id: "s",
        kind: "owed-slot",
        title: "Decision 1",
        groupKey: "session:S",
        sessionTitle: "Pricing page",
        needsYouClass: "stopped",
        reviewLater: true,
      }),
    ]);
    expect(folds.stopped).toHaveLength(1);
    const row = lensRowOfNeedsYou(folds.stopped[0]!, "blocking");
    expect(row.objectKind).toBe("session");
    expect(row.title).toBe("Pricing page");
    expect(row.verb).toEqual({
      action: "resume_or_close",
      label: "Resume or close",
    });
    expect(row.door).toEqual({ kind: "session", id: "S" });
    // The quiet mark, never "waiting on you".
    expect(resolveUnitState(row.state).state).toBe("paused");
  });

  it("an owed slot carries what its answer unblocks; nothing else does (decision E)", () => {
    const { recent } = needsYouRows([
      sig({
        id: "u",
        kind: "owed-slot",
        title: "Region",
        unblocks: " The EU launch deploy ",
      }),
      sig({ id: "n", kind: "owed-slot", title: "Plain" }),
      sig({
        id: "c",
        kind: "proposal-cluster",
        title: "Approve",
        unblocks: "x",
      }),
    ]);
    const rows = recent.map((r) => lensRowOfNeedsYou(r, "blocking"));
    expect(rows.map((r) => r.unblocks)).toEqual([
      "The EU launch deploy",
      undefined,
      undefined,
    ]);
  });

  // Dogfood 2026-10-05 (real pod): the reason slot drew the agent's `why` —
  // "Founder wants cost/trade-off data before choosing HDD…" — as long grey
  // prose beside the title. The title IS the ask (the slot label); `why` is
  // the description and goes to `detail`; "Human decision" is never a chip.
  it("an owed slot: the label is the ask, `why` is the detail, no generic chip", () => {
    const { recent } = needsYouRows([
      sig({
        id: "o",
        kind: "owed-slot",
        title: "B1 — off-host backup target (needs cost data)",
        why: "Founder wants cost/trade-off data before choosing HDD vs B2",
        blockedReason: "decision",
      }),
    ]);
    const row = lensRowOfNeedsYou(recent[0]!, "blocking");
    expect(row.title).toBe("B1 — off-host backup target (needs cost data)");
    expect(row.reason).toBeNull();
    expect(row.detail).toBe(
      "Founder wants cost/trade-off data before choosing HDD vs B2"
    );
    // Its reason mark says "Decision" (the Inbox), so the button says Decide;
    // the act stays the answer's door (relay routes on `answer`).
    expect(row.verb).toEqual({ action: "answer", label: "Decide" });
    expect(resolveUnitState(row.state).state).toBe("needs_you");
    // Any other owed slot is answered.
    const credential = lensRowOfNeedsYou(
      needsYouRows([
        sig({ id: "c", kind: "owed-slot", blockedReason: "credential" }),
      ]).recent[0]!,
      "blocking"
    );
    expect(credential.verb).toEqual({ action: "answer", label: "Answer" });
  });
  it("an unfinished capture: the status word is the chip, the verb fits what it owes, the door is the thread", () => {
    const answer = needsYouRows([
      sig({
        id: "capture:s9",
        kind: "capture",
        title: "Idea of content for synap",
        groupKey: "session:s9",
        captureStatus: "needs_answer",
        target: { kind: "session", id: "s9", view: "room" },
      }),
    ]).recent[0]!;
    const row = lensRowOfNeedsYou(answer, "blocking");
    expect(row.reason).toBe("Needs your answer");
    expect(row.verb).toEqual({ action: "answer", label: "Answer" });
    expect(row.door).toEqual({ kind: "session", id: "s9", view: "room" });
    expect(resolveUnitState(row.state).state).toBe("needs_you");
    const suggested = needsYouRows([
      sig({ id: "capture:s8", kind: "capture", captureStatus: "suggested" }),
    ]).recent[0]!;
    expect(lensRowOfNeedsYou(suggested, "blocking")).toMatchObject({
      reason: "Suggested",
      verb: { action: "file", label: "File" },
    });
  });
  it("a SPECIFIC obstacle is the chip, why or not", () => {
    const { recent } = needsYouRows([
      sig({
        id: "o",
        kind: "owed-slot",
        why: "Needs the B2 key",
        blockedReason: "credential",
      }),
    ]);
    expect(lensRowOfNeedsYou(recent[0]!, "blocking").reason).toBe(
      "Credential missing"
    );
  });
  it("a session owing three things is ONE row counting 3, opening the session", () => {
    const g = "session:s1";
    const { recent } = needsYouRows([
      sig({ id: "a", kind: "owed-slot", groupKey: g, sessionTitle: "Ship it" }),
      sig({ id: "b", kind: "owed-slot", groupKey: g }),
      sig({ id: "c", kind: "proposal-cluster", groupKey: g }),
    ]);
    expect(recent).toHaveLength(1);
    const row = lensRowOfNeedsYou(recent[0]!, "blocking");
    expect(row.count).toBe(3);
    expect(row.title).toBe("Ship it");
    expect(row.door).toEqual({ kind: "session", id: "s1" });
    // Dogfood 2026-10-05: the grouped "Production readiness" card had no
    // verb. A card opens its session, so its one verb is "Review N".
    expect(row.verb).toEqual({ action: "review", label: "Review 3" });
    expect(row.source).toBeNull();
  });
  it("a single session item carries its session as the source door", () => {
    const { recent } = needsYouRows([
      sig({
        id: "a",
        kind: "proposal-cluster",
        groupKey: "session:s9",
        sessionTitle: "Research",
      }),
    ]);
    const row = lensRowOfNeedsYou(recent[0]!, "blocking");
    expect(row.source).toEqual({
      kind: "session",
      id: "s9",
      label: "Research",
    });
    expect(row.verb?.action).toBe("approve");
    expect(resolveUnitState(row.state).state).toBe("needs_review");
  });
  it("an access request is a decision about WHAT would be trusted, opened to review", () => {
    const { recent } = needsYouRows([
      sig({
        id: "access:issuer:i1",
        kind: "access-request",
        title: 'Connect Trusted issuer "auth.example.com"',
        category: "governance",
        target: { kind: "issuer", id: "i1" },
        access: {
          subject: "issuer",
          name: "auth.example.com",
          from: "https://auth.example.com",
        },
      }),
    ]);
    const row = lensRowOfNeedsYou(recent[0]!, "blocking");
    expect(row.objectKind).toBe("issuer");
    expect(row.verb).toEqual({ action: "review", label: "Review" });
    expect(row.reason).toBeNull();
    expect(row.byAgent).toBe(false);
    expect(row.door).toEqual({ kind: "issuer", id: "i1" });
    expect(resolveUnitState(row.state).state).toBe("needs_review");
    expect(placeSignal({ kind: "access-request" }, "needs-you")).toBe(
      "blocking"
    );
  });
  it("a broken tool connection is an act owed, not a decision: Reconnect, its tool the door", () => {
    const { recent } = needsYouRows([
      sig({
        id: "access:connection:cap-1",
        kind: "access-request",
        title: 'Reconnect Tool "Gmail"',
        category: "data",
        target: { kind: "capability", id: "cap-1" },
        access: { subject: "capability", name: "Gmail", from: "" },
      }),
    ]);
    const row = lensRowOfNeedsYou(recent[0]!, "blocking");
    expect(row.objectKind).toBe("capability");
    expect(row.verb).toEqual({ action: "reconnect", label: "Reconnect" });
    expect(row.door).toEqual({ kind: "capability", id: "cap-1" });
    expect(row.state).toEqual({ owedFromYou: 1 });
  });
  it("a proposal row carries the kind of object it acts on, so approvals tell themselves apart", () => {
    const { recent } = needsYouRows([
      sig({
        id: "cluster:a",
        kind: "proposal-cluster",
        title: 'Create Tool "first_user_digest"',
        category: "governance",
        target: { kind: "proposal", id: "p-1" },
        subjectKind: "tool",
      }),
      sig({
        id: "cluster:b",
        kind: "proposal-cluster",
        title: "Update thing",
        category: "governance",
        target: { kind: "proposal", id: "p-2" },
      }),
    ]);
    expect(lensRowOfNeedsYou(recent[0]!, "blocking").subjectKind).toBe("tool");
    // An older pod (or a proposal that names no kind) says nothing: never invented.
    expect("subjectKind" in lensRowOfNeedsYou(recent[1]!, "blocking")).toBe(
      false
    );
  });
  it("an invite to another space is a decision: Accept on the row, its role the chip, no door before Accept", () => {
    const { recent } = needsYouRows([
      sig({
        id: "invite:inv-1",
        kind: "space-invite",
        title: "Research",
        category: "governance",
        target: null,
        lifetimeHours: 168,
        invite: {
          id: "inv-1",
          token: "tok-1",
          role: "editor",
          scope: "workspace",
          spaceName: "Research",
        },
      }),
    ]);
    const row = lensRowOfNeedsYou(recent[0]!, "blocking");
    expect(row.objectKind).toBe("workspace");
    expect(row.title).toBe("Research");
    expect(row.verb).toEqual({ action: "accept", label: "Accept" });
    expect(row.reason).toBe("Invited as Editor");
    expect(row.reasonKind).toBe("decision");
    expect(row.door).toBeNull();
    expect(row.expiresAt).not.toBeNull();
    expect(resolveUnitState(row.state).state).toBe("needs_review");
    expect(needsYouBucketOf({ id: "i", kind: "space-invite", count: 1 })).toBe(
      "decision"
    );
  });
  it("the Make them goals card is a decision: its verb opens the review, no door, its title from the pod", () => {
    const { recent } = needsYouRows([
      sig({
        id: "convertible-goals",
        kind: "convertible-goals",
        title: "2 goals from Life OS can become goals",
        category: "governance",
        target: null,
        convertible: {
          entities: [
            {
              entityId: "e1",
              title: "Run a marathon",
              kind: "goal",
              spaceName: "Life OS",
              projectIds: [],
            },
            {
              entityId: "e2",
              title: "Read 20 books",
              kind: "goal",
              spaceName: "Life OS",
              projectIds: ["p1"],
            },
          ],
          truncated: false,
        },
      }),
    ]);
    const row = lensRowOfNeedsYou(recent[0]!, "blocking");
    expect(row.objectKind).toBe("track");
    expect(row.title).toBe("2 goals from Life OS can become goals");
    expect(row.verb).toEqual({
      action: "track.make_goals",
      label: "Make them goals",
    });
    expect(row.reasonKind).toBe("decision");
    expect(row.door).toBeNull();
    expect(resolveUnitState(row.state).state).toBe("needs_review");
    expect(
      needsYouBucketOf({ id: "c", kind: "convertible-goals", count: 1 })
    ).toBe("decision");
  });
  it("a draft row is never marked working", () => {
    const { recent } = needsYouRows([
      sig({ id: "d", kind: "draft-asks", count: 2 }),
    ]);
    const row = lensRowOfNeedsYou(recent[0]!, "proposed");
    expect(resolveUnitState(row.state).state).toBe("not_started");
    // No ask chip (founder decision 2026-10-22): the draft's asks are Blocking
    // owed-slot rows of their own; counting them here too would be twice.
    expect(row.reason).toBeNull();
  });
  // The pod stamps a wait kind on the rows that wait on the person; the row
  // wears THE wait-kind map's mark, not its kind's. Rows chosen where the two
  // DISAGREE: an owed slot (kind says "your answer") waiting on an approval
  // or on their reply, a cluster whose map field is not the kind's, a draft
  // (kind says not started).
  describe("a stamped wait kind drives the item row's state", () => {
    const rowOf = (s: LensNeedsYouSignal) =>
      lensRowOfNeedsYou(needsYouRows([s]).recent[0]!, "blocking");

    it("an owed slot waiting on an approval wears pendingDecisions, not owedFromYou", () => {
      const row = rowOf(
        sig({ id: "o", kind: "owed-slot", waitKind: "approval" })
      );
      expect(row.state).toEqual({ owedFromYou: 0, pendingDecisions: 1 });
      expect(resolveUnitState(row.state).state).toBe("needs_review");
    });

    it("an owed slot waiting on their reply wears that kind's input: with them, not your turn", () => {
      const row = rowOf(
        sig({
          id: "o",
          kind: "owed-slot",
          blockedReason: "decision",
          waitKind: "their_reply",
        })
      );
      expect(row.state).toEqual(unitStateInputOfWaitKind("their_reply"));
      expect(row.state.waitKind).toBe("their_reply");
      expect(resolveUnitState(row.state).state).toBe("with_them");
      // Verb and reason stay the kind's.
      expect(row.verb).toEqual({ action: "answer", label: "Decide" });
      expect(row.reason).toBeNull();
    });

    it("a cluster scales the count the map's field sets, whichever field that is", () => {
      const approval = rowOf(
        sig({
          id: "c",
          kind: "proposal-cluster",
          count: 3,
          waitKind: "approval",
        })
      );
      expect(approval.state).toEqual({ owedFromYou: 0, pendingDecisions: 3 });
      // A kind whose map field is `owedFromYou`: the count lands there, so
      // the scaling reads the map, never a second per-kind field.
      const answer = rowOf(
        sig({ id: "c", kind: "proposal-cluster", count: 3, waitKind: "answer" })
      );
      expect(answer.state).toEqual({ owedFromYou: 3, pendingDecisions: 0 });
      expect(answer.verb).toEqual({ action: "approve", label: "Approve" });
    });

    it("a draft stamped `answer` is your turn, never working", () => {
      const row = lensRowOfNeedsYou(
        needsYouRows([sig({ id: "d", kind: "draft-asks", waitKind: "answer" })])
          .recent[0]!,
        "proposed"
      );
      expect(resolveUnitState(row.state).state).toBe("needs_you");
      expect(row.reason).toBeNull();
    });

    it("no wait kind, or one this build does not know, keeps the kind's own state exactly", () => {
      for (const waitKind of [undefined, null, "not_a_kind"]) {
        expect(
          rowOf(sig({ id: "o", kind: "owed-slot", waitKind })).state
        ).toEqual({ owedFromYou: 1 });
        expect(
          rowOf(sig({ id: "c", kind: "proposal-cluster", count: 2, waitKind }))
            .state
        ).toEqual({ pendingDecisions: 2 });
        expect(
          rowOf(sig({ id: "r", kind: "session-review", waitKind })).state
        ).toEqual({ pendingDecisions: 1 });
        // Never `unreadable`: an older pod's rows were readable before.
        expect(
          resolveUnitState(
            rowOf(sig({ id: "o", kind: "owed-slot", waitKind })).state
          ).state
        ).toBe("needs_you");
      }
    });
  });
  it("an agent-raised ask carries byAgent; a governance one does not", () => {
    // Discriminating pair: same kind, the category alone decides.
    const { recent } = needsYouRows([
      sig({ id: "o", kind: "session-review", category: "ai" }),
      sig({
        id: "p",
        kind: "session-review",
        category: "governance",
        occurredAt: "2026-10-04T09:00:00.000Z",
      }),
    ]);
    const rows = recent.map((r) => lensRowOfNeedsYou(r, "blocking"));
    expect(rows.find((r) => r.key === "o")?.byAgent).toBe(true);
    expect(rows.find((r) => r.key === "p")?.byAgent).toBe(false);
  });
  describe("an owed ask names its asker or its cause, never an unnamed 'Asked by AI'", () => {
    const owed = (over: Partial<LensNeedsYouSignal>) =>
      lensRowOfNeedsYou(
        needsYouRows([
          sig({
            id: "slot",
            kind: "owed-slot",
            category: "ai",
            groupKey: "session:s1",
            sessionTitle: "Pricing work",
            ...over,
          }),
        ]).recent[0]!,
        "blocking"
      );
    it("a named agent: the mark opens the session it asked in", () => {
      const row = owed({ by: { kind: "agent", id: "ag1", label: "Scout" } });
      expect(row.by).toEqual({
        kind: "agent",
        id: "ag1",
        label: "Scout",
        door: { kind: "session", id: "s1" },
      });
      expect(row.byAgent).toBe(false);
      expect(row.cause ?? null).toBeNull();
    });
    it("no agent asked: the cause, as words and its door", () => {
      const row = owed({
        askCause: {
          kind: "decision",
          ref: { kind: "entity", id: "d1" },
        },
      });
      expect(row.cause).toEqual({
        label: "From a proposed decision",
        door: { kind: "entity", id: "d1" },
      });
      expect(row.by ?? null).toBeNull();
      expect(row.byAgent).toBe(false);
    });
    it("nobody can be named: no mark at all", () => {
      const row = owed({});
      expect(row.byAgent).toBe(false);
      expect(row.by ?? null).toBeNull();
      expect(row.cause ?? null).toBeNull();
    });
    it("a proposal cluster that names its agent draws no unnamed mark beside it", () => {
      const row = lensRowOfNeedsYou(
        needsYouRows([
          sig({
            id: "c",
            kind: "proposal-cluster",
            category: "ai",
            by: { kind: "agent", id: "ag1", label: "Scout" },
          }),
        ]).recent[0]!,
        "blocking"
      );
      expect(row.by).toEqual({ kind: "agent", id: "ag1", label: "Scout" });
      expect(row.byAgent).toBe(false);
    });
  });
  it("expiresAt = occurredAt + the server's lifetime; none without one", () => {
    const { recent } = needsYouRows([
      sig({ id: "e", kind: "proposal-cluster", lifetimeHours: 4 }),
      sig({
        id: "n",
        kind: "proposal-cluster",
        lifetimeHours: null,
        occurredAt: "2026-10-04T09:00:00.000Z",
      }),
    ]);
    const rows = recent.map((r) => lensRowOfNeedsYou(r, "blocking"));
    expect(rows.find((r) => r.key === "e")?.expiresAt).toBe(
      "2026-10-04T14:00:00.000Z"
    );
    expect(rows.find((r) => r.key === "n")?.expiresAt).toBeNull();
  });
  it("lensRowExpiry: words + urgency at the boundary, Expired after", () => {
    const end = Date.parse("2026-10-04T14:00:00.000Z");
    const row = { expiresAt: "2026-10-04T14:00:00.000Z" };
    expect(lensRowExpiry(row, end - 2 * 3_600_000)).toEqual({
      label: "Expires in 2h",
      urgent: false,
      expired: false,
    });
    expect(lensRowExpiry(row, end - LENS_EXPIRY_URGENT_MS)).toEqual({
      label: "Expires in 1h",
      urgent: true,
      expired: false,
    });
    expect(
      lensRowExpiry(row, end - LENS_EXPIRY_URGENT_MS - 60_000)?.urgent
    ).toBe(false);
    expect(lensRowExpiry(row, end - 22 * 60_000)?.label).toBe("Expires in 22m");
    expect(lensRowExpiry(row, end)).toEqual({
      label: "Expired",
      urgent: true,
      expired: true,
    });
    expect(lensRowExpiry({ expiresAt: null }, end)).toBeNull();
    expect(lensRowExpiry({}, end)).toBeNull();
  });
  it("lensRowsChangeMessage: counts only, null on a no-op", () => {
    expect(lensRowsChangeMessage("Needs you", { added: 2, removed: 1 })).toBe(
      "Needs you: 2 new, 1 cleared"
    );
    expect(lensRowsChangeMessage("Needs you", { added: 0, removed: 3 })).toBe(
      "Needs you: 3 cleared"
    );
    expect(lensRowsChangeMessage("Produced", { added: 1, removed: 0 })).toBe(
      "Produced: 1 new"
    );
    expect(
      lensRowsChangeMessage("Produced", { added: 0, removed: 0 })
    ).toBeNull();
  });
  it("happening rows are live and verb-less", () => {
    const row = lensRowOfHappening({
      id: "h",
      title: "Drafting",
      objectKind: "session",
      door: { kind: "session", id: "h" },
      source: null,
      startedAt: "2026-10-04T09:00:00Z",
      nowLine: "Reading the brief",
    });
    expect(resolveUnitState(row.state).state).toBe("working");
    expect(row.verb).toBeNull();
    expect(row.reason).toBe("Reading the brief");
  });
});

function act(id: string, over: Partial<ActivityRow> = {}): ActivityRow {
  return {
    id,
    source: "proposal",
    occurredAt: "2026-10-04T10:00:00.000Z",
    actor: { kind: "agent", id: "ag1", name: "Scout" },
    action: "update",
    verb: "Updated",
    title: id,
    object: { kind: "entity", id, name: id },
    proposalId: null,
    project: null,
    session: null,
    outcome: "succeeded",
    undo: null,
    error: null,
    ...over,
  };
}

describe("batchHappened — day-grouped, consecutive runs only", () => {
  const now = new Date("2026-10-04T18:00:00Z");
  it("batches consecutive same actor × act × kind; an act in between splits it", () => {
    const days = batchHappened(
      [
        act("a"),
        act("b"),
        act("c", { action: "create" }),
        act("d"),
        act("e", { occurredAt: "2026-10-03T10:00:00.000Z" }),
      ],
      { timeZone: "UTC", now }
    );
    expect(days.map((d) => d.day)).toEqual(["2026-10-04", "2026-10-03"]);
    expect(days[0]!.isToday).toBe(true);
    expect(days[0]!.lines.map((l) => l.count)).toEqual([2, 1, 1]);
  });
  it("a different actor never batches, and a failed act stands alone", () => {
    const days = batchHappened(
      [
        act("a"),
        act("b", { actor: { kind: "agent", id: "ag2", name: "Other" } }),
        act("c", {
          actor: { kind: "agent", id: "ag2", name: "Other" },
          outcome: "failed",
        }),
      ],
      { timeZone: "UTC", now }
    );
    expect(days[0]!.lines.map((l) => l.count)).toEqual([1, 1, 1]);
  });
  it("at rest = today only, capped", () => {
    const rows = Array.from({ length: 14 }, (_, i) =>
      act(`r${i}`, { actor: { kind: "agent", id: `ag${i}`, name: null } })
    );
    rows.push(act("old", { occurredAt: "2026-09-30T10:00:00.000Z" }));
    const rest = happenedAtRest(
      batchHappened(rows, { timeZone: "UTC", now }),
      LENS_CAPS.happened
    );
    expect(rest.today).toHaveLength(10);
    expect(rest.hiddenLines).toBe(4);
  });
});

describe("lensHeaderModel", () => {
  it("a FAILED blocking read is never All clear and never says 0", () => {
    const m = lensHeaderModel({
      scopeKind: "project",
      state: { owedFromYou: null },
      counts: { blocking: null, happening: 0, produced: 3 },
    });
    expect(m.allClear).toBe(false);
    expect(m.doors.find((d) => d.section === "blocking")!.count).toBeNull();
    // An unknown count reads as unknown — never "0 need you", never a bare
    // "Needs you" that looks like a section title (WP.7).
    expect(m.doors.find((d) => d.section === "blocking")!.text).toBe(
      "\u2013 need you"
    );
    expect(m.narrative.map((p) => p.key)).toEqual(["produced"]);
    expect(m.state.state).toBe("unmeasured");
  });
  it("a read zero IS All clear; the narrative reads in the founder's words", () => {
    const m = lensHeaderModel({
      scopeKind: "session",
      state: { running: true },
      counts: { blocking: 1, happening: 1, produced: 3 },
      lastActivityAt: "2026-10-04T10:00:00Z",
      fact: { kind: "criteria", met: 2, total: 4 },
    });
    expect(m.narrative).toEqual([
      { key: "produced", text: "3 delivered" },
      { key: "blocking", text: "1 waiting on you" },
      { key: "happening", text: "1 in progress" },
      { key: "last-activity", at: "2026-10-04T10:00:00.000Z" },
    ]);
    // v2: the strip reads Needs you · Produced · Happening, each count said
    // once, in words.
    expect(m.doors.map((d) => d.label)).toEqual([
      "Needs you",
      "Produced",
      "Happening",
    ]);
    expect(m.doors.map((d) => d.text)).toEqual([
      "1 needs you",
      "3 delivered",
      "1 running",
    ]);
    expect(m.lastActivityAt).toBe("2026-10-04T10:00:00.000Z");
    expect(
      lensHeaderModel({
        scopeKind: "track",
        state: {},
        counts: { blocking: 0, happening: 0, produced: 0 },
      }).allClear
    ).toBe(true);
  });
  it("a lead names the exact ask FIRST and replaces its own count clause", () => {
    const m = lensHeaderModel({
      scopeKind: "session",
      state: { owedFromYou: 2 },
      counts: { blocking: 2, happening: 1, produced: 3 },
      lead: { section: "blocking", text: "Waiting on you: Approve the brief" },
    });
    expect(m.narrative).toEqual([
      { key: "blocking", text: "Waiting on you: Approve the brief" },
      { key: "produced", text: "3 delivered" },
      { key: "happening", text: "1 in progress" },
    ]);
    // A happening lead swaps only the happening clause.
    const h = lensHeaderModel({
      scopeKind: "session",
      state: { running: true },
      counts: { blocking: 1, happening: 1, produced: 0 },
      lead: { section: "happening", text: "Drafting the outline" },
    });
    expect(h.narrative.map((p) => ("text" in p ? p.text : p.key))).toEqual([
      "Drafting the outline",
      "1 waiting on you",
    ]);
    // A blank lead is no lead.
    const b = lensHeaderModel({
      scopeKind: "session",
      state: {},
      counts: { blocking: 1, happening: 0, produced: 0 },
      lead: { section: "blocking", text: "  " },
    });
    expect(b.narrative).toEqual([
      { key: "blocking", text: "1 waiting on you" },
    ]);
  });
  it("the NEXT MOVE is the row's exact ask with the row's OWN verb — never Open for an ask", () => {
    const owed = lensRowOfNeedsYou(
      {
        kind: "item",
        key: "o1",
        signal: sig({
          id: "o1",
          kind: "owed-slot",
          title: "Mint CROSS_REPO_TOKEN",
          target: { kind: "session", id: "s-o1" },
        }),
        session: null,
      },
      "blocking"
    );
    const m = lensHeaderModel({
      scopeKind: "project",
      state: { owedFromYou: 9 },
      counts: { blocking: 9, happening: 1, produced: 57 },
      nextMove: owed,
    });
    expect(m.nextMove).toMatchObject({
      section: "blocking",
      reason: "Waiting on you",
      text: "Mint CROSS_REPO_TOKEN",
      verb: { action: "answer", label: "Answer" },
      door: { kind: "session", id: "s-o1" },
    });
    expect(m.nextMove!.state.state).toBe("needs_you");
    // A Blocking notification has no verb of its own: still an ask ⇒ Review.
    const note = lensRowOfNeedsYou(
      {
        kind: "item",
        key: "n1",
        signal: sig({
          id: "n1",
          kind: "notification",
          title: "Check the brief",
        }),
        session: null,
      },
      "blocking"
    );
    expect(note.verb).toBeNull();
    expect(
      lensHeaderModel({
        scopeKind: "project",
        state: {},
        counts: { blocking: 1, happening: 0, produced: 0 },
        nextMove: note,
      }).nextMove!.verb.label
    ).toBe("Review");
    // Work in flight: the now-line, "Working", and Open (it can only be watched).
    const live = lensRowOfHappening({
      id: "s1",
      title: "Session title",
      objectKind: "session",
      door: { kind: "session", id: "s1" },
      source: null,
      startedAt: null,
      nowLine: "Drafting the outline",
    });
    expect(
      lensHeaderModel({
        scopeKind: "track",
        state: { running: true },
        counts: { blocking: 0, happening: 1, produced: 0 },
        nextMove: live,
      }).nextMove
    ).toMatchObject({
      section: "happening",
      reason: "Working",
      text: "Drafting the outline",
      verb: { action: "open" },
    });
    // A Blocking move with a counted ZERO (a session's own grade the pod's
    // union does not carry) is never "All clear" — the two would contradict.
    expect(
      lensHeaderModel({
        scopeKind: "session",
        state: {},
        counts: { blocking: 0, happening: 0, produced: 1 },
        nextMove: owed,
      }).allClear
    ).toBe(false);
    // No row ⇒ no move (the host's "Start work" takes the slot).
    expect(
      lensHeaderModel({
        scopeKind: "track",
        state: {},
        counts: { blocking: 0, happening: 0, produced: 0 },
      }).nextMove
    ).toBeNull();
  });
  it("ONE scope fact per kind", () => {
    expect(LENS_SCOPE_FACT_KIND).toEqual({
      pod: null,
      workspace: null,
      project: "target-date",
      track: ["kpi", "step"],
      session: "criteria",
      pipeline: "kpi",
    });
    expect(lensScopeFactLabel({ kind: "step", index: 3, total: 5 })).toBe(
      "Step 3 of 5"
    );
    expect(lensScopeFactLabel({ kind: "criteria", met: 2, total: 4 })).toBe(
      "2 of 4 met"
    );
    expect(lensScopeFactLabel({ kind: "target-date", at: null })).toBeNull();
  });
});

describe("header doors point only at sections that are on the page", () => {
  it("a READ zero omits its door; an unknown (null) keeps it, marked unknown", () => {
    // Disagreeing rules: "always three doors" draws Happening 0 (a door to an
    // omitted section); "omit falsy" also drops the null door — but a failed
    // section still draws (with its retry), so its door must stay.
    const m = lensHeaderModel({
      scopeKind: "project",
      state: {},
      counts: { blocking: null, happening: 0, produced: 2 },
    });
    expect(m.doors).toEqual([
      {
        section: "blocking",
        label: "Needs you",
        count: null,
        text: "\u2013 need you",
      },
      { section: "produced", label: "Produced", count: 2, text: "2 delivered" },
    ]);
  });
  it("the model carries its scope kind; a session lens has NO pulse", () => {
    expect(
      lensHeaderModel({
        scopeKind: "session",
        state: {},
        counts: { blocking: 0, happening: 0, produced: 0 },
      }).scopeKind
    ).toBe("session");
    expect(LENS_SCOPE_HAS_PULSE.session).toBe(false);
    expect(LENS_SCOPE_HAS_PULSE.project).toBe(true);
    expect(LENS_SCOPE_HAS_PULSE.track).toBe(true);
  });
  it("the work-structure slot is named Plan (not Work, which names the app)", () => {
    expect(LENS_SECTION_LABELS.structure).toBe("Plan");
  });
});

describe("lensStatusBanner — ONE, deduplicated", () => {
  it("carries the lead's door and EVERY folded condition's notifications", () => {
    const b = lensStatusBanner([
      {
        key: "hub",
        tone: "error",
        title: "Hub degraded",
        target: { kind: "app", id: "settings" },
        notificationIds: ["n1", "n2"],
      },
      {
        key: "disk",
        tone: "info",
        title: "Disk",
        notificationIds: ["n3", "n1"],
      },
    ]);
    expect(b!.target).toEqual({ kind: "app", id: "settings" });
    expect(b!.notificationIds).toEqual(["n1", "n2", "n3"]);
  });
  it("dedupes by key and leads with the worst tone", () => {
    const b = lensStatusBanner([
      {
        key: "hub",
        tone: "info",
        title: "Hub slow",
        occurredAt: "2026-10-04T09:00:00Z",
      },
      {
        key: "hub",
        tone: "info",
        title: "Hub slow (again)",
        occurredAt: "2026-10-04T10:00:00Z",
      },
      { key: "pod", tone: "error", title: "Pod unreachable" },
    ]);
    expect(b).toEqual({
      key: "pod",
      tone: "error",
      title: "Pod unreachable",
      more: 1,
      target: null,
      action: null,
      notificationIds: [],
    });
    expect(lensStatusBanner([])).toBeNull();
  });
});

describe("an owed card that answers several asks of one cause", () => {
  const rowOf = (over: Partial<LensNeedsYouSignal>) =>
    lensRowOfNeedsYou(
      needsYouRows([sig({ id: "slot:s1:a", kind: "owed-slot", ...over })], [])
        .recent[0]!,
      "blocking"
    );

  it("says how many asks it stands for, and nothing for one", () => {
    expect(rowOf({ count: 3 }).repeat).toBe("3 asks");
    expect(rowOf({ count: 1 }).repeat).toBeNull();
  });
});
