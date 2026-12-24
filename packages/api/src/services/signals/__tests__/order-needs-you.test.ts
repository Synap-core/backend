/**
 * W2 "calm" — the ONE needs-you order, session blocks, notification folds,
 * the Older bucket, and the badge counting exactly the folded list.
 *
 * Every test drives the REAL union (`unionNeedsYou` / `countNeedsYou`) — a
 * hand-built array would let the ordering, the grouping and the count drift
 * apart, which is the defect this file exists to catch.
 */
import { describe, it, expect } from "vitest";
import {
  unionNeedsYou,
  countNeedsYou,
  foldNotifications,
  orderNeedsYou,
  signalFromCluster,
  signalFromNotification,
  signalFromOwedSlot,
  signalsFromDraftAsks,
  SIGNAL_UNIVERSAL_FIELDS,
  OLDER_AFTER_MS,
  type NotificationSignalInput,
  type OwedSlotSignalInput,
  type Signal,
} from "../needs-you-union.js";
import type { ProposalCluster } from "../../proposals/fingerprint.js";

const NOW = new Date("2026-09-28T12:00:00.000Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
const DAY = 24;

function cluster(fp: string, at: Date): ProposalCluster {
  return {
    fingerprint: fp,
    proposalType: "create",
    targetType: "entity",
    targetLabel: `Thing ${fp}`,
    count: 1,
    latestAt: at,
    sampleProposalIds: [`p-${fp}`],
    class: "objectWork",
    lifetimeHours: null,
  } as unknown as ProposalCluster;
}

function owed(sessionId: string, label: string, at: Date): OwedSlotSignalInput {
  return { sessionId, label, owedSince: at.toISOString() };
}

function notif(
  id: string,
  at: Date,
  over: Partial<NotificationSignalInput> = {}
): NotificationSignalInput {
  return {
    id,
    title: `Notification ${id}`,
    category: "ai",
    sourceType: "automation",
    sourceId: `auto-${id}`,
    // A type that is still a headline item: what an automation says is a
    // heads-up out of the headline since decision a93a7086 (Q9).
    type: "inbox.priority_item",
    createdAt: at,
    ...over,
  };
}

const ids = (signals: Signal[]) => signals.map((s) => s.id);

describe("needs-you order — newest first across kinds", () => {
  // The ordering TABLE: each row is a pair the OLD rule (owed first, oldest
  // first) and the NEW rule order differently — a row both rules agree on
  // would rule nothing out.
  const table: Array<{
    name: string;
    args: Parameters<typeof unionNeedsYou>[0];
    expected: string[];
  }> = [
    {
      name: "a fresh decision outranks a 2-week-old owed slot",
      args: {
        clusters: [cluster("fresh", ago(1))],
        notifications: [],
        owedSlots: [owed("s-old", "Old slot", ago(14 * DAY))],
      },
      expected: ["cluster:fresh", "slot:s-old:old slot"],
    },
    {
      name: "a fresh notification outranks a 3-day-old owed slot",
      args: {
        clusters: [],
        notifications: [notif("n1", ago(2))],
        owedSlots: [owed("s-3d", "Three days", ago(3 * DAY))],
      },
      expected: ["notification:n1", "slot:s-3d:three days"],
    },
    {
      name: "the newer of two owed slots on different sessions comes first",
      args: {
        clusters: [],
        notifications: [],
        owedSlots: [
          owed("s-a", "Older", ago(5 * DAY)),
          owed("s-b", "Newer", ago(1 * DAY)),
        ],
      },
      expected: ["slot:s-b:newer", "slot:s-a:older"],
    },
    {
      name: "a fresh owed slot still outranks an older decision",
      args: {
        clusters: [cluster("old", ago(4 * DAY))],
        notifications: [],
        owedSlots: [owed("s-new", "Fresh", ago(1))],
      },
      expected: ["slot:s-new:fresh", "cluster:old"],
    },
  ];
  for (const row of table) {
    it(row.name, () => {
      expect(ids(unionNeedsYou({ ...row.args, now: NOW }))).toEqual(
        row.expected
      );
    });
  }
});

describe("an ask blocking an open PR leads, oldest first, and is never folded", () => {
  const blocking = (
    sessionId: string,
    label: string,
    at: Date
  ): OwedSlotSignalInput => ({
    ...owed(sessionId, label, at),
    blocksOpenPr: true,
  });

  it("a 9-day-old blocker sorts above a fresh ask and stays in `recent`, not Review later", () => {
    const out = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [
        owed("s-fresh", "Fresh", ago(1)),
        blocking("s-pr", "Ship it?", ago(9 * DAY)),
      ],
      now: NOW,
    });
    expect(ids(out)).toEqual(["slot:s-pr:ship it?", "slot:s-fresh:fresh"]);
    const lead = out[0]!;
    expect(lead.blocksOpenPr).toBe(true);
    expect(lead.ageBucket).toBe("recent");
    expect(lead.reviewLater).toBeUndefined();
  });

  it("blockers go oldest first", () => {
    const out = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [
        blocking("s-b", "Newer", ago(2 * DAY)),
        blocking("s-a", "Older", ago(9 * DAY)),
        owed("s-c", "Free", ago(1)),
      ],
      now: NOW,
    });
    expect(ids(out)).toEqual([
      "slot:s-a:older",
      "slot:s-b:newer",
      "slot:s-c:free",
    ]);
  });

  it("a cluster filed in a session with an open PR blocks it too", () => {
    const c = {
      ...cluster("pr", ago(8 * DAY)),
      sessionId: "s-pr",
    } as ProposalCluster;
    const out = unionNeedsYou({
      clusters: [c],
      clusterSessions: new Map([
        ["s-pr", { title: "PR work", projectId: null }],
      ]),
      notifications: [],
      owedSlots: [owed("s-fresh", "Fresh", ago(1))],
      openPrSessionIds: new Set(["s-pr"]),
      now: NOW,
    });
    expect(out[0]!.blocksOpenPr).toBe(true);
    expect(out[0]!.ageBucket).toBe("recent");
  });

  it("an old ask that blocks no PR keeps today's behaviour: newest first, then Older", () => {
    const out = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [
        owed("s-old", "Old", ago(9 * DAY)),
        owed("s-fresh", "Fresh", ago(1)),
      ],
      now: NOW,
    });
    expect(ids(out)).toEqual(["slot:s-fresh:fresh", "slot:s-old:old"]);
    expect(out[1]!.ageBucket).toBe("older");
    expect(out.some((s) => s.blocksOpenPr)).toBe(false);
  });

  it("the whole session block of a blocker rises with it", () => {
    const out = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots: [
        owed("s-fresh", "Fresh", ago(1)),
        blocking("s-pr", "Blocks the PR", ago(9 * DAY)),
        owed("s-pr", "Same session, newer", ago(3)),
      ],
      now: NOW,
    });
    expect(out.slice(0, 2).map((s) => s.groupKey)).toEqual([
      "session:s-pr",
      "session:s-pr",
    ]);
    expect(out[0]!.id).toBe("slot:s-pr:blocks the pr");
  });
});

