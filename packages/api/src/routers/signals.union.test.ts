/**
 * Unit tests for the `signals.list` / `signals.count` union + dedupe.
 *
 * NO DATABASE, NO MOCKS. The union is a pure function over rows the router
 * fetches from doors that already exist, precisely so its membership rules can
 * be pinned without a live DB (the DB-backed router tests in this package
 * ECONNREFUSED without one, which is exactly what these rules must not depend
 * on).
 */

import { describe, it, expect } from "vitest";
import type { ProposalCluster } from "../services/proposals/fingerprint.js";
import { proposalClassFields } from "../services/proposals/proposal-class.js";
import { reviewPackageOfRow } from "../services/proposals/review-package-of-row.js";
import {
  unionNeedsYou,
  countNeedsYou,
  dedupeNotifications,
  targetFromNotification,
  signalFromCluster,
  signalFromOwedSlot,
  POD_WIDE_INVITE_TITLE,
  type NotificationSignalInput,
  type OwedSlotSignalInput,
  type ConvertibleGoalsSignalInput,
  type SpaceInviteSignalInput,
} from "../services/signals/needs-you-union.js";
import { CRITERION_SLOT_KIND } from "@synap-core/types/focus-sessions";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { normalizeExpectedLabel } from "../services/focus-sessions/expected-label.js";
import { needsYouRows } from "@synap-core/types/needs-you";

function cluster(over: Partial<ProposalCluster> = {}): ProposalCluster {
  const proposalType = over.proposalType ?? "create";
  const targetType = over.targetType ?? "entity";
  return {
    fingerprint: "fp-1",
    proposalType,
    targetType,
    targetLabel: "Acme Corp",
    // Derived through the ONE door, never hand-written: a fixture that pins
    // its own class values would keep passing after the real classifier moved.
    ...proposalClassFields(proposalType, targetType, null),
    reviewLater: false,
    count: 3,
    sampleProposalIds: ["prop-1", "prop-2", "prop-3"],
    sources: [],
    latestAt: new Date("2026-09-04T10:00:00Z"),
    workspaceIds: ["ws-1"],
    sessionId: null,
    agent: null,
    reasonCounts: {},
    attentionFloorCount: 0,
    // Through the one door, like the class above.
    package: reviewPackageOfRow({ proposalType, targetType, data: null }),
    ...over,
  };
}

function notif(
  over: Partial<NotificationSignalInput> = {}
): NotificationSignalInput {
  return {
    id: "n-1",
    title: "Sync finished",
    category: "system",
    // A readable target: a notification with none is a status, not a card.
    sourceType: "entity",
    sourceId: "e-1",
    createdAt: new Date("2026-09-04T09:00:00Z"),
    ...over,
  };
}

