/**
 * The PURE rules of pod hygiene — the retire verdict, the merge pick, the pack
 * item builder, the pack owner rule and the diagnose section.
 *
 * Fixture rows are chosen where the candidate rules DISAGREE: a twin whose
 * survivor would be the row itself; a namesake in ANOTHER workspace (the engine
 * would refuse to pair it); a view-only dependency (refuse WITHOUT a merge);
 * an agent-authored proposal with no subject (no owner, never a guess).
 */

import { describe, it, expect } from "vitest";
import {
  decideRetirement,
  pickMergeSuggestion,
  mergeSuggestionToOp,
  type RetireProfileRow,
  type RetireDependents,
} from "../retire-profile.js";
import {
  buildCleanupPackItems,
  buildCleanupPackSummary,
  isSupersedable,
  suppressedRefs,
  acceptedRefsOf,
  packOrigin,
  REFUSED_SETTLE_DAYS,
  REJECTED_PACK_SILENCE_DAYS,
  type CleanupCandidate,
  type PackRow,
} from "../cleanup-pack.js";
import {
  CLEANUP_PACK_SCHEMA,
  KEEP_DAYS,
  MAX_ASKS_PER_PACK,
  MAX_ITEMS_PER_ACTION,
  MAX_ITEMS_PER_PACK,
  SUPERSEDE_AFTER_DAYS,
  maxItemsForAction,
  stableItemRef,
  type CleanupPackItemV2,
} from "@synap-core/types/pod-hygiene";
import { retireReviewRows } from "../retire-profile.js";
import { snapshotDrifted } from "../actions/registry.js";
import { summarizeSchemaHygiene } from "../../diagnose/schema-hygiene.js";

const d = (iso: string) => new Date(iso);

function row(
  p: Partial<RetireProfileRow> & { id: string; slug: string }
): RetireProfileRow {
  return {
    displayName: p.slug,
    scope: "workspace",
    workspaceId: "ws-1",
    userId: null,
    profileKind: "kind",
    isActive: true,
    uiHints: {},
    createdAt: d("2026-08-01T00:00:00Z"),
    ...p,
  };
}

const NONE: RetireDependents = {
  entities: 0,
  liveFacets: 0,
  views: 0,
  automations: 0,
  profileRelations: 0,
};

describe("decideRetirement", () => {
  it("retires a kind nothing uses", () => {
    expect(decideRetirement(row({ id: "p", slug: "probe" }), NONE, [])).toEqual(
      {
        verdict: "retirable",
      }
    );
  });

  it("never retires a system row, even with zero dependents", () => {
    expect(
      decideRetirement(
        row({ id: "p", slug: "task", scope: "system" }),
        NONE,
        []
      )
    ).toEqual({ verdict: "system" });
  });

  it("refuses a kind with records AND suggests a merge (D5)", () => {
    const profile = row({
      id: "p",
      slug: "project",
      createdAt: d("2026-08-02T00:00:00Z"),
    });
    const twin = row({
      id: "t",
      slug: "project",
      scope: "system",
      workspaceId: null,
    });
    const decision = decideRetirement(profile, { ...NONE, entities: 3 }, [
      twin,
    ]);
    expect(decision.verdict).toBe("refused");
    if (decision.verdict !== "refused") return;
    expect(decision.reasons[0]).toMatch(/3 record/);
    expect(decision.mergeSuggestion).toEqual({
      op: "dedupeProfileRows",
      slug: "project",
      canonical: "system",
      canonicalProfileId: "t",
    });
  });

  it("refuses a view-only dependency WITHOUT suggesting a merge", () => {
    const decision = decideRetirement(
      row({ id: "p", slug: "brand" }),
      { ...NONE, views: 1 },
      [row({ id: "o", slug: "brand-2", displayName: "brand" })]
    );
    expect(decision).toMatchObject({
      verdict: "refused",
      mergeSuggestion: null,
    });
  });

  it("counts an automation only when it is not null (slug kept live by a twin)", () => {
    expect(
      decideRetirement(
        row({ id: "p", slug: "x" }),
        { ...NONE, automations: null },
        []
      ).verdict
    ).toBe("retirable");
    expect(
      decideRetirement(
        row({ id: "p", slug: "x" }),
        { ...NONE, automations: 2 },
        []
      ).verdict
    ).toBe("refused");
  });

  it("reports an already retired row", () => {
    expect(
      decideRetirement(row({ id: "p", slug: "x", isActive: false }), NONE, [])
        .verdict
    ).toBe("already_retired");
  });
});

