import { setAmbientCatalogLocale } from "../i18n/ambient.js";
import { describe, it, expect } from "vitest";
import {
  CLEANUP_PACK_ACTIONS,
  CLEANUP_PACK_SCHEMA,
  CLEANUP_ACTION_REVERSIBLE,
  CLEANUP_ACTION_SUBJECT_KIND,
  KEEP_DAYS,
  cleanupItemQualifier,
  cleanupItemReason,
  describeCleanupAction,
  readPackItems,
  stableItemRef,
  widenRuleQualifier,
  type CleanupPackItemV2,
  type CleanupPackItemV3,
  type CleanupWidenRule,
} from "./index.js";

const NOW = new Date("2026-09-14T12:00:00Z");

function sessionItem(
  id: string,
  over: Partial<CleanupPackItemV2["evidence"]> = {}
): CleanupPackItemV2 {
  return {
    ref: stableItemRef("close_session", id),
    action: "close_session",
    subject: { kind: "session", id, name: `Session ${id}` },
    evidence: {
      createdAt: "2026-06-01T00:00:00Z",
      lastActivityAt: "2026-08-03T09:00:00Z",
      ...over,
    },
    reversible: CLEANUP_ACTION_REVERSIBLE.close_session,
    risk: "low",
    snapshot: { updatedAt: "2026-08-03T09:00:00Z" },
  };
}

function kindItem(
  id: string,
  over: Partial<CleanupPackItemV2["evidence"]> = {}
): CleanupPackItemV2 {
  return {
    ref: stableItemRef("retire_profile", id),
    action: "retire_profile",
    subject: { kind: "kind", id, name: `Kind ${id}` },
    evidence: {
      createdAt: "2026-07-12T00:00:00Z",
      lastActivityAt: null,
      records: 0,
      dependents: { views: 2, automations: 0, relationTypes: 0, facets: 0 },
      ...over,
    },
    reversible: CLEANUP_ACTION_REVERSIBLE.retire_profile,
    risk: "low",
    snapshot: { updatedAt: "2026-07-12T00:00:00Z" },
  };
}

function askItem(sessionId: string, key: string): CleanupPackItemV2 {
  return {
    ref: stableItemRef("withdraw_ask", sessionId, key),
    action: "withdraw_ask",
    subject: { kind: "session", id: sessionId, name: `Ask ${key}` },
    slot: { key },
    evidence: {
      createdAt: "2026-08-03T09:00:00Z",
      lastActivityAt: "2026-09-02T12:00:00Z",
    },
    reversible: CLEANUP_ACTION_REVERSIBLE.withdraw_ask,
    risk: "low",
    snapshot: { updatedAt: "2026-09-02T12:00:00Z" },
  };
}

function automationItem(id: string): CleanupPackItemV2 {
  return {
    ref: stableItemRef("archive_automation", id),
    action: "archive_automation",
    subject: { kind: "automation", id, name: `Automation ${id}` },
    evidence: { createdAt: "2026-08-03T00:00:00Z", lastActivityAt: null },
    reversible: CLEANUP_ACTION_REVERSIBLE.archive_automation,
    risk: "low",
    snapshot: { updatedAt: "2026-08-03T00:00:00Z" },
  };
}

describe("stableItemRef", () => {
  it("is id-keyed, so the same subject has the same ref in two packs", () => {
    const packA = {
      schema: CLEANUP_PACK_SCHEMA,
      items: [sessionItem("s1"), sessionItem("s2")],
    };
    // Different position, different pack: the ref must not move.
    const packB = {
      schema: CLEANUP_PACK_SCHEMA,
      items: [kindItem("k9"), sessionItem("s2")],
    };
    const refA = readPackItems(packA).items.find(
      (i) => i.subject.id === "s2"
    )!.ref;
    const refB = readPackItems(packB).items.find(
      (i) => i.subject.id === "s2"
    )!.ref;
    expect(refA).toBe("close_session:s2");
    expect(refB).toBe(refA);
  });
});