describe("needs-you union", () => {
  it("counts a proposal ONCE when it also has its own notification", () => {
    // The exact double-count the door exists to kill: one pending proposal
    // produces a cluster AND a `proposal.created` notification addressed to
    // the reviewer.
    const clusters = [cluster()];
    const notifications = [
      notif({ id: "n-p", sourceType: "proposal", sourceId: "prop-1" }),
    ];

    const signals = unionNeedsYou({ clusters, notifications, owedSlots: [] });
    expect(signals).toHaveLength(1);
    expect(signals[0].kind).toBe("proposal-cluster");

    const counted = countNeedsYou({
      distinctClusters: 1,
      clustersTruncated: false,
      clusters,
      notifications,
      notificationsTruncated: false,
      owedSlots: [],
      owedTruncated: false,
    });
    expect(counted.needsYou).toBe(1);
  });

  it("drops a proposal-backed notification stamped with another sourceType", () => {
    // Rule 2: sourceId matches a proposal a cluster already represents.
    const clusters = [cluster()];
    const kept = dedupeNotifications(
      [notif({ id: "n-x", sourceType: "system", sourceId: "prop-2" })],
      clusters
    );
    expect(kept).toHaveLength(0);
  });

  it("keeps a non-proposal unread notification", () => {
    const clusters = [cluster()];
    const notifications = [
      notif({ id: "n-c", sourceType: "entity", sourceId: "e-9" }),
    ];

    const signals = unionNeedsYou({ clusters, notifications, owedSlots: [] });
    expect(signals.map((s) => s.kind)).toEqual([
      "proposal-cluster",
      "notification",
    ]);

    const counted = countNeedsYou({
      distinctClusters: 1,
      clustersTruncated: false,
      clusters,
      notifications,
      notificationsTruncated: false,
      owedSlots: [],
      owedTruncated: false,
    });
    expect(counted.needsYou).toBe(2);
    // `distinct` is the CLUSTER count (it used to carry the union total and
    // this line pinned that); the notification is its own part.
    expect(counted.distinct).toBe(1);
    expect(counted.decisions).toBe(1);
    expect(counted.notifications).toBe(1);
  });

  it("orders the union newest-first across both sources", () => {
    const older = cluster({
      fingerprint: "fp-old",
      latestAt: new Date("2026-09-01T00:00:00Z"),
    });
    const newer = notif({
      id: "n-new",
      createdAt: new Date("2026-09-04T23:00:00Z"),
    });
    const signals = unionNeedsYou({
      clusters: [older],
      notifications: [newer],
      owedSlots: [],
    });
    expect(signals.map((s) => s.id)).toEqual([
      "notification:n-new",
      "cluster:fp-old",
    ]);
  });

  it("a decided proposal is absent from needs-you", () => {
    // `proposals.groups` only ever returns PENDING/APPROVAL_FAILED rows, so a
    // decided proposal reaches the union as neither a cluster nor (once its
    // notification is actioned) an unread notification. Both inputs empty ⇒
    // no signal, and the badge reads zero.
    const signals = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [],
    });
    expect(signals).toEqual([]);
    expect(
      countNeedsYou({
        distinctClusters: 0,
        clustersTruncated: false,
        clusters: [],
        notifications: [],
        notificationsTruncated: false,
        owedSlots: [],
        owedTruncated: false,
      })
    ).toEqual({
      needsYou: 0,
      distinct: 0,
      truncated: false,
      blocked: 0,
      decisions: 0,
      reviewLater: 0,
      folds: {
        needsYou: 0,
        working: 0,
        stopped: 0,
        stoppedSessions: 0,
        reviewLater: 0,
        fromSystem: 0,
        changesToReview: 0,
      },
      notifications: 0,
      review: 0,
      permission: 0,
      captures: 0,
      requests: 0,
      invites: 0,
      convertible: 0,
      drafts: 0,
      draftsTruncated: false,
      suggestions: 0,
    });
  });

  it("carries truncation through rather than flattening it to an exact total", () => {
    const counted = countNeedsYou({
      distinctClusters: 50,
      clustersTruncated: true,
      clusters: [],
      notifications: [],
      notificationsTruncated: false,
      owedSlots: [],
      owedTruncated: false,
    });
    expect(counted.truncated).toBe(true);
  });
});

function owed(over: Partial<OwedSlotSignalInput> = {}): OwedSlotSignalInput {
  return {
    sessionId: "sess-1",
    label: "Stripe restricted key",
    // Fresh by default: an owed ask 7+ days old leaves the headline for
    // Review later (founder, 2026-10-26), which these counts are not about.
    owedSince: new Date(Date.now() - 3_600_000).toISOString(),
    ...over,
  };
}