describe("pickMergeSuggestion", () => {
  it("refuses a twin collapse whose survivor would be the row being retired", () => {
    const profile = row({
      id: "p",
      slug: "k",
      createdAt: d("2026-07-01T00:00:00Z"),
    });
    const younger = row({
      id: "y",
      slug: "k",
      createdAt: d("2026-08-01T00:00:00Z"),
    });
    const { suggestion, reason } = pickMergeSuggestion(profile, [younger]);
    expect(suggestion).toBeNull();
    expect(reason).toMatch(/would keep/);
  });

  it("picks the earliest twin when no system row exists", () => {
    const profile = row({
      id: "p",
      slug: "k",
      createdAt: d("2026-08-01T00:00:00Z"),
    });
    const older = row({
      id: "o",
      slug: "k",
      createdAt: d("2026-07-01T00:00:00Z"),
    });
    expect(pickMergeSuggestion(profile, [older]).suggestion).toEqual({
      op: "dedupeProfileRows",
      slug: "k",
      canonical: "earliest",
      canonicalProfileId: "o",
    });
  });

  it("merges into a same-name kind ONLY in the same scope and workspace", () => {
    const profile = row({
      id: "p",
      slug: "invoice-v2",
      displayName: "Invoice",
    });
    const elsewhere = row({
      id: "e",
      slug: "invoice",
      displayName: "invoice",
      workspaceId: "ws-2",
    });
    expect(pickMergeSuggestion(profile, [elsewhere]).suggestion).toBeNull();
    const here = row({ id: "h", slug: "invoice", displayName: " Invoice " });
    expect(pickMergeSuggestion(profile, [elsewhere, here]).suggestion).toEqual({
      op: "mergeInto",
      fromSlug: "invoice-v2",
      intoSlug: "invoice",
      intoProfileId: "h",
    });
  });

  it("ignores inactive and role rows", () => {
    const profile = row({ id: "p", slug: "k" });
    expect(
      pickMergeSuggestion(profile, [
        row({ id: "a", slug: "k", isActive: false }),
        row({ id: "b", slug: "k", profileKind: "role" }),
      ]).suggestion
    ).toBeNull();
  });

  it("maps a suggestion onto ONE engine op keyed by the proposal", () => {
    expect(
      mergeSuggestionToOp(
        { op: "mergeInto", fromSlug: "a", intoSlug: "b", intoProfileId: "x" },
        "prop-1"
      )
    ).toEqual({
      op: "mergeInto",
      opKey: "pod-hygiene.merge.prop-1",
      fromSlugs: ["a"],
      intoSlug: "b",
    });
  });
});

const NOW_V2 = d("2026-09-14T00:00:00Z");
const daysAgo = (n: number) => new Date(NOW_V2.getTime() - n * 86_400_000);

/** A valid schema-2 item (the shared reader rejects anything else). */
function v2item(
  action: CleanupPackItemV2["action"],
  id: string,
  idleDays = 40
): CleanupPackItemV2 {
  const isSession = action === "close_session";
  return {
    ref: stableItemRef(action, id),
    action,
    subject: { kind: isSession ? "session" : "kind", id, name: id },
    evidence: {
      createdAt: daysAgo(idleDays + 10).toISOString(),
      lastActivityAt: isSession ? daysAgo(idleDays).toISOString() : null,
    },
    reversible: false,
    risk: "low",
    snapshot: { updatedAt: daysAgo(idleDays).toISOString() },
  };
}