describe("readPackItems", () => {
  it("reads a v2 pack as non-legacy with the full item", () => {
    const read = readPackItems({
      schema: 2,
      items: [sessionItem("s1"), kindItem("k1")],
    });
    expect(read.schema).toBe(2);
    expect(read.unreadable).toBe(0);
    expect(read.items.map((i) => [i.ref, i.legacy, i.subject.kind])).toEqual([
      ["close_session:s1", false, "session"],
      ["retire_profile:k1", false, "kind"],
    ]);
    expect(read.items[0]!.item?.evidence.lastActivityAt).toBe(
      "2026-08-03T09:00:00Z"
    );
  });

  it("reads an already-filed v1 pack (positional refs, dropped actions) as legacy", () => {
    const v1 = {
      changeType: "update",
      items: [
        {
          ref: "$item0",
          action: "close_session",
          targetId: "s1",
          label: "Weekly sync",
          reason: "x",
        },
        {
          ref: "$item1",
          action: "expire_proposal",
          targetId: "p1",
          label: "Old ask",
          reason: "x",
        },
        {
          ref: "$item2",
          action: "pause_automation",
          targetId: "a1",
          label: "Nightly",
          reason: "x",
        },
        {
          ref: "$item3",
          action: "retire_profile",
          targetId: "k1",
          label: "Recipe (recipe)",
          reason: "x",
        },
      ],
    };
    const read = readPackItems(v1);
    expect(read.schema).toBe(1);
    expect(read.unreadable).toBe(0);
    expect(
      read.items.map((i) => [
        i.ref,
        i.action,
        i.subject.kind,
        i.subject.id,
        i.legacy,
        i.item,
      ])
    ).toEqual([
      ["$item0", "close_session", "session", "s1", true, null],
      ["$item1", "expire_proposal", "proposal", "p1", true, null],
      ["$item2", "pause_automation", "automation", "a1", true, null],
      ["$item3", "retire_profile", "kind", "k1", true, null],
    ]);
    expect(read.items[0]!.subject.name).toBe("Weekly sync");
  });

  it("counts an unknown action as unreadable instead of throwing or dropping it", () => {
    const read = readPackItems({
      schema: 2,
      items: [
        sessionItem("s1"),
        { ...sessionItem("s2"), action: "delete_everything" },
      ],
    });
    expect(read.items.map((i) => i.ref)).toEqual(["close_session:s1"]);
    expect(read.unreadable).toBe(1);
    const v1 = readPackItems({
      items: [{ ref: "$item0", action: "nuke", targetId: "x", label: "x" }],
    });
    expect(v1).toEqual({ schema: 1, items: [], unreadable: 1 });
  });

  it("refuses a v1-only action inside a v2 pack (FD1/FD2 are not re-armed by a v2 row)", () => {
    const expire = {
      ...sessionItem("p1"),
      action: "expire_proposal",
      ref: "expire_proposal:p1",
      subject: { kind: "proposal", id: "p1", name: "x" },
    };
    expect(readPackItems({ schema: 2, items: [expire] }).unreadable).toBe(1);
    // The discriminating row: no subject.kind, so ONLY the action gate stops it
    // (the row above is also refused by the subject-kind check, which masked a
    // removed action gate in the negative control).
    const kindless = { ...expire, subject: { id: "p1", name: "x" } };
    expect(readPackItems({ schema: 2, items: [kindless] })).toEqual({
      schema: 2,
      items: [],
      unreadable: 1,
    });
  });

  it("refuses a v2 row whose ref is positional, or whose subject kind mismatches its action", () => {
    const positional = { ...sessionItem("s1"), ref: "$item0" };
    const mismatched = {
      ...sessionItem("s2"),
      subject: { kind: "kind", id: "s2", name: "x" },
    };
    const badDate = sessionItem("s3", { createdAt: "not a date" });
    const read = readPackItems({
      schema: 2,
      items: [positional, mismatched, badDate, null, "x"],
    });
    expect(read.items).toEqual([]);
    expect(read.unreadable).toBe(5);
  });

  it("reads W-B4 items: an ask by its slot, an automation by its id", () => {
    const read = readPackItems({
      schema: 2,
      items: [
        askItem("s1", "brief"),
        askItem("s1", "logo"),
        automationItem("a1"),
      ],
    });
    expect(read.unreadable).toBe(0);
    expect(read.items.map((i) => i.ref)).toEqual([
      "withdraw_ask:s1:brief",
      "withdraw_ask:s1:logo",
      "archive_automation:a1",
    ]);
    expect(read.items[0]!.subject).toEqual({
      kind: "session",
      id: "s1",
      name: "Ask brief",
    });
    expect(read.items[0]!.item?.slot).toEqual({ key: "brief" });
  });

  it("refuses an ask with no slot or a ref without it, and a slot on any other action", () => {
    const { slot: _slot, ...noSlot } = askItem("s1", "brief");
    const refWithoutSlot = {
      ...askItem("s1", "brief"),
      ref: "withdraw_ask:s1",
    };
    const slotOnSession = { ...sessionItem("s2"), slot: { key: "x" } };
    const read = readPackItems({
      schema: 2,
      items: [noSlot, refWithoutSlot, slotOnSession],
    });
    expect(read.items).toEqual([]);
    expect(read.unreadable).toBe(3);
  });

  it("never throws on junk and keeps 'no items' distinct from 'unreadable items'", () => {
    for (const junk of [null, undefined, 42, "x", [], {}, { items: "nope" }]) {
      expect(readPackItems(junk)).toEqual({
        schema: null,
        items: [],
        unreadable: 0,
      });
    }
    expect(readPackItems({ schema: 2, items: [] })).toEqual({
      schema: 2,
      items: [],
      unreadable: 0,
    });
  });
});