describe("owed slots in the needs-you union", () => {
  it("a fresh decision outranks a slot owed for two weeks (newest first across kinds)", () => {
    // W2 calm (2026-09-28) reversed "owed first, oldest first": a fortnight-old
    // owed slot used to outrank a decision filed today. One order now.
    const signals = unionNeedsYou({
      clusters: [cluster({ latestAt: new Date("2026-09-08T23:59:00Z") })],
      notifications: [notif({ createdAt: new Date("2026-09-08T23:58:00Z") })],
      owedSlots: [owed({ owedSince: "2026-08-25T00:00:00Z" })],
      now: new Date("2026-09-09T00:00:00Z"),
    });
    expect(signals.map((s) => s.kind)).toEqual([
      "proposal-cluster",
      "notification",
      "owed-slot",
    ]);
  });

  it("orders owed slots NEWEST first, like every other row", () => {
    const signals = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [
        owed({ sessionId: "s-new", owedSince: "2026-09-07T00:00:00Z" }),
        owed({ sessionId: "s-old", owedSince: "2026-07-04T00:00:00Z" }),
        owed({ sessionId: "s-mid", owedSince: "2026-08-01T00:00:00Z" }),
      ],
      now: new Date("2026-09-08T00:00:00Z"),
    });
    expect(signals.map((s) => s.target?.id)).toEqual([
      "s-new",
      "s-mid",
      "s-old",
    ]);
  });

  it("keeps a session's slots as SEPARATE rows, never a cluster", () => {
    // Three deliverables on one session are three things to do, each with its
    // own verb. Collapsing them to `count: 3` hides two behind a number.
    const signals = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [
        owed({ label: "Stripe key" }),
        owed({ label: "DNS record" }),
        owed({ label: "Signed MSA" }),
      ],
    });
    expect(signals).toHaveLength(3);
    expect(signals.every((s) => s.count === 1)).toBe(true);
    expect(new Set(signals.map((s) => s.id)).size).toBe(3);
  });

  it("does NOT drop a session.unblocked notification for a session that also owes", () => {
    // That notification is written `sourceType: "system"` with `sourceId` = the
    // SESSION id (session-unblock-reactor.ts). Keying owed slots into the
    // proposal dedupe set by sourceId would silently swallow it — two different
    // pieces of news about one session, both the user's to see.
    const signals = unionNeedsYou({
      clusters: [],
      notifications: [
        notif({
          id: "n-unblock",
          sourceType: "system",
          sourceId: "sess-1",
          title: "Migration plan is unblocked",
        }),
      ],
      // The session it is about, as the router resolves it: its door.
      notificationContainers: new Map([
        [
          "n-unblock",
          {
            sessionId: "sess-1",
            sessionTitle: null,
            projectId: null,
            trackId: null,
          },
        ],
      ]),
      owedSlots: [owed({ sessionId: "sess-1" })],
    });
    // Both survive; their relative order is the recency rule's business.
    expect(signals.map((s) => s.kind).sort()).toEqual([
      "notification",
      "owed-slot",
    ]);
  });

  it("addresses the session and ids through the ONE casefold", () => {
    const signal = signalFromOwedSlot(
      owed({ sessionId: "sess-9", label: "  Stripe Restricted Key  " })
    );
    expect(signal.target).toEqual({ kind: "session", id: "sess-9" });
    // The id keys on the same normalization `attestOutput` matches with, so a
    // surface can round-trip it back into the slot doors.
    expect(signal.id).toBe(
      `slot:sess-9:${normalizeExpectedLabel("  Stripe Restricted Key  ")}`
    );
    // The TITLE is the declared label verbatim — not casefolded, not
    // capitalized at the call site.
    expect(signal.title).toBe("  Stripe Restricted Key  ");
  });

  it("carries NO class and NO lifetime — an obligation is not a decision", () => {
    const signal = signalFromOwedSlot(owed());
    expect(signal.class).toBeUndefined();
    expect(signal.lifetimeHours).toBeUndefined();
  });

  it("sorts an unstamped slot as the OLDEST, never as now", () => {
    // The sentinel maps to the epoch — never NaN (which loses every sort
    // comparison silently) and never "now" (which would fake it fresh).
    const signals = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [
        owed({ sessionId: "s-stamped", owedSince: "2020-01-01T00:00:00Z" }),
        owed({ sessionId: "s-unstamped", owedSince: "0000-00-00" }),
      ],
    });
    expect(signals.at(-1)!.target?.id).toBe("s-unstamped");
    expect(signals.at(-1)!.occurredAt.getTime()).toBe(0);
    expect(signals.at(-1)!.ageBucket).toBe("older");
  });

  it("counts owed slots into the total AND breaks them out as `blocked`", () => {
    // The badge shows `blocked` only (founder-settled); the header shows the
    // total. Both come from ONE query and one counting rule.
    const counted = countNeedsYou({
      distinctClusters: 4,
      clustersTruncated: false,
      clusters: [],
      notifications: [notif({ sourceType: "entity", sourceId: "c-1" })],
      notificationsTruncated: false,
      owedSlots: [owed({ sessionId: "a" }), owed({ sessionId: "b" })],
      owedTruncated: false,
    });
    expect(counted.needsYou).toBe(7);
    expect(counted.blocked).toBe(2);
  });

  it("the count equals the list length — the badge cannot disagree with its rows", () => {
    const clusters = [cluster()];
    const notifications = [notif({ sourceType: "entity", sourceId: "c-1" })];
    const owedSlots = [owed({ sessionId: "a" }), owed({ sessionId: "b" })];
    const listed = unionNeedsYou({ clusters, notifications, owedSlots });
    const counted = countNeedsYou({
      distinctClusters: clusters.length,
      clustersTruncated: false,
      clusters,
      notifications,
      notificationsTruncated: false,
      owedSlots,
      owedTruncated: false,
    });
    expect(counted.needsYou).toBe(listed.length);
  });

  it("the badge counts exactly the owed rows drawn outside the Review later fold", () => {
    // The input where "every week-old ask leaves the headline" and "a session
    // is never split" disagree: one session owing a fresh ask AND a week-old
    // one (the stale ask rides in the fresh card), beside a session whose only
    // ask is a week old (it folds into Review later).
    const now = new Date("2026-10-27T10:00:00Z");
    const fresh = new Date(now.getTime() - 3_600_000).toISOString();
    const stale = new Date(now.getTime() - 9 * 86_400_000).toISOString();
    const owedSlots = [
      owed({ sessionId: "mixed", label: "Fresh ask", owedSince: fresh }),
      owed({ sessionId: "mixed", label: "Week-old ask", owedSince: stale }),
      owed({ sessionId: "quiet", label: "Forgotten ask", owedSince: stale }),
    ];
    const listed = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots,
      now,
    });
    const rows = needsYouRows(listed);
    const drawnOutsideFold = [...rows.recent, ...rows.older]
      .flatMap((r) => (r.kind === "session" ? r.items : [r.signal]))
      .filter((s) => s.kind === "owed-slot").length;
    const counted = countNeedsYou({
      distinctClusters: 0,
      clustersTruncated: false,
      clusters: [],
      notifications: [],
      notificationsTruncated: false,
      owedSlots,
      owedTruncated: false,
      now,
    });
    expect(drawnOutsideFold).toBe(2);
    expect(counted.blocked).toBe(drawnOutsideFold);
    expect(counted.reviewLater).toBe(rows.reviewLaterCount);
  });

  it("breaks the number into its three parts, and the parts SUM to it", () => {
    // Governance said "16 decisions pending" beside a shell badge of 89 with
    // nothing on screen to reconcile them. The count now carries the parts; a
    // client reads each one and never derives a part by subtraction.
    const clusters = [cluster()];
    const counted = countNeedsYou({
      distinctClusters: 4,
      clustersTruncated: false,
      clusters,
      notifications: [
        notif({ id: "n-keep", sourceType: "entity", sourceId: "c-1" }),
        // Dropped by the dedupe — must NOT reach `notifications`.
        notif({ id: "n-prop", sourceType: "proposal", sourceId: "prop-1" }),
      ],
      notificationsTruncated: false,
      owedSlots: [owed({ sessionId: "a" }), owed({ sessionId: "b" })],
      owedTruncated: false,
    });
    expect(counted.decisions).toBe(4);
    expect(counted.notifications).toBe(1);
    expect(counted.blocked).toBe(2);
    expect(counted.needsYou).toBe(
      counted.decisions + counted.notifications + counted.blocked
    );
    // `distinct` means distinct CLUSTERS, not the union total it used to carry.
    expect(counted.distinct).toBe(counted.decisions);
    expect(counted.distinct).not.toBe(counted.needsYou);
  });

  it("a truncated owed page makes the number a FLOOR", () => {
    const counted = countNeedsYou({
      distinctClusters: 0,
      clustersTruncated: false,
      clusters: [],
      notifications: [],
      notificationsTruncated: false,
      owedSlots: [owed()],
      owedTruncated: true,
    });
    expect(counted.truncated).toBe(true);
  });
});