describe("cleanup pack v2 items", () => {
  const cand = (item: CleanupPackItemV2): CleanupCandidate => ({
    item,
    ownerUserId: "u1",
  });

  it("caps per action AND per pack, longest-idle first, and counts every cut", () => {
    const sessions = Array.from({ length: MAX_ITEMS_PER_ACTION + 4 }, (_, i) =>
      cand(v2item("close_session", `s${i}`, 40 + i))
    );
    const kinds = Array.from({ length: MAX_ITEMS_PER_ACTION + 2 }, (_, i) =>
      cand(v2item("retire_profile", `k${i}`, 40 + i))
    );
    const { items, truncated } = buildCleanupPackItems([...sessions, ...kinds]);
    const kept = (a: string) => items.filter((i) => i.action === a).length;

    expect(items.length).toBeLessThanOrEqual(MAX_ITEMS_PER_PACK);
    expect(kept("close_session")).toBe(MAX_ITEMS_PER_ACTION);
    expect(truncated.close_session).toBe(4);
    expect(truncated.retire_profile).toBe(
      kinds.length - kept("retire_profile")
    );
    expect(items[0]!.subject.id).toBe(`s${MAX_ITEMS_PER_ACTION + 3}`);
    expect(
      items.every((i) => i.ref === stableItemRef(i.action, i.subject.id))
    ).toBe(true);
  });

  it("a light action (add_link) may fill the whole judged pack; a heavy one keeps the smaller cap", () => {
    expect(maxItemsForAction("add_link")).toBe(MAX_ITEMS_PER_PACK);
    expect(maxItemsForAction("merge_entities")).toBe(MAX_ITEMS_PER_ACTION);
    expect(maxItemsForAction("close_session")).toBe(MAX_ITEMS_PER_ACTION);
  });

  it("an agent's order is kept: as-filed cuts the TAIL and names the cut refs, in filing order", () => {
    // Newest first on purpose: the cron's oldest-first order would cut the
    // newest, the filed order must cut the last ones named instead.
    const link = (i: number): CleanupCandidate => ({
      item: {
        ...v2item("retire_profile", `l${i}`, 40 + i),
        action: "add_link",
        ref: stableItemRef("add_link", `l${i}`),
      } as unknown as CleanupCandidate["item"],
      ownerUserId: "u1",
    });
    const links = Array.from({ length: MAX_ITEMS_PER_PACK + 4 }, (_, i) =>
      link(i)
    );
    const { items, truncated, cutRefs } = buildCleanupPackItems(
      links,
      "as-filed"
    );

    expect(items).toHaveLength(MAX_ITEMS_PER_PACK);
    expect(items.map((i) => i.subject.id)).toEqual(
      links.slice(0, MAX_ITEMS_PER_PACK).map((c) => c.item.subject.id)
    );
    expect(truncated.add_link).toBe(4);
    expect(cutRefs).toEqual(
      links.slice(MAX_ITEMS_PER_PACK).map((c) => c.item.ref)
    );

    // The cron's default is unchanged: longest-idle first.
    const cron = buildCleanupPackItems(links);
    expect(cron.items[0]!.subject.id).toBe(`l${MAX_ITEMS_PER_PACK + 3}`);
  });

  it("asks ride their own budget: a backlog of MAX_ASKS_PER_PACK beside a FULL judged pack, the rest counted (Q8)", () => {
    const ask = (i: number): CleanupPackItemV2 => ({
      ...v2item("withdraw_ask", `a${i}`, 10 + i),
      ref: stableItemRef("withdraw_ask", `a${i}`, "k"),
      subject: { kind: "session", id: `a${i}`, name: `a${i}` },
      slot: { key: "k" },
    });
    // More of every kind than fits: the judged actions fill the judged
    // budget before the asks are counted, then the asks after them.
    const sessions = Array.from({ length: MAX_ITEMS_PER_ACTION + 4 }, (_, i) =>
      cand(v2item("close_session", `s${i}`, 40 + i))
    );
    const kinds = Array.from({ length: MAX_ITEMS_PER_ACTION + 2 }, (_, i) =>
      cand(v2item("retire_profile", `k${i}`, 40 + i))
    );
    const asks = Array.from({ length: MAX_ASKS_PER_PACK + 7 }, (_, i) =>
      cand(ask(i))
    );
    const { items, truncated } = buildCleanupPackItems([
      ...asks,
      ...sessions,
      ...kinds,
    ]);
    const kept = (a: string) => items.filter((i) => i.action === a).length;

    expect(kept("withdraw_ask")).toBe(MAX_ASKS_PER_PACK);
    expect(truncated.withdraw_ask).toBe(7);
    // The asks cost the judged items nothing: the pack still holds a full
    // MAX_ITEMS_PER_PACK of them, as it would with no ask at all.
    expect(items.length - kept("withdraw_ask")).toBe(MAX_ITEMS_PER_PACK);
    expect(kept("close_session")).toBe(MAX_ITEMS_PER_ACTION);
    expect(kept("retire_profile")).toBe(
      MAX_ITEMS_PER_PACK - MAX_ITEMS_PER_ACTION
    );
    // Longest-idle asks first.
    expect(items.find((i) => i.action === "withdraw_ask")!.subject.id).toBe(
      `a${MAX_ASKS_PER_PACK + 6}`
    );
  });

  it("titles the pack through the shared vocabulary clause", () => {
    expect(
      buildCleanupPackSummary([
        v2item("close_session", "a"),
        v2item("close_session", "b"),
        v2item("retire_profile", "k"),
      ])
    ).toBe("Tidy your pod: Close 2 idle jobs, retire 1 unused kind");
  });
});