describe("describeCleanupAction (moved from api, same output)", () => {
  it("names each group through the vocabulary, singular and plural", () => {
    expect(describeCleanupAction("close_session", 1)).toBe(
      "Close 1 idle session"
    );
    expect(describeCleanupAction("close_session", 3)).toBe(
      "Close 3 idle sessions"
    );
    expect(describeCleanupAction("retire_profile", 12)).toBe(
      "Retire 12 unused kinds"
    );
    expect(describeCleanupAction("withdraw_ask", 3)).toBe(
      "Withdraw 3 asks nobody is waiting on"
    );
    expect(describeCleanupAction("archive_automation", 1)).toBe(
      "Archive 1 automation that never ran"
    );
    // Legacy groups still get a heading when a v1 pack is read.
    expect(describeCleanupAction("pause_automation", 2)).toBe(
      "Pause 2 automations that never ran"
    );
    expect(describeCleanupAction("expire_proposal", 1)).toBe(
      "Expire 1 old request"
    );
  });
});

describe("cleanupItemReason", () => {
  it("session: idle days and the last-activity date", () => {
    expect(cleanupItemReason(sessionItem("s1"), NOW)).toBe(
      "Idle 42 days · no activity since 3 Aug"
    );
  });

  it("session: a date outside now's year carries the year", () => {
    const item = sessionItem("s1", { lastActivityAt: "2025-12-30T00:00:00Z" });
    expect(cleanupItemReason(item, NOW)).toBe(
      "Idle 258 days · no activity since 30 Dec 2025"
    );
  });

  it("session: null lastActivity falls back to age, never to 'Idle NaN'", () => {
    const item = sessionItem("s1", { lastActivityAt: null });
    expect(cleanupItemReason(item, NOW)).toBe(
      "Created 105 days ago · no activity recorded"
    );
  });

  it("kind: records, age and dependents", () => {
    expect(cleanupItemReason(kindItem("k1"), NOW)).toBe(
      "0 records · created 64 days ago · used by 2 views"
    );
  });

  it("kind: unmeasured automations are said, not read as zero", () => {
    const item = kindItem("k1", {
      dependents: { views: 0, automations: null, relationTypes: 1, facets: 0 },
      lastActivityAt: "2026-08-01T00:00:00Z",
    });
    const line = cleanupItemReason(item, NOW);
    expect(line).toMatch(
      /^0 records · created 64 days ago · last used 1 Aug · used by 1 relation type/
    );
    expect(line).toMatch(/automations not checked$/);
    expect(line).not.toMatch(/nothing depends on it/);
  });

  it("kind: all-zero measured dependents say so; no evidence extras stay quiet", () => {
    const zero = kindItem("k1", {
      dependents: { views: 0, automations: 0, relationTypes: 0, facets: 0 },
    });
    expect(cleanupItemReason(zero, NOW)).toBe(
      "0 records · created 64 days ago · nothing depends on it"
    );
    const bare = kindItem("k1", { records: undefined, dependents: undefined });
    expect(cleanupItemReason(bare, NOW)).toBe("Created 64 days ago");
  });

  it("ask: how long its session (ended or idle) has been quiet, and since when it is owed", () => {
    expect(cleanupItemReason(askItem("s1", "brief"), NOW)).toBe(
      "Quiet for 12 days · owed since 3 Aug"
    );
  });

  it("automation: never ran, and its age", () => {
    expect(cleanupItemReason(automationItem("a1"), NOW)).toBe(
      "Never ran · created 42 days ago"
    );
  });

  it("never promises undo, for any action, even if reversible were set true", () => {
    const UNDO = /undo|undone|revers|restor|resum|reactivat|reopen/i;
    const cases = [
      sessionItem("s1"),
      sessionItem("s2", { lastActivityAt: null }),
      kindItem("k1"),
      kindItem("k2", { dependents: undefined, records: undefined }),
      askItem("s1", "brief"),
      automationItem("a1"),
      mergeItem("e1"),
      linkItem("p1", "c1"),
      widenItem(),
    ];
    for (const item of cases) {
      expect(cleanupItemReason({ ...item, reversible: true }, NOW)).not.toMatch(
        UNDO
      );
    }
    // A row is true only once its handler ships its undo (FD5; v3 rows flip
    // with the handler that ships their `revert`: lanes B and C of pod
    // health W2).
    const UNDO_SHIPPED = [
      "merge_entities",
      "merge_playbooks",
      "add_link",
      "propose_reaction",
      "retire_agent",
      "widen_auto_approve",
    ];
    expect(
      CLEANUP_PACK_ACTIONS.filter((a) => CLEANUP_ACTION_REVERSIBLE[a]).sort()
    ).toEqual([...UNDO_SHIPPED].sort());
  });
});