describe("review packages on needs-you rows (founder B-1)", () => {
  it("every row carries its package: a cluster its own, any other by its kind", () => {
    const signals = unionNeedsYou({
      clusters: [
        cluster({ proposalType: "assign_agent", targetType: "focus_session" }),
      ],
      notifications: [notif()],
      owedSlots: [owed()],
    });
    const byKind = Object.fromEntries(signals.map((s) => [s.kind, s.package]));
    expect(byKind).toEqual({
      "proposal-cluster": "hand-offs",
      notification: "questions",
      "owed-slot": "questions",
    });
  });

  it("a cluster forwards the package its collapse decided, never re-derives it", () => {
    const signal = signalFromCluster(cluster({ package: "knowledge" }));
    expect(signal.package).toBe("knowledge");
  });
});

describe("signal targets", () => {
  it("maps a known sourceType to an object-nav address", () => {
    expect(targetFromNotification("entity", "e-1")).toEqual({
      kind: "entity",
      id: "e-1",
    });
    expect(targetFromNotification("automation", "a-1")).toEqual({
      kind: "automation",
      id: "a-1",
    });
  });

  it("returns null rather than guessing a route for an unmapped sourceType", () => {
    expect(targetFromNotification("connector", "conn-1")).toBeNull();
    expect(targetFromNotification("entity", null)).toBeNull();
  });

  it("a sessionless cluster split by Review later is two rows, never one id twice", () => {
    const fresh = signalFromCluster(cluster());
    const later = signalFromCluster(
      cluster({
        reviewLater: true,
        sampleProposalIds: ["prop-9"],
        latestAt: new Date("2026-08-01T10:00:00Z"),
      })
    );
    expect(later.id).not.toBe(fresh.id);
    expect(later.groupKey).not.toBe(fresh.groupKey);
  });

  it("addresses a cluster by its sample proposal", () => {
    expect(signalFromCluster(cluster()).target).toEqual({
      kind: "proposal",
      id: "prop-1",
    });
  });

  it("titles a cluster through the vocabulary door, never a raw token", () => {
    const title = signalFromCluster(cluster()).title;
    expect(title).not.toContain("create");
    expect(title).toContain("Acme Corp");
  });

  it("carries the cluster's class AND lifetime onto the signal", () => {
    // An ephemeral cluster (a capability run) must reach the tray with the
    // countdown it needs; re-deriving the lifetime downstream is how a second
    // copy of CLASS_LIFETIME_HOURS gets written.
    const ephemeral = signalFromCluster(
      cluster({ proposalType: "capability.run", targetType: "capability" })
    );
    expect(ephemeral.class).toBe("ephemeral");
    expect(ephemeral.lifetimeHours).toBe(
      proposalClassFields("capability.run", "capability", null).lifetimeHours
    );

    // A never-expiring class carries an explicit null, not an absent field.
    const objectWork = signalFromCluster(cluster());
    expect(objectWork.class).toBe("objectWork");
    expect(objectWork.lifetimeHours).toBeNull();
  });

  it("leaves class/lifetime absent on a non-cluster signal", () => {
    const [signal] = unionNeedsYou({
      clusters: [],
      notifications: [notif()],
      owedSlots: [],
    });
    expect(signal.kind).toBe("notification");
    expect(signal.class).toBeUndefined();
    expect(signal.lifetimeHours).toBeUndefined();
  });
});