describe("don't-nag rule (suppressedRefs)", () => {
  const S = stableItemRef("close_session", "s1");
  const K = stableItemRef("retire_profile", "k1");
  function pack(p: {
    status: string;
    reviewedAt?: Date | null;
    createdAt?: Date;
    extra?: Record<string, unknown>;
  }): PackRow {
    return {
      status: p.status,
      createdAt: p.createdAt ?? daysAgo(2),
      reviewedAt: p.reviewedAt ?? null,
      data: {
        schema: CLEANUP_PACK_SCHEMA,
        items: [v2item("close_session", "s1"), v2item("retire_profile", "k1")],
        ...p.extra,
      },
    };
  }
  const reasons = (rows: PackRow[]) =>
    Object.fromEntries(suppressedRefs(rows, NOW_V2));

  it("an open pack suppresses its items until it is supersedable", () => {
    expect(reasons([pack({ status: "pending" })])).toEqual({
      [S]: "open",
      [K]: "open",
    });
    const old = pack({
      status: "pending",
      createdAt: daysAgo(SUPERSEDE_AFTER_DAYS + 1),
    });
    expect(isSupersedable(old, NOW_V2)).toBe(true);
    expect(reasons([old])).toEqual({});
  });

  it("Leave out is a keep for KEEP_DAYS of the item's SUBJECT kind", () => {
    const leftOutBoth = {
      dispositions: { [S]: { status: "reject" }, [K]: { status: "reject" } },
    };
    // Past the session window, inside the kind window: the two diverge.
    const between = KEEP_DAYS.session + 1;
    expect(between).toBeLessThan(KEEP_DAYS.kind);
    expect(
      reasons([
        pack({
          status: "approved",
          reviewedAt: daysAgo(between),
          extra: leftOutBoth,
        }),
      ])
    ).toEqual({ [K]: "kept" });
  });

  it("a refused outcome settles for REFUSED_SETTLE_DAYS, then is proposed again", () => {
    const refusedK = { outcomes: { [K]: { outcome: "refused", reason: "x" } } };
    expect(
      reasons([
        pack({
          status: "approved",
          reviewedAt: daysAgo(REFUSED_SETTLE_DAYS - 1),
          extra: refusedK,
        }),
      ])
    ).toEqual({ [K]: "refused" });
    expect(
      reasons([
        pack({
          status: "approved",
          reviewedAt: daysAgo(REFUSED_SETTLE_DAYS + 1),
          extra: refusedK,
        }),
      ])
    ).toEqual({});
    // A legacy outcomes ARRAY names no id-keyed ref.
    expect(
      reasons([
        pack({
          status: "approved",
          reviewedAt: daysAgo(1),
          extra: { outcomes: [{ ref: K, outcome: "refused" }] },
        }),
      ])
    ).toEqual({});
  });

  it("a pack rejected whole silences every item for REJECTED_PACK_SILENCE_DAYS", () => {
    expect(
      reasons([
        pack({
          status: "rejected",
          reviewedAt: daysAgo(REJECTED_PACK_SILENCE_DAYS - 1),
        }),
      ])
    ).toEqual({ [S]: "rejectedPack", [K]: "rejectedPack" });
    expect(
      reasons([
        pack({
          status: "rejected",
          reviewedAt: daysAgo(REJECTED_PACK_SILENCE_DAYS + 1),
        }),
      ])
    ).toEqual({});
  });

  it("an expired or withdrawn pack buys no silence — even one whose withdraw stamped reviewedAt", () => {
    const leftOut = { dispositions: { [S]: { status: "reject" } } };
    expect(
      reasons([pack({ status: "expired", reviewedAt: null, extra: leftOut })])
    ).toEqual({});
    expect(
      reasons([
        pack({ status: "withdrawn", reviewedAt: daysAgo(1), extra: leftOut }),
      ])
    ).toEqual({});
  });

  it("a legacy v1 pack (positional refs) suppresses nothing", () => {
    const v1: PackRow = {
      status: "pending",
      createdAt: daysAgo(1),
      reviewedAt: null,
      data: {
        items: [
          {
            ref: "$item0",
            action: "close_session",
            targetId: "s1",
            label: "Old",
            reason: "x",
          },
        ],
      },
    };
    expect(reasons([v1])).toEqual({});
  });
});