// ── v3 (pod health W2) ───────────────────────────────────────────────────────

function mergeItem(
  loserId: string,
  over: Partial<CleanupPackItemV3> = {}
): CleanupPackItemV3 {
  return {
    ref: stableItemRef("merge_entities", loserId),
    action: "merge_entities",
    subject: { kind: "entity", id: loserId, name: "Acme Inc" },
    evidence: {
      createdAt: "2026-08-01T00:00:00Z",
      lastActivityAt: null,
      facts: [
        { key: "sameEmail", value: 1 },
        { key: "openTasks", value: null },
      ],
    },
    reversible: false,
    risk: "low",
    snapshot: { updatedAt: "2026-08-01T00:00:00Z", fingerprint: "f1" },
    params: { winnerId: "w1", winnerName: "Acme Corp" },
    origin: "analysis",
    analysis: { verdict: "evidence", claim: "Same email and website" },
    ...over,
  };
}

function linkItem(sourceId: string, targetId: string): CleanupPackItemV3 {
  const params = { relationType: "works_at", targetId, targetName: "Acme" };
  return {
    ref: stableItemRef(
      "add_link",
      sourceId,
      cleanupItemQualifier("add_link", params)
    ),
    action: "add_link",
    subject: { kind: "entity", id: sourceId, name: "Ada" },
    evidence: { createdAt: "2026-08-01T00:00:00Z", lastActivityAt: null },
    reversible: false,
    risk: "low",
    snapshot: { updatedAt: "2026-08-01T00:00:00Z" },
    params,
    origin: "analysis",
    analysis: { verdict: "inconclusive", claim: "Her signature names Acme" },
  };
}

const RULE: CleanupWidenRule = {
  principalKind: "agent",
  agentUserId: "agent-1",
  scopeKind: "workspace",
  workspaceId: "ws-1",
  targetKind: "action",
  targetPattern: "entity.update",
  targetProfile: "task",
  verdict: "auto",
};

function widenItem(rule: CleanupWidenRule = RULE): CleanupPackItemV3 {
  return {
    ref: stableItemRef(
      "widen_auto_approve",
      "agent-1",
      cleanupItemQualifier("widen_auto_approve", { rule })
    ),
    action: "widen_auto_approve",
    subject: { kind: "agent", id: "agent-1", name: "Scout" },
    evidence: { createdAt: "2026-08-01T00:00:00Z", lastActivityAt: null },
    reversible: false,
    risk: "low",
    snapshot: { updatedAt: "2026-08-01T00:00:00Z" },
    params: { rule },
    origin: "analysis",
    analysis: { verdict: "evidence", claim: "Approved 40 of 40" },
  };
}