describe("session blocks are contiguous", () => {
  it("a session's rows sit together at its NEWEST row's position, newest first inside", () => {
    const signals = unionNeedsYou({
      clusters: [cluster("mid", ago(3))],
      notifications: [],
      owedSlots: [
        owed("s-1", "First", ago(1)),
        owed("s-1", "Second", ago(5)),
        owed("s-2", "Other", ago(4)),
      ],
      now: NOW,
    });
    // s-1's newest (1h) puts the whole block first, dragging its 5h slot
    // ahead of the 3h cluster and the 4h s-2 slot — contiguity over recency.
    expect(ids(signals)).toEqual([
      "slot:s-1:first",
      "slot:s-1:second",
      "cluster:mid",
      "slot:s-2:other",
    ]);
    expect(signals.map((s) => s.groupKey)).toEqual([
      "session:s-1",
      "session:s-1",
      "proposal-cluster:mid",
      "session:s-2",
    ]);
  });

  it("a cluster filed entirely under a READABLE session joins that session's block; a spanning one stays its own row", () => {
    const inS1 = {
      ...cluster("in-s1", ago(3)),
      sessionId: "s-1",
    } as ProposalCluster;
    const spanning = {
      ...cluster("span", ago(2)),
      sessionId: null,
    } as ProposalCluster;
    const signals = unionNeedsYou({
      clusters: [inS1, spanning],
      clusterSessions: new Map([
        ["s-1", { title: "Tracks-first", projectId: "p-1" }],
      ]),
      notifications: [],
      owedSlots: [owed("s-1", "First", ago(1)), owed("s-2", "Other", ago(4))],
      now: NOW,
    });
    expect(ids(signals)).toEqual([
      "slot:s-1:first",
      "cluster:in-s1@p-in-s1",
      "cluster:span",
      "slot:s-2:other",
    ]);
    expect(signals.map((s) => s.groupKey)).toEqual([
      "session:s-1",
      "session:s-1",
      "proposal-cluster:span",
      "session:s-2",
    ]);
    const joined = signals.find((s) => s.id === "cluster:in-s1@p-in-s1")!;
    expect(joined.sessionTitle).toBe("Tracks-first");
    expect(joined.sessionProjectId).toBe("p-1");
  });

  it("a cluster whose session the viewer CANNOT read stays a plain row — no key, no name", () => {
    const hidden = {
      ...cluster("hidden", ago(3)),
      sessionId: "s-private",
    } as ProposalCluster;
    const [row] = unionNeedsYou({
      clusters: [hidden],
      clusterSessions: new Map(), // the read floor returned nothing for it
      notifications: [],
      owedSlots: [],
      now: NOW,
    });
    expect(row!.groupKey).toBe("proposal-cluster:hidden");
    expect("sessionTitle" in row!).toBe(false);
    expect("sessionProjectId" in row!).toBe(false);
  });

  it("a session's draft-asks row carries the session key", () => {
    const [row] = signalsFromDraftAsks(
      {
        slots: [owed("d-1", "Pick", ago(2))],
        starterNames: new Map(),
      },
      NOW
    );
    expect(row!.groupKey).toBe("session:d-1");
  });

  it("every groupKey appears as ONE run in the list (derived over a busy fixture)", () => {
    const owedSlots: OwedSlotSignalInput[] = [];
    for (let s = 0; s < 6; s++)
      for (let k = 0; k < 3; k++)
        owedSlots.push(owed(`s-${s}`, `L${k}`, ago(s * 7 + k * 13)));
    const signals = unionNeedsYou({
      clusters: [cluster("a", ago(2)), cluster("b", ago(20))],
      notifications: [notif("n", ago(9))],
      owedSlots,
      now: NOW,
    });
    // Non-vacuity: the fixture really interleaves blocks by time.
    expect(signals.length).toBe(21);
    const seen = new Set<string>();
    let prev: string | null = null;
    for (const s of signals) {
      const key = `${s.ageBucket}|${s.groupKey ?? s.id}`;
      if (key !== prev) {
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      }
      prev = key;
    }
  });
});