describe("review card copy (M1 / M2)", () => {
  it("a retire card shows every dependent count, and says why automations were not counted", () => {
    const rows = retireReviewRows({
      entities: 0,
      liveFacets: 0,
      views: 0,
      automations: null,
      profileRelations: 2,
    });
    expect(rows.records_using_it).toBe(0);
    expect(rows.relation_types_on_it).toBe(2);
    expect(String(rows.automations_triggered_by_it)).toMatch(/Not counted/);
  });
});

describe("summarizeSchemaHygiene", () => {
  const empty = {
    zeroEntityKinds: [],
    duplicateRelationDefs: [],
    neverRunAutomations: [],
    staleWorkSessions: { total: 0, oldestUpdatedAt: null },
    oldObjectWorkProposals: {
      total: 0,
      oldestCreatedAt: null,
      scanCapped: false,
    },
  };

  it("is ok when there is nothing to tidy", () => {
    expect(summarizeSchemaHygiene(empty, []).status).toBe("ok");
  });

  it("names every finding and marks a capped proposal scan as a floor", () => {
    const section = summarizeSchemaHygiene(
      {
        ...empty,
        zeroEntityKinds: [
          {
            profileId: "p",
            slug: "probe",
            displayName: "Probe",
            scope: "workspace",
            workspaceId: "ws",
          },
        ],
        oldObjectWorkProposals: {
          total: 2,
          oldestCreatedAt: "2026-07-21T00:00:00Z",
          scanCapped: true,
        },
      },
      [{ slug: "project", rows: [] }]
    );
    expect(section.key).toBe("schema_hygiene");
    expect(section.status).toBe("attention");
    expect(section.headline).toMatch(/1 kind\(s\) with no records/);
    expect(section.headline).toMatch(/1 kind slug\(s\) held by several rows/);
    expect(section.headline).toMatch(/2\+ proposal\(s\)/);
  });
});

// ── cleanup pack v3 (pod health W2): accepted, reverted, origin, drift ───────