/**
 * REACHABILITY, not implementation.
 *
 * `blockedReason` / `why` / `claimedDone` exist so a surface can render the
 * three-layer disclosure (chip · resumption cue · the agent's claim) WITHOUT
 * re-fetching. Re-fetching was the alternative and it was rejected: the owed
 * door is reached through `floorLens`, which maps an absent workspace to `[]`
 * because `resolveScope` would otherwise fall back to the request header — a
 * rule whose own comment records it "has shipped broken twice". A client that
 * fetched the reason itself would have to reproduce that mapping.
 *
 * So the failure this pins is the one this repo keeps paying for: a field
 * declared on the wire, populated by nobody, rendering as permanently absent
 * while every type checks. Deleting either the projection in
 * `signalFromOwedSlot` or the fields on `OwedSlotSignalInput` must turn this
 * red — assert the VALUES arrive, never that the keys are declared.
 */
describe("owed-slot signals carry their disclosure fields", () => {
  it("projects blockedReason, why and claimedDone through to the signal", () => {
    const [signal] = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [
        {
          sessionId: "11111111-1111-4111-8111-111111111111",
          label: "Mint CROSS_REPO_TOKEN",
          owedSince: "2026-07-04T09:00:00.000Z",
          blockedReason: "credential",
          why: "Minting a PAT requires your GitHub identity.",
          claimedDone: false,
        },
      ],
    });

    expect(signal?.kind).toBe("owed-slot");
    expect(signal?.blockedReason).toBe("credential");
    expect(signal?.why).toBe("Minting a PAT requires your GitHub identity.");
    expect(signal?.claimedDone).toBe(false);
  });

  it("omits them when the slot never carried them, rather than inventing a reason", () => {
    const [signal] = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [
        {
          sessionId: "22222222-2222-4222-8222-222222222222",
          label: "Push synap-app",
          owedSince: "2026-07-04T09:00:00.000Z",
        },
      ],
    });

    // An absent reason must render as "no reason recorded", never as a guess.
    expect(signal).not.toHaveProperty("blockedReason");
    expect(signal).not.toHaveProperty("why");
    expect(signal).not.toHaveProperty("claimedDone");
  });

  it("projects sessionGoal through to the signal", () => {
    const [signal] = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [
        owed({
          sessionId: "33333333-3333-4333-8333-333333333333",
          sessionGoal: "Ship the relay tray",
        }),
      ],
    });

    expect(signal?.kind).toBe("owed-slot");
    expect(signal?.sessionGoal).toBe("Ship the relay tray");
  });

  it("omits sessionGoal when the session has none, rather than inventing one", () => {
    const signal = signalFromOwedSlot(owed({ sessionGoal: null }));
    expect(signal).not.toHaveProperty("sessionGoal");
  });

  /**
   * An ESCALATED CRITERION is a slot the human must GRADE, not a deliverable
   * the human can attest. A tray that cannot tell the two apart offers "I did
   * this", which marks the slot done while the criterion stays failing and the
   * session verdict never moves. `kind` was WITHHELD from this projection on
   * the reasoning that renderers draw icons from `category` — true of icons,
   * wrong about verbs.
   *
   * BOUNDARY: this pins the mapper. `listOwedSlots` → `OwedSlotSignalInput` is
   * a cast at the router (`routers/signals.ts:199,320`), and the shape parity
   * there is held by the compile-time `_OwedSlotFieldsClassified` floor, not by
   * this test.
   */
  it("projects the slot's own kind as `slotKind`, so a criterion is recognisable", () => {
    const [signal] = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [
        owed({
          sessionId: "44444444-4444-4444-8444-444444444444",
          kind: CRITERION_SLOT_KIND,
          blockedReason: "decision",
          why: 'Checked 2 times and still not passing — mark "Typecheck passes" pass or fail.',
        }),
      ],
    });

    // NOT `signal.kind` — that is the union discriminator and is "owed-slot".
    expect(signal?.kind).toBe("owed-slot");
    expect(signal?.slotKind).toBe(CRITERION_SLOT_KIND);
  });

  it("projects an ORDINARY slot's kind too, so the tray distinguishes by value not by presence", () => {
    const signal = signalFromOwedSlot(owed({ kind: "doc" }));
    expect(signal.slotKind).toBe("doc");
    // The distinguishing assertion: a tray keying on presence alone would treat
    // every slot as a criterion.
    expect(signal.slotKind).not.toBe(CRITERION_SLOT_KIND);
  });

  it("omits slotKind when the mirror carried none, rather than guessing a kind", () => {
    const signal = signalFromOwedSlot(owed());
    expect(signal).not.toHaveProperty("slotKind");
  });
});