describe("notification folds", () => {
  it("the same (type, target) raised N times is ONE row with repeatCount N, carrying the newest", () => {
    const rows = [
      notif("old", ago(10), { sourceId: "auto-1" }),
      notif("new", ago(1), { sourceId: "auto-1" }),
      notif("mid", ago(5), { sourceId: "auto-1" }),
      notif("other", ago(2), { sourceId: "auto-2" }),
    ];
    const signals = unionNeedsYou({
      clusters: [],
      notifications: rows,
      owedSlots: [],
      now: NOW,
    });
    expect(ids(signals)).toEqual(["notification:new", "notification:other"]);
    expect(signals.map((s) => s.repeatCount)).toEqual([3, 1]);
  });

  it("a different type on the same target is NOT the same news", () => {
    const folded = foldNotifications([
      notif("a", ago(1), { sourceId: "x", type: "automation.notification" }),
      notif("b", ago(2), { sourceId: "x", type: "automation.broken" }),
    ]);
    expect(folded).toHaveLength(2);
  });

  it("targetless rows never fold together", () => {
    const folded = foldNotifications([
      notif("a", ago(1), { sourceId: null }),
      notif("b", ago(2), { sourceId: null }),
    ]);
    expect(folded.map((f) => f.repeatCount)).toEqual([1, 1]);
  });
});