describe("v3 don't-nag arms: accepted has no expiry, an undo is a keep", () => {
  const S = stableItemRef("close_session", "s1");
  const K = stableItemRef("retire_profile", "k1");
  const row = (p: {
    status: string;
    reviewedAt?: Date | null;
    createdAt?: Date;
    extra?: Record<string, unknown>;
  }): PackRow => ({
    status: p.status,
    createdAt: p.createdAt ?? daysAgo(2),
    reviewedAt: p.reviewedAt ?? null,
    data: {
      schema: 3,
      items: [v2item("close_session", "s1"), v2item("retire_profile", "k1")],
      ...p.extra,
    },
  });
  const reasons = (rows: PackRow[]) =>
    Object.fromEntries(suppressedRefs(rows, NOW_V2));
  const acceptedS = {
    dispositions: { [S]: { status: "reject", reasonCode: "accepted" } },
  };

  it("an item left out as accepted is kept forever, in any pack status", () => {
    const longAgo = daysAgo(KEEP_DAYS.kind * 10);
    for (const status of ["approved", "rejected", "withdrawn", "expired"]) {
      expect(
        reasons([
          row({
            status,
            reviewedAt: longAgo,
            createdAt: longAgo,
            extra: acceptedS,
          }),
        ])[S],
        status
      ).toBe("kept");
    }
    // A plain left-out of the same age is not: only `accepted` has no expiry.
    expect(
      reasons([
        row({
          status: "approved",
          reviewedAt: longAgo,
          extra: { dispositions: { [S]: { status: "reject" } } },
        }),
      ])
    ).toEqual({});
  });

  it("accepted outlives even a supersedable pending pack", () => {
    const stale = row({
      status: "pending",
      createdAt: daysAgo(SUPERSEDE_AFTER_DAYS + 1),
      extra: acceptedS,
    });
    expect(isSupersedable(stale, NOW_V2)).toBe(true);
    expect(reasons([stale])).toEqual({ [S]: "kept" });
  });

  it("an item undone on its own (reverted) is kept for its kind's window", () => {
    const reverted = {
      outcomes: { [K]: { outcome: "reverted", at: daysAgo(1).toISOString() } },
    };
    expect(
      reasons([
        row({ status: "approved", reviewedAt: daysAgo(2), extra: reverted }),
      ])
    ).toEqual({ [K]: "kept" });
    expect(
      reasons([
        row({
          status: "approved",
          reviewedAt: daysAgo(KEEP_DAYS.kind + 1),
          extra: reverted,
        }),
      ])
    ).toEqual({});
  });

  it("acceptedRefsOf counts only `accepted` left-outs", () => {
    expect([
      ...acceptedRefsOf([
        {
          data: {
            dispositions: {
              [S]: { status: "reject", reasonCode: "accepted" },
              [K]: { status: "reject", reasonCode: "not_relevant" },
              x: { status: "accept", reasonCode: "accepted" },
            },
          },
        },
        { data: null },
      ]),
    ]).toEqual([S]);
  });

  it("packOrigin: only an explicit analysis pack is an agent's", () => {
    expect(packOrigin({ origin: "analysis" })).toBe("analysis");
    expect(packOrigin({ origin: "scan" })).toBe("scan");
    expect(packOrigin({ schema: 2 })).toBe("scan");
    expect(packOrigin(null)).toBe("scan");
  });
});

describe("snapshotDrifted", () => {
  const base = { updatedAt: "2026-09-01T00:00:00.000Z" };
  it("compares instants, revision counts and fingerprints", () => {
    expect(snapshotDrifted(base, { updatedAt: "2026-09-01T00:00:00Z" })).toBe(
      false
    );
    expect(snapshotDrifted(base, { updatedAt: "2026-09-01T00:00:01Z" })).toBe(
      true
    );
    expect(snapshotDrifted(base, { ...base, revisionCount: 2 })).toBe(true);
    expect(
      snapshotDrifted(
        { ...base, fingerprint: "a" },
        { ...base, fingerprint: "b" }
      )
    ).toBe(true);
  });
});