describe("countNeedsYou — THE needs-you rule's REVIEW population (N1)", () => {
  it("sessions awaiting your review/close are part of the one sum, and ship as their own part", () => {
    const counted = countNeedsYou({
      distinctClusters: 2,
      clustersTruncated: false,
      clusters: [],
      notifications: [],
      notificationsTruncated: false,
      owedSlots: [],
      owedTruncated: false,
      reviewSessions: 3,
      reviewTruncated: false,
    });
    expect(counted.review).toBe(3);
    expect(counted.needsYou).toBe(5);
    expect(counted.needsYou).toBe(
      counted.decisions +
        counted.notifications +
        counted.blocked +
        counted.review
    );
  });

  it("a capped review scan makes the number a floor", () => {
    expect(
      countNeedsYou({
        distinctClusters: 0,
        clustersTruncated: false,
        clusters: [],
        notifications: [],
        notificationsTruncated: false,
        owedSlots: [],
        owedTruncated: false,
        reviewSessions: 100,
        reviewTruncated: true,
      }).truncated
    ).toBe(true);
  });
});

describe("access requests — pending issuers and app connection requests", () => {
  const NOW = new Date("2026-10-12T12:00:00Z");
  const accessRequests = {
    issuers: [
      {
        id: "iss-1",
        displayName: "auth.example.com",
        issuerUrl: "https://auth.example.com",
        createdAt: new Date("2026-10-12T08:00:00Z"),
      },
    ],
    applications: [
      {
        id: "req-1",
        displayName: "Acme CRM",
        requestedOrigin: "https://crm.acme.test",
        createdAt: new Date("2026-10-12T11:00:00Z"),
        expiresAt: new Date("2026-10-12T11:30:00Z"),
      },
    ],
  };

  it("each is ONE access-class row naming who asks, from where, with an honest door", () => {
    const signals = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [],
      accessRequests,
      now: NOW,
    });
    const [app, issuer] = signals;
    expect(issuer).toMatchObject({
      id: "access:issuer:iss-1",
      kind: "access-request",
      title: 'Connect Trusted issuer "auth.example.com"',
      target: { kind: "issuer", id: "iss-1" },
      category: "governance",
      class: "access",
      lifetimeHours: null,
      access: {
        subject: "issuer",
        name: "auth.example.com",
        from: "https://auth.example.com",
      },
      groupKey: null,
      repeatCount: 1,
    });
    // The door is the REQUEST (no app exists before approval), and the
    // countdown ends exactly at the handoff lease.
    expect(app).toMatchObject({
      target: { kind: "connection-request", id: "req-1" },
      title: 'Connect "Acme CRM"',
      access: { subject: "application", from: "https://crm.acme.test" },
      lifetimeHours: 0.5,
    });
  });

  it("`requests` is a part: the parts still sum to the one number, and it equals the rows", () => {
    const counted = countNeedsYou({
      distinctClusters: 1,
      clustersTruncated: false,
      clusters: [],
      notifications: [],
      notificationsTruncated: false,
      owedSlots: [owed()],
      owedTruncated: false,
      accessRequests,
    });
    expect(counted.requests).toBe(2);
    expect(counted.needsYou).toBe(
      counted.decisions +
        counted.notifications +
        counted.blocked +
        counted.review +
        counted.captures +
        counted.requests
    );
    expect(
      countNeedsYou({
        distinctClusters: 0,
        clustersTruncated: false,
        clusters: [],
        notifications: [],
        notificationsTruncated: false,
        owedSlots: [],
        owedTruncated: false,
        accessRequests,
        accessRequestsTruncated: true,
      }).truncated
    ).toBe(true);
  });

  it("the issuer's 'needs approval' NOTIFICATION is bell news, never a second needs-you row", () => {
    // Bug 1 (2026-10-12): the notification was the only trace of the ask —
    // no door, never cleared. The table row is the ask now.
    const issuerNotif = notif({
      id: "n-iss",
      type: "system.issuer_pending_approval",
      sourceType: "system",
      sourceId: "iss-1",
      title: "New external issuer needs approval",
    });
    const signals = unionNeedsYou({
      clusters: [],
      notifications: [issuerNotif],
      owedSlots: [],
      accessRequests,
      now: NOW,
    });
    expect(signals.filter((s) => s.kind === "notification")).toEqual([]);
    expect(
      countNeedsYou({
        distinctClusters: 0,
        clustersTruncated: false,
        clusters: [],
        notifications: [issuerNotif],
        notificationsTruncated: false,
        owedSlots: [],
        owedTruncated: false,
      }).notifications
    ).toBe(0);
  });

  it("a cluster carries its sampled member ids — what a batch decision acts on", () => {
    expect(signalFromCluster(cluster()).proposalIds).toEqual([
      "prop-1",
      "prop-2",
      "prop-3",
    ]);
  });
});