describe("cleanup pack v3", () => {
  it("files schema 3 and reads it, the v2 actions and the six new ones side by side", () => {
    expect(CLEANUP_PACK_SCHEMA).toBe(3);
    const read = readPackItems({
      schema: 3,
      items: [
        sessionItem("s1"),
        { ...askItem("s1", "brief"), origin: "scan" },
        mergeItem("e1"),
        linkItem("p1", "c1"),
        widenItem(),
      ],
    });
    expect(read.schema).toBe(3);
    expect(read.unreadable).toBe(0);
    expect(
      read.items.map((i) => [i.ref, i.qualifier, i.origin, i.subject.kind])
    ).toEqual([
      ["close_session:s1", null, "scan", "session"],
      ["withdraw_ask:s1:brief", "brief", "scan", "session"],
      ["merge_entities:e1", null, "analysis", "entity"],
      ["add_link:p1:works_at>c1", "works_at>c1", "analysis", "entity"],
      [
        "widen_auto_approve:agent-1:action=entity.update@ws-1#task",
        "action=entity.update@ws-1#task",
        "analysis",
        "agent",
      ],
    ]);
    expect(read.items[2]!.item?.evidence.facts).toEqual([
      { key: "sameEmail", value: 1 },
      { key: "openTasks", value: null },
    ]);
  });

  it("still reads v1 and v2 packs, each as its own schema", () => {
    expect(readPackItems({ schema: 2, items: [sessionItem("s1")] })).toEqual({
      schema: 2,
      items: [
        expect.objectContaining({
          ref: "close_session:s1",
          legacy: false,
          origin: "scan",
          qualifier: null,
        }),
      ],
      unreadable: 0,
    });
    const v1 = readPackItems({
      items: [{ ref: "$item0", action: "close_session", targetId: "s1" }],
    });
    expect(v1.schema).toBe(1);
    expect(v1.items[0]).toMatchObject({ legacy: true, origin: "scan" });
  });

  it("a v2 pack never carries a v3 action or a v3 field", () => {
    const read = readPackItems({
      schema: 2,
      items: [
        mergeItem("e1", { origin: undefined, analysis: undefined }),
        { ...sessionItem("s1"), origin: "scan" },
        { ...sessionItem("s2"), params: {} },
      ],
    });
    expect(read.items).toEqual([]);
    expect(read.unreadable).toBe(3);
  });

  it("counts a bad v3 item as unreadable: a ref that does not match what it does, missing params, an analysis item without its analysis", () => {
    const wrongQualifier = { ...linkItem("p1", "c1"), ref: "add_link:p1" };
    const otherTarget = {
      ...linkItem("p1", "c1"),
      ref: "add_link:p1:works_at>c2",
    };
    const noParams = { ...mergeItem("e1"), params: undefined };
    const noAnalysis = { ...mergeItem("e2"), analysis: undefined };
    const scanWithAnalysis = { ...mergeItem("e3"), origin: "scan" as const };
    const foreignRule = {
      ...widenItem(),
      subject: { kind: "agent" as const, id: "agent-2", name: "Other" },
      ref: stableItemRef(
        "widen_auto_approve",
        "agent-2",
        widenRuleQualifier(RULE)
      ),
    };
    const paramsOnSession = {
      ...sessionItem("s9"),
      params: { winnerId: "x" },
    };
    const badFact = mergeItem("e4", {
      evidence: {
        createdAt: "2026-08-01T00:00:00Z",
        lastActivityAt: null,
        facts: [{ key: "n", value: Number.NaN }],
      },
    });
    const read = readPackItems({
      schema: 3,
      items: [
        wrongQualifier,
        otherTarget,
        noParams,
        noAnalysis,
        scanWithAnalysis,
        foreignRule,
        paramsOnSession,
        badFact,
        mergeItem("ok"),
      ],
    });
    expect(read.items.map((i) => i.ref)).toEqual(["merge_entities:ok"]);
    expect(read.unreadable).toBe(8);
  });

  it("derives each qualifier from what the item does, never with a colon or NUL", () => {
    expect(cleanupItemQualifier("close_session", {})).toBeUndefined();
    expect(cleanupItemQualifier("withdraw_ask", {}, "brief")).toBe("brief");
    expect(
      cleanupItemQualifier("add_link", {
        relationType: "works_at",
        targetId: "c1",
        targetName: "x",
      })
    ).toBe("works_at>c1");
    expect(
      cleanupItemQualifier("propose_reaction", {
        profileRelationId: "pr1",
        reaction: { kind: "rollup" },
      })
    ).toBe("pr1.rollup");
    const pod = widenRuleQualifier({
      ...RULE,
      scopeKind: "pod",
      workspaceId: undefined,
      targetProfile: undefined,
    });
    expect(pod).toBe("action=entity.update@pod");
    expect(pod.includes(":")).toBe(false);
    expect(pod.includes(String.fromCharCode(0))).toBe(false);
  });

  it("declares every new action: subject kind, keep window, not reversible until its undo ships", () => {
    for (const action of CLEANUP_PACK_ACTIONS) {
      expect(KEEP_DAYS[CLEANUP_ACTION_SUBJECT_KIND[action]]).toBeGreaterThan(0);
    }
    // Lanes B and C of pod health W2 ship every v3 action's undo.
    for (const action of [
      "merge_entities",
      "merge_playbooks",
      "add_link",
      "retire_agent",
      "widen_auto_approve",
      "propose_reaction",
    ] as const) {
      expect(CLEANUP_ACTION_REVERSIBLE[action]).toBe(true);
    }
  });

  it("names each new group through the vocabulary", () => {
    expect(describeCleanupAction("merge_entities", 2)).toBe(
      "Merge 2 duplicate entities"
    );
    expect(describeCleanupAction("merge_playbooks", 1)).toBe(
      "Merge 1 overlapping playbook"
    );
    expect(describeCleanupAction("add_link", 4)).toBe("Add 4 missing links");
    // The act it really does: an idle agent is paused, never retired.
    expect(describeCleanupAction("retire_agent", 1)).toBe("Pause 1 idle agent");
    expect(describeCleanupAction("retire_agent", 3)).toBe(
      "Pause 3 idle agents"
    );
    expect(describeCleanupAction("move_agent", 1)).toBe(
      "Move 1 agent onto its computer"
    );
    expect(describeCleanupAction("move_agent", 2)).toBe(
      "Move 2 agents onto their computers"
    );
    expect(describeCleanupAction("widen_auto_approve", 2)).toBe(
      "Grant 2 auto-approve rules"
    );
    expect(describeCleanupAction("propose_reaction", 1)).toBe(
      "Add 1 roll-up rule"
    );
  });

  it("captions an analysis item with its claim, and says when it is not confirmed", () => {
    expect(cleanupItemReason(mergeItem("e1"), NOW)).toBe(
      "Duplicate of Acme Corp · Same email and website"
    );
    expect(cleanupItemReason(linkItem("p1", "c1"), NOW)).toBe(
      "Works at Acme · not confirmed: Her signature names Acme"
    );
    expect(cleanupItemReason(widenItem(), NOW)).toBe(
      "Without asking: update tasks · Approved 40 of 40"
    );
    // A scan item reads exactly as before.
    expect(cleanupItemReason(sessionItem("s1"), NOW)).toBe(
      "Idle 42 days · no activity since 3 Aug"
    );
  });
});

