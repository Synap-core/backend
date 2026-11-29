import { describe, expect, it } from "vitest";
import { createT } from "@synap-core/types/i18n";
import {
  areaLevelLabel,
  describeAccessChange,
  requestLines,
  type AccessAreaId,
  type AccessSource,
  type AreaLevel,
} from "@synap-core/types/grants";
import {
  formatAbsoluteDate,
  formatRelative,
} from "@synap-core/types/value-format";
import {
  nounInSentence,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { agentHref, computerHref } from "../../../lib/console-nav";
import { ACCESS_CATALOGS } from "./copy";
import {
  REQUEST_LINES_SHOWN,
  accessRequestHref,
  allowAnswerOf,
  allowRefusal,
  lineNoun,
  refusedRowsView,
  requestStatus,
  requestView,
  type AccessRequestLike,
  type RefusedLatelyLike,
} from "./request-view";

const t = createT("en", ACCESS_CATALOGS);
const tf = createT("fr", ACCESS_CATALOGS);

const NOW = Date.parse("2026-11-29T12:00:00.000Z");
const TWO_H_AGO = new Date(NOW - 2 * 3_600_000).toISOString();
const SINCE = "2026-11-26T09:00:00.000Z";
const MAC: AccessSource = { kind: "computer", id: "m1", name: "Mac" };

const AREAS: AccessAreaId[] = [
  "records",
  "content",
  "work",
  "activity",
  "schema",
  "agents",
  "secrets",
];
const levels = (
  over: Partial<Record<AccessAreaId, AreaLevel>> = {}
): Record<AccessAreaId, AreaLevel> => {
  const out = {} as Record<AccessAreaId, AreaLevel>;
  for (const a of AREAS) out[a] = over[a] ?? "none";
  return out;
};

/** The noun one permission reads as, mid-sentence ("agents"). */
const noun = (permission: string) =>
  nounInSentence(lineNoun(requestLines([permission])[0]!));

/** The Mac worker's key: refused `agent.read` and `tool.read` 21 times. */
const mac = (over: Partial<AccessRequestLike> = {}): AccessRequestLike => {
  const before = levels({ records: "change" });
  const after = levels({ records: "change", agents: "see" });
  return {
    id: "6f1c2a3b-0000-4000-8000-000000000001",
    status: "open",
    filedBy: "refusal",
    reason: null,
    createdAt: SINCE,
    key: { id: "k1", name: "Mac worker", ended: false },
    holder: { kind: "computer", id: "m1", name: "Mac" },
    lines: requestLines(["tool.read", "agent.read"]),
    missing: ["agent.read", "tool.read"],
    refusals: { count: 21, firstSeenAt: SINCE, lastSeenAt: TWO_H_AGO },
    preview: {
      described: describeAccessChange(before, after, { sameKey: true }),
      ceilingRaise: null,
      levels: after,
    },
    ...over,
  };
};

describe("requestView — the Review page (5A)", () => {
  it("the Mac example: who needs what, on which key, why, and what Allow does", () => {
    const v = requestView(t, mac(), "en", NOW);
    expect(v.title.text).toBe(
      `Mac needs to see ${noun("agent.read")} and ${noun("tool.read")}`
    );
    // The holder's name is the title's door.
    expect(v.title.before).toBe("");
    expect(v.title.after).toBe(
      ` needs to see ${noun("agent.read")} and ${noun("tool.read")}`
    );
    expect(v.holder).toEqual({ name: "Mac", href: computerHref("m1") });
    expect(v.onKey).toEqual({
      text: "On its key Mac worker · filed from its refusals",
      before: "On its key ",
      after: " · filed from its refusals",
    });
    expect(v.key.name).toBe("Mac worker");
    expect(v.key.href).toContain("k1");
    expect(v.status).toBe("open");
    expect(v.chip.label).toBe(resolveStatusLabel("waiting", "en"));
    expect(
      v.lines.map((l) => [l.permission, l.mark.glyph, l.levelWord])
    ).toEqual([
      ["agent.read", "◔", areaLevelLabel("see", "en")],
      ["tool.read", "◔", areaLevelLabel("see", "en")],
    ]);
    expect(v.more).toBeNull();
    expect(v.why).toEqual([
      `Refused 21 times since ${formatAbsoluteDate(SINCE, NOW, { locale: "en" })}, last ${formatRelative(TWO_H_AGO, NOW, { locale: "en" })}`,
    ]);
    expect(v.effect[0]).toBe("Its existing key gets this. No new key.");
    // A computer's key: its agents can then have at most this too.
    expect(v.effect[1]).toBe("Agents on Mac can then have at most this too.");
    expect(v.effect).toContain("Mac will also see Agents and tools.");
    // The editor's "same key" line is said once, in the request's words.
    expect(v.effect).not.toContain("Same key, nothing else changes.");
    expect(v.outcome).toBeNull();
    expect(v.actions).toEqual({ allow: true, allowLess: true, notNow: true });
    expect(v.raiseComputer).toBe(false);
  });

  it("an agent's key its computer holds back: Allow raises the limit, and the page says so first", () => {
    const before = levels();
    const after = levels({ agents: "see" });
    const ceilingRaise = { computer: MAC, levels: { agents: "see" as const } };
    const v = requestView(
      t,
      mac({
        holder: { kind: "agent", id: "a1", name: "claude-code" },
        preview: {
          described: describeAccessChange(before, after, {
            ceilingRaise,
            sameKey: true,
          }),
          ceilingRaise,
          levels: after,
        },
      }),
      "en",
      NOW
    );
    expect(v.raiseComputer).toBe(true);
    expect(v.holder.href).toBe(agentHref("a1"));
    expect(v.effect).toContain(
      `Mac’s limit for its agents rises to ${areaLevelLabel("see", "en")} in Agents and tools.`
    );
    // Not a computer itself: no "agents on it" line.
    expect(v.effect.some((s) => s.startsWith("Agents on"))).toBe(false);
  });

  it("already allowed (nothing missing): resolved, no bar at all", () => {
    const v = requestView(t, mac({ missing: [], preview: null }), "en", NOW);
    expect(v.status).toBe("already");
    expect(v.chip.label).toBe("Already allowed");
    expect(v.actions).toEqual({
      allow: false,
      allowLess: false,
      notNow: false,
    });
    expect(v.effect).toEqual([]);
    expect(v.outcome).toBe("Its key already has all of it.");
  });

  it("its key ended: no Allow, it says why; Not now still closes it", () => {
    const v = requestView(
      t,
      mac({
        key: { id: "k1", name: "Mac worker", ended: true },
        preview: null,
      }),
      "en",
      NOW
    );
    expect(v.status).toBe("ended");
    expect(v.outcome).toBe("Its key ended: this can’t be allowed.");
    expect(v.actions.allow).toBe(false);
    expect(v.actions.allowLess).toBe(false);
    expect(v.actions.notNow).toBe(true);
    expect(v.raiseComputer).toBe(false);
  });

  it("allowed or set aside: its chip and its receipt, no bar", () => {
    const allowed = requestView(
      t,
      mac({ status: "allowed", preview: null }),
      "en",
      NOW
    );
    expect(allowed.chip.label).toBe("Allowed");
    expect(allowed.outcome).toBe("Its key Mac worker has it now.");
    expect(allowed.actions).toEqual({
      allow: false,
      allowLess: false,
      notNow: false,
    });
    const dismissed = requestView(
      t,
      mac({ status: "dismissed", preview: null }),
      "en",
      NOW
    );
    expect(dismissed.status).toBe("dismissed");
    expect(dismissed.chip.label).toBe("Set aside");
    expect(dismissed.actions).toEqual({
      allow: false,
      allowLess: false,
      notNow: false,
    });
  });

  it("an open request whose preview did not come is never allowable", () => {
    const v = requestView(t, mac({ preview: null }), "en", NOW);
    expect(v.actions.allow).toBe(false);
    expect(v.actions.allowLess).toBe(false);
  });

  it("status: decided first, then an ended key, then nothing missing", () => {
    expect(
      requestStatus({
        status: "allowed",
        missing: [],
        key: { id: "k", name: "k", ended: true },
      })
    ).toBe("allowed");
    expect(
      requestStatus({
        status: "open",
        missing: [],
        key: { id: "k", name: "k", ended: true },
      })
    ).toBe("ended");
  });

  it("lines are capped at 5, then 'and N more'", () => {
    const many = requestLines([
      "entity.k1.read",
      "entity.k2.read",
      "entity.k3.read",
      "entity.k4.read",
      "entity.k5.read",
      "entity.k6.read",
      "entity.k7.read",
    ]);
    const v = requestView(t, mac({ lines: many }), "en", NOW);
    expect(v.lines).toHaveLength(REQUEST_LINES_SHOWN);
    expect(v.more).toBe("and 2 more");
  });

  it("a change title, the agent's own words, and 'its agent asked'", () => {
    const v = requestView(
      t,
      mac({
        filedBy: "agent",
        reason: "To list the tools before a run",
        refusals: null,
        lines: requestLines(["agent.read", "tool.update"]),
      }),
      "en",
      NOW
    );
    expect(v.title.text.startsWith("Mac needs to change ")).toBe(true);
    expect(v.onKey.text).toBe("On its key Mac worker · its agent asked");
    expect(v.why).toEqual(["Its agent asked: To list the tools before a run"]);
  });

  it("speaks French", () => {
    const v = requestView(tf, mac(), "fr", NOW);
    expect(v.title.text.startsWith("Mac doit pouvoir voir : ")).toBe(true);
    expect(v.effect[0]).toBe(
      "Sa clé actuelle reçoit cet accès. Aucune nouvelle clé."
    );
  });
});

describe("what Allow answered", () => {
  it("applied, already and proposed read as the person reads them", () => {
    expect(allowAnswerOf({ status: "applied" })).toBe("allowed");
    expect(allowAnswerOf({ status: "already" })).toBe("already");
    expect(allowAnswerOf({ status: "proposed" })).toBe("proposed");
  });

  it("a row's Allow the pod holds back sends the person to the page", () => {
    expect(allowRefusal({ data: { code: "PRECONDITION_FAILED" } })).toBe(
      "review"
    );
    expect(allowRefusal({ data: { code: "CONFLICT" } })).toBe("failed");
    expect(allowRefusal(null)).toBe("failed");
  });

  it("the page's door is the console's one spelling", () => {
    expect(accessRequestHref("r1")).toBe("/access/requests/r1");
  });
});

describe("refusedRowsView — Refused lately (2A)", () => {
  const refusal = (
    over: Partial<RefusedLatelyLike> = {}
  ): RefusedLatelyLike => ({
    id: "f1",
    lines: requestLines(["agent.read", "tool.read"]),
    missing: ["agent.read", "tool.read"],
    count: 12,
    lastSeenAt: TWO_H_AGO,
    requestId: "r1",
    ...over,
  });

  it("no refusal, no rows: the panel omits the section", () => {
    expect(refusedRowsView(t, [], "en", NOW)).toEqual([]);
  });

  it("one row per level a refusal tried, with its count and when", () => {
    const rows = refusedRowsView(
      t,
      [
        refusal({
          lines: requestLines(["agent.read", "tool.read", "agent.update"]),
          missing: ["agent.read", "agent.update", "tool.read"],
        }),
      ],
      "en",
      NOW
    );
    const last = formatRelative(TWO_H_AGO, NOW, { locale: "en" });
    expect(rows.map((r) => [r.sentence, r.meta])).toEqual([
      [
        `Tried to see ${noun("agent.read")} and ${noun("tool.read")}`,
        `12 times, last ${last}`,
      ],
      [`Tried to change ${noun("agent.update")}`, `12 times, last ${last}`],
    ]);
    expect(rows[0]).toMatchObject({
      requestId: "r1",
      href: "/access/requests/r1",
      canAllow: true,
    });
  });

  it("once, a delete reads as approving, and no open request means no Allow", () => {
    const [row] = refusedRowsView(
      t,
      [
        refusal({
          lines: requestLines(["entity.note.delete"]),
          missing: ["entity.note.delete"],
          count: 1,
          requestId: null,
        }),
      ],
      "en",
      NOW
    );
    expect(row!.sentence.startsWith("Tried to approve ")).toBe(true);
    expect(row!.meta.startsWith("Once, last ")).toBe(true);
    expect(row!.canAllow).toBe(false);
    expect(row!.href).toBeNull();
  });

  it("names only what its key still lacks", () => {
    const rows = refusedRowsView(
      t,
      [refusal({ missing: ["tool.read"] })],
      "en",
      NOW
    );
    expect(rows.map((r) => r.sentence)).toEqual([
      `Tried to see ${noun("tool.read")}`,
    ]);
  });

  it("speaks French", () => {
    const [row] = refusedRowsView(tf, [refusal()], "fr", NOW);
    expect(row!.sentence.startsWith("A essayé de voir : ")).toBe(true);
    expect(row!.meta.startsWith("12 fois, la dernière ")).toBe(true);
  });
});