describe("space invites — an invite to another space of this pod (wave PQ)", () => {
  const NOW = new Date("2026-10-22T12:00:00Z");
  const invite = (
    over: Partial<SpaceInviteSignalInput> = {}
  ): SpaceInviteSignalInput => ({
    id: "inv-1",
    token: "tok-1",
    type: "workspace",
    role: "editor",
    workspaceId: "ws-2",
    spaceName: "Research",
    createdAt: new Date("2026-10-22T09:00:00Z"),
    expiresAt: new Date("2026-10-29T09:00:00Z"),
    ...over,
  });

  it("ONE decision row per open invite, named after its space, carrying what Accept and Decline act on", () => {
    const [row, ...rest] = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [],
      spaceInvites: [invite()],
      now: NOW,
    });
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      id: "invite:inv-1",
      kind: "space-invite",
      title: "Research",
      // Not a member yet: nothing to open before Accept.
      target: null,
      category: "governance",
      // The countdown ends at the invite's expiry (7 days).
      lifetimeHours: 168,
      invite: {
        id: "inv-1",
        token: "tok-1",
        role: "editor",
        scope: "workspace",
        spaceName: "Research",
      },
      groupKey: null,
      repeatCount: 1,
    });
  });

  it("a pod-wide invite names every space; a nameless space falls back to the noun", () => {
    const [pod, nameless] = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [],
      spaceInvites: [
        invite({
          id: "p",
          type: "pod",
          workspaceId: null,
          spaceName: null,
          createdAt: new Date("2026-10-22T11:00:00Z"),
        }),
        invite({
          id: "n",
          spaceName: "  ",
          createdAt: new Date("2026-10-22T10:00:00Z"),
        }),
      ],
      now: NOW,
    });
    expect(pod?.title).toBe(POD_WIDE_INVITE_TITLE);
    expect(nameless?.title).toBe(resolveObjectNoun("workspace"));
  });

  it("an expired invite is no row and no count (the pod refuses to accept it)", () => {
    const expired = invite({ expiresAt: new Date("2026-10-22T11:59:59Z") });
    expect(
      unionNeedsYou({
        clusters: [],
        notifications: [],
        owedSlots: [],
        spaceInvites: [expired],
        now: NOW,
      })
    ).toEqual([]);
    expect(
      countNeedsYou({
        distinctClusters: 0,
        clustersTruncated: false,
        clusters: [],
        notifications: [],
        notificationsTruncated: false,
        owedSlots: [],
        owedTruncated: false,
        spaceInvites: [expired],
        now: NOW,
      }).invites
    ).toBe(0);
  });

  it("`invites` is a part: the parts still sum to the one number, which equals the rows", () => {
    const spaceInvites = [invite(), invite({ id: "inv-2", token: "tok-2" })];
    const counted = countNeedsYou({
      distinctClusters: 1,
      clustersTruncated: false,
      clusters: [],
      notifications: [],
      notificationsTruncated: false,
      owedSlots: [owed()],
      owedTruncated: false,
      spaceInvites,
      now: NOW,
    });
    expect(counted.invites).toBe(2);
    expect(counted.needsYou).toBe(
      counted.decisions +
        counted.notifications +
        counted.blocked +
        counted.review +
        counted.captures +
        counted.requests +
        counted.invites
    );
    expect(
      unionNeedsYou({
        clusters: [],
        notifications: [],
        owedSlots: [],
        spaceInvites,
        now: NOW,
      }).length
    ).toBe(counted.invites);
    expect(
      countNeedsYou({
        distinctClusters: 0,
        clustersTruncated: false,
        clusters: [],
        notifications: [],
        notificationsTruncated: false,
        owedSlots: [],
        owedTruncated: false,
        spaceInvites,
        spaceInvitesTruncated: true,
        now: NOW,
      }).truncated
    ).toBe(true);
  });
});