// ── roster cleanup: the measured why of an agent item ───────────────────────

describe("retire_agent and move_agent reasons", () => {
  const agentItem = (
    why: string,
    extra: CleanupPackItemV3["evidence"]["facts"] = []
  ): CleanupPackItemV3 => ({
    ref: stableItemRef("retire_agent", "ag1"),
    action: "retire_agent",
    subject: { kind: "agent", id: "ag1", name: "Claude Code" },
    evidence: {
      createdAt: "2026-06-01T00:00:00Z",
      lastActivityAt: "2026-08-01T00:00:00Z",
      facts: [{ key: "why", value: why }, ...(extra ?? [])],
    },
    reversible: true,
    risk: "low",
    snapshot: { updatedAt: "2026-08-01T00:00:00Z", fingerprint: "f" },
    params: {},
  });

  it("says a revoked computer, a never-served agent, or plain idleness", () => {
    expect(
      cleanupItemReason(
        agentItem("host_revoked", [{ key: "hostName", value: "devbox" }]),
        NOW
      )
    ).toBe("Its computer devbox was revoked · it cannot work");
    expect(
      cleanupItemReason(
        agentItem("never_served", [{ key: "daysIdle", value: 45 }]),
        NOW
      )
    ).toBe("Nothing has ever run it · no call in 45 days");
    // An unmeasured day count is not "less than a day".
    expect(cleanupItemReason(agentItem("never_served"), NOW)).toBe(
      "Nothing has ever run it"
    );
    expect(
      cleanupItemReason(
        agentItem("never_served", [{ key: "daysIdle", value: "?" }]),
        NOW
      )
    ).toBe("Nothing has ever run it");
    expect(cleanupItemReason(agentItem("idle"), NOW)).toMatch(/^Idle 44 days/);
  });

  it("says a second agent in the same place names the one kept, and how to free it (0530)", () => {
    expect(
      cleanupItemReason(
        agentItem("same_place", [{ key: "keptName", value: "Claude Code" }]),
        NOW
      )
    ).toBe(
      "Same program and place as Claude Code · one agent per program on a computer: pause it, then remove it from its page"
    );
    // No name read: never a blank.
    expect(cleanupItemReason(agentItem("same_place"), NOW)).toMatch(
      /^Same program and place as an older agent · /
    );
  });

  it("reads a medium-risk item back (a same_place agent used in the last day)", () => {
    const item: CleanupPackItemV3 = {
      ...agentItem("same_place", [{ key: "usedWithinDay", value: "yes" }]),
      risk: "medium",
    };
    const read = readPackItems({ schema: 3, items: [item] });
    expect(read.unreadable).toBe(0);
    expect(read.items[0]?.item?.risk).toBe("medium");
  });

  it("says what pausing and removing it costs: work of the last day, a role the one kept lacks (en + fr)", () => {
    const costly = agentItem("same_place", [
      { key: "keptName", value: "Claude Code" },
      { key: "role", value: "crm-worker" },
      { key: "roleLabel", value: "CRM keeper" },
      { key: "keptWearsRole", value: "no" },
      { key: "usedWithinDay", value: "yes" },
    ]);
    costly.subject.name = "CRM keeper · Claude Code";
    expect(cleanupItemReason(costly, NOW)).toBe(
      "Used in the last day: pausing it stops that work · " +
        "Same program and place as Claude Code · one agent per program on a computer: pause it, then remove it from its page · " +
        "Claude Code does not wear CRM keeper yet: give it that duty first; removing CRM keeper · Claude Code deletes its history and its saved key (`agents.crm-worker`) stops working until `synap agents add --as crm-worker` is run again"
    );
    // The one kept already wears it, nothing used lately: only the item.
    const plain = agentItem("same_place", [
      { key: "keptName", value: "Claude Code" },
      { key: "role", value: "crm-worker" },
      { key: "keptWearsRole", value: "yes" },
      { key: "usedWithinDay", value: "no" },
    ]);
    expect(cleanupItemReason(plain, NOW)).toBe(
      "Same program and place as Claude Code · one agent per program on a computer: pause it, then remove it from its page"
    );
    setAmbientCatalogLocale("fr");
    try {
      const fr = cleanupItemReason(costly, NOW);
      expect(fr).toMatch(/^Utilisé dans les dernières 24 heures/);
      expect(fr).toContain(
        "Claude Code n’a pas encore la fonction CRM keeper : donnez-lui d’abord cette fonction ; supprimer CRM keeper · Claude Code efface son historique"
      );
      expect(fr).toContain("`synap agents add --as crm-worker`");
    } finally {
      setAmbientCatalogLocale("en");
    }
  });

  it("reads a move_agent item back, and refuses one with no computer", () => {
    const item: CleanupPackItemV3 = {
      ...agentItem("label_names_one_computer"),
      ref: stableItemRef("move_agent", "ag1"),
      action: "move_agent",
      reversible: false,
      params: { computerId: "m1", computerName: "devbox" },
    };
    expect(cleanupItemReason(item, NOW)).toBe(
      "Runs on no computer · its calls come from devbox"
    );
    const ok = readPackItems({ schema: 3, items: [item] });
    expect(ok.unreadable).toBe(0);
    const bad = readPackItems({
      schema: 3,
      items: [{ ...item, params: {} }],
    });
    expect(bad.unreadable).toBe(1);
  });
});