describe("age bucket", () => {
  it("older than 7 days is `older`; the boundary itself is `recent`", () => {
    const at = (ms: number) =>
      signalFromOwedSlot(owed("s", "x", new Date(NOW.getTime() - ms)), NOW)
        .ageBucket;
    expect(at(OLDER_AFTER_MS)).toBe("recent");
    expect(at(OLDER_AFTER_MS + 1)).toBe("older");
    expect(at(0)).toBe("recent");
  });

  it("every recent row precedes every older row, whatever the kind", () => {
    const signals = unionNeedsYou({
      clusters: [cluster("old-decision", ago(9 * DAY))],
      notifications: [notif("n-old", ago(8 * DAY))],
      owedSlots: [
        owed("s-1", "Recent", ago(6 * DAY)),
        owed("s-1", "Ancient", ago(20 * DAY)),
      ],
      now: NOW,
    });
    expect(signals.map((s) => s.ageBucket)).toEqual([
      "recent",
      "recent",
      "older",
      "older",
    ]);
    // s-1 straddles the boundary, and a session appears ONCE: its whole block
    // takes its NEWEST row's bucket, so the ancient slot rides up with it.
    expect(signals.slice(0, 2).map((s) => s.id)).toEqual([
      "slot:s-1:recent",
      "slot:s-1:ancient",
    ]);
  });

  it("only session blocks are lifted — an old cluster or notification stays older", () => {
    const signals = unionNeedsYou({
      clusters: [cluster("old-decision", ago(9 * DAY))],
      notifications: [],
      owedSlots: [
        owed("s-9", "Only old", ago(10 * DAY)),
        owed("s-1", "Fresh", ago(1)),
      ],
      now: NOW,
    });
    const bucket = Object.fromEntries(signals.map((s) => [s.id, s.ageBucket]));
    expect(bucket).toEqual({
      "slot:s-1:fresh": "recent",
      "cluster:old-decision": "older",
      "slot:s-9:only old": "older",
    });
  });
});

describe("count counts exactly the folded list", () => {
  it("count.needsYou === list length, over folds, drafts, pointers and dedupe", () => {
    const clusters = [cluster("c1", ago(1)), cluster("c2", ago(30 * DAY))];
    const notifications = [
      notif("r1", ago(1), { sourceId: "auto-1" }),
      notif("r2", ago(3), { sourceId: "auto-1" }),
      notif("r3", ago(4), { sourceId: "auto-1" }),
      notif("solo", ago(2), { sourceId: "auto-9" }),
      // dropped by the proposal dedupe
      notif("prop", ago(2), { sourceType: "proposal", sourceId: "p-c1" }),
    ];
    const owedSlots = [
      owed("s-1", "A", ago(2)),
      // 9 days old, but its session still owes A: it rides in that card.
      owed("s-1", "B", ago(9 * DAY)),
      // 9 days old, alone in its session: folded into Review later.
      owed("s-2", "C", ago(9 * DAY)),
    ];
    const draftAsks = {
      slots: [owed("d-1", "Q1", ago(1)), owed("d-1", "Q2", ago(2))],
      starterNames: new Map<string, string>(),
    };
    const listed = unionNeedsYou({
      clusters,
      notifications,
      owedSlots,
      draftAsks,
      openQuestionSessionIds: new Set(),
      now: NOW,
    });
    const counted = countNeedsYou({
      // The list's clock: an owed ask 7+ days old is in Review later.
      now: NOW,
      distinctClusters: clusters.length,
      clustersTruncated: false,
      clusters,
      notifications,
      notificationsTruncated: false,
      owedSlots,
      owedTruncated: false,
      openQuestionSessionIds: new Set(),
      draftAsks,
    });
    // Non-vacuity: the fold really happened (3 rows became 1).
    expect(listed.find((s) => s.id === "notification:r1")?.repeatCount).toBe(3);
    expect(counted.notifications).toBe(2);
    // A 9-day owed ask is in Review later (founder, 2026-10-26) unless its
    // session's card still holds a fresh row (a session is never split):
    // listed in its fold, out of the headline — the count says so, row for row.
    const later = listed.filter((s) => s.reviewLater);
    expect(later.map((s) => s.title)).toEqual(["C"]);
    expect(counted.reviewLater).toBe(later.length);
    expect(counted.needsYou).toBe(listed.length - later.length);
  });
});