describe("convertible goals — the pod's ONE Make them goals card (D-3)", () => {
  const NOW = new Date("2026-10-26T12:00:00Z");
  const input = (
    over: Partial<ConvertibleGoalsSignalInput> = {}
  ): ConvertibleGoalsSignalInput => ({
    rows: [
      {
        entityId: "e1",
        title: "Run a marathon",
        kind: "goal",
        spaceName: "Life OS",
        projectIds: [],
      },
      {
        entityId: "e2",
        title: "Grow revenue",
        kind: "objective",
        spaceName: "Enterprise OS",
        projectIds: ["p1"],
      },
    ],
    truncated: false,
    // Installed long ago: the card is still never folded into "Older".
    newestAt: new Date("2026-01-01T00:00:00Z"),
    ...over,
  });
  const noCount = {
    distinctClusters: 0,
    clustersTruncated: false,
    clusters: [],
    notifications: [],
    notificationsTruncated: false,
    owedSlots: [],
    owedTruncated: false,
  };

  it("ONE decision row however many entities, titled by the pod, carrying them all; no door", () => {
    const rows = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [],
      convertibleGoals: input(),
      now: NOW,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "convertible-goals",
      kind: "convertible-goals",
      title:
        "1 goal and 1 objective from Life OS and Enterprise OS can become goals",
      count: 1,
      target: null,
      category: "governance",
      lifetimeHours: null,
      ageBucket: "recent",
      groupKey: null,
      convertible: { entities: input().rows, truncated: false },
    });
  });

  it("no entity is no card and no count (OMIT)", () => {
    const none = input({ rows: [], newestAt: null });
    expect(
      unionNeedsYou({
        clusters: [],
        notifications: [],
        owedSlots: [],
        convertibleGoals: none,
        now: NOW,
      })
    ).toEqual([]);
    expect(
      countNeedsYou({ ...noCount, convertibleGoals: none }).convertible
    ).toBe(0);
  });

  it("`convertible` is a part of the one number: 1 for the card, never the entity count; a capped scan is no floor", () => {
    const counted = countNeedsYou({
      ...noCount,
      distinctClusters: 1,
      owedSlots: [owed()],
      convertibleGoals: input({ truncated: true }),
    });
    expect(counted.convertible).toBe(1);
    expect(counted.needsYou).toBe(
      counted.decisions +
        counted.notifications +
        counted.blocked +
        counted.review +
        counted.captures +
        counted.requests +
        counted.invites +
        counted.convertible
    );
    expect(counted.truncated).toBe(false);
  });
});

describe("needs-you rows carry their wait kind (status foundation)", () => {
  it("an owed slot's kind comes from its blocked reason, through the one map table", () => {
    expect(
      signalFromOwedSlot(owed({ blockedReason: "credential" })).waitKind
    ).toBe("access");
    expect(
      signalFromOwedSlot(owed({ blockedReason: "decision" })).waitKind
    ).toBe("decide");
    expect(
      signalFromOwedSlot(owed({ blockedReason: undefined })).waitKind
    ).toBe("answer");
  });

  it("a proposal cluster waits on your approval", () => {
    expect(signalFromCluster(cluster()).waitKind).toBe("approval");
  });
});