describe("universal signal fields reach every producer", () => {
  it("every producer sets groupKey, ageBucket and repeatCount (derived from the classification)", () => {
    const produced: Signal[] = [
      signalFromCluster(cluster("c", ago(1)), NOW),
      signalFromNotification(notif("n", ago(1)), NOW),
      signalFromOwedSlot(owed("s", "x", ago(1)), NOW),
      ...signalsFromDraftAsks(
        { slots: [owed("d", "y", ago(1))], starterNames: new Map() },
        NOW
      ),
    ];
    // Non-vacuity: the classification names the three new fields.
    expect(SIGNAL_UNIVERSAL_FIELDS).toEqual(
      expect.arrayContaining(["groupKey", "ageBucket", "repeatCount"])
    );
    for (const s of produced)
      for (const f of SIGNAL_UNIVERSAL_FIELDS)
        expect(s, `${s.kind}.${String(f)}`).toHaveProperty(f);
  });

  it("orderNeedsYou is total: same input, any permutation, same output", () => {
    const base = unionNeedsYou({
      clusters: [cluster("a", ago(1)), cluster("b", ago(1))],
      notifications: [notif("n", ago(1))],
      owedSlots: [owed("s", "x", ago(1))],
      now: NOW,
    });
    expect(ids(orderNeedsYou([...base].reverse()))).toEqual(ids(base));
  });
});

describe("project REVIEW sessions — listed and counted as ONE population (W2 review)", () => {
  it("each review session is a `session-review` row in its session's block, and the count counts exactly those rows", () => {
    const reviewSessions = [
      { id: "s-r", title: "Ship v2", goal: "Ship v2", updatedAt: ago(1) },
      {
        id: "s-q",
        title: null,
        goal: "Close Q3 books",
        updatedAt: ago(9 * DAY),
      },
    ];
    const owedSlots = [owed("s-r", "Sign off", ago(2))];
    const listed = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots,
      reviewSessions,
      now: NOW,
    });
    const review = listed.filter((s) => s.kind === "session-review");
    expect(review.map((s) => s.title)).toEqual(["Ship v2", "Close Q3 books"]);
    // Grouped with what the same session owes.
    expect(listed.slice(0, 2).map((s) => s.groupKey)).toEqual([
      "session:s-r",
      "session:s-r",
    ]);
    expect(review[1]!.ageBucket).toBe("older");
    const counted = countNeedsYou({
      // The list's clock: an owed ask 7+ days old is in Review later.
      now: NOW,
      distinctClusters: 0,
      clustersTruncated: false,
      clusters: [],
      notifications: [],
      notificationsTruncated: false,
      owedSlots,
      owedTruncated: false,
      reviewSessions: reviewSessions.length,
    });
    expect(counted.review).toBe(2);
    expect(counted.needsYou).toBe(listed.length);
  });
});
