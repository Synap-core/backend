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
  allowPendingProposalId,
  allowRefusal,
  lessRaiseSentences,
  lineNoun,
  refusedRowsView,
  requestStatus,
  requestView,
  shownOf,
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
      `Mac asks to see ${noun("agent.read")} and ${noun("tool.read")}`
    );
    // The holder's name is the title's door.
    expect(v.title.before).toBe("");
    expect(v.title.after).toBe(
      ` asks to see ${noun("agent.read")} and ${noun("tool.read")}`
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
    // ONE line for the area: "Agents and tools" is never split in two, and
    // no permission id is drawn.
    expect(
      v.lines.map((l) => [l.noun, l.mark.glyph, l.levelWord, l.detail])
    ).toEqual([["Agents and tools", "◔", areaLevelLabel("see", "en"), null]]);
    expect(v.shown).toBe(1);
    expect(v.showAll).toBeNull();
    expect(v.why).toEqual([
      `Refused 21 times since ${formatAbsoluteDate(SINCE, NOW, { locale: "en" })}, last ${formatRelative(TWO_H_AGO, NOW, { locale: "en" })}`,
    ]);
    expect(v.quote).toBeNull();
    // A computer's key: its agents can then have at most this too. The area
    // altitude ("Mac will also see Agents and tools.") only repeats the
    // change above, coarser: not said. "Same key" is said once.
    expect(v.effect).toEqual([
      "Its existing key gets this. No new key.",
      "Agents on Mac can then have at most this too.",
    ]);
    expect(v.outcome).toBeNull();
    expect(v.actions).toEqual({ allow: true, allowLess: true, notNow: true });
    expect(v.raiseComputer).toBe(false);
  });

  it("an agent's key its computer holds back: Allow raises the limit, and the page says so first", () => {
    const before = levels();
    const after = levels({ agents: "see" });
    const ceilingRaise = { computer: MAC, permissions: ["agent.read"] };
    const v = requestView(
      t,
      mac({
        holder: { kind: "agent", id: "a1", name: "claude-code" },
        preview: {
          described: describeAccessChange(before, after, { sameKey: true }),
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
      `Mac and its agents go up to ${areaLevelLabel("see", "en")} in ${noun("agent.read")}.`
    );
    // Not a computer itself: no "agents on it" line.
    expect(v.effect.some((s) => s.startsWith("Agents on"))).toBe(false);
  });

  it("a read its computer's keys lack that no area says: said by its noun, and Allow raises it", () => {
    const held = levels({ agents: "see" });
    const raise = (permissions: string[]) => ({
      computer: MAC,
      permissions,
    });
    const said = (permission: string) =>
      `Mac and its agents go up to ${areaLevelLabel("see", "en")} in ${noun(permission)}.`;
    for (const permission of ["perf.read", "tool.read"]) {
      const v = requestView(
        t,
        mac({
          holder: { kind: "agent", id: "a1", name: "claude-code" },
          lines: requestLines([permission]),
          missing: [permission],
          preview: {
            described: describeAccessChange(held, held, { sameKey: true }),
            ceilingRaise: raise([permission]),
            levels: held,
          },
        }),
        "en",
        NOW
      );
      expect(v.raiseComputer).toBe(true);
      expect(v.effect).toContain(said(permission));
      // Sent back with Allow: what this page showed.
      expect(
        shownOf({
          lines: requestLines([permission]),
          preview: {
            described: [],
            ceilingRaise: raise([permission]),
            levels: held,
          },
        })
      ).toEqual({ permissions: [permission], computer: [permission] });
    }
    // "Allow less…": only what the chosen levels reach, once.
    const both = raise(["perf.read", "tool.read"]);
    expect(lessRaiseSentences(t, both, { agents: "see" }, {}, "en")).toEqual([
      said("tool.read"),
    ]);
    expect(lessRaiseSentences(t, both, { content: "see" }, {}, "en")).toEqual(
      []
    );
    expect(
      lessRaiseSentences(t, both, { agents: "see" }, { agents: "see" }, "en")
    ).toEqual([]);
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

  it("names the things asked beside their area only when they say more than it", () => {
    const v = requestView(
      t,
      mac({ lines: requestLines(["entity.note.delete"]) }),
      "en",
      NOW
    );
    expect(v.lines).toHaveLength(1);
    expect(v.lines[0]!.noun).toBe("Records");
    expect(v.lines[0]!.detail).toBe(noun("entity.note.delete"));
  });

  it("the change shows 5 lines, then a 'Show all N' door to every line", () => {
    // Seven area-and-level lines (one area at three levels is three lines).
    const many = requestLines([
      "entity.k1.read",
      "entity.k1.update",
      "entity.k1.delete",
      "document.read",
      "document.update",
      "agent.read",
      "agent.update",
    ]);
    const v = requestView(t, mac({ lines: many }), "en", NOW);
    // Every line is in the view; the page shows the first 5.
    expect(v.lines).toHaveLength(7);
    expect(v.shown).toBe(REQUEST_LINES_SHOWN);
    expect(v.showAll).toBe("Show all 7");
    expect(requestView(tf, mac({ lines: many }), "fr", NOW).showAll).toBe(
      "Tout afficher (7)"
    );
  });

  it("the title says each level for what needs it, never 'change' for reads", () => {
    // The dogfooded request (29 Nov 2026): mostly reads, one change.
    const v = requestView(
      t,
      mac({
        lines: requestLines([
          "entity.k1.read",
          "entity.k2.read",
          "entity.k3.read",
          "entity.k4.read",
          "agent.update",
        ]),
      }),
      "en",
      NOW
    );
    expect(v.title.text).toBe(
      `Mac asks to see ${noun("entity.k1.read")}, ${noun("entity.k2.read")}, ${noun("entity.k3.read")} and 1 more, and to change ${noun("agent.update")}`
    );
    // Words from the vocabulary, never a raw permission.
    expect(v.title.text).not.toMatch(/\.(read|update)\b/);
  });

  it("the title names every level a request needs, in level order", () => {
    const v = requestView(
      t,
      mac({
        lines: requestLines([
          "entity.k3.delete",
          "tool.update",
          "entity.k1.read",
        ]),
      }),
      "en",
      NOW
    );
    expect(v.title.text).toBe(
      `Mac asks to see ${noun("entity.k1.read")}, to change ${noun("tool.update")}, and for full access to ${noun("entity.k3.delete")}`
    );
    const nounFr = (p: string) =>
      nounInSentence(lineNoun(requestLines([p])[0]!, "fr"));
    const f = requestView(
      tf,
      mac({ lines: requestLines(["tool.update", "entity.k1.read"]) }),
      "fr",
      NOW
    );
    expect(f.title.text).toBe(
      `Mac demande à voir : ${nounFr("entity.k1.read")}, et à modifier : ${nounFr("tool.update")}`
    );
  });

  it("only changes: one clause", () => {
    const v = requestView(
      t,
      mac({ lines: requestLines(["tool.update"]) }),
      "en",
      NOW
    );
    expect(v.title.text).toBe(`Mac asks to change ${noun("tool.update")}`);
  });

  it("the agent's own words are a quote; 'its agent asked' names the key", () => {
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
    expect(v.title.text).toBe(
      `Mac asks to see ${noun("agent.read")}, and to change ${noun("tool.update")}`
    );
    expect(v.onKey.text).toBe("On its key Mac worker · its agent asked");
    // Its words are a quote under who said them, not run into a sentence.
    expect(v.why).toEqual([]);
    expect(v.quote).toEqual({
      by: "Its agent asked",
      text: "“To list the tools before a run”",
    });
    const f = requestView(
      tf,
      mac({
        filedBy: "agent",
        reason: "  Lister les outils  ",
        refusals: null,
      }),
      "fr",
      NOW
    );
    expect(f.quote).toEqual({
      by: "Son agent a demandé",
      text: "« Lister les outils »",
    });
  });

  it("no refusals and no words: it says its agent asked, with no quote", () => {
    const v = requestView(
      t,
      mac({ filedBy: "agent", reason: "  ", refusals: null }),
      "en",
      NOW
    );
    expect(v.why).toEqual(["Its agent asked for this."]);
    expect(v.quote).toBeNull();
  });

  it("speaks French", () => {
    const v = requestView(tf, mac(), "fr", NOW);
    expect(v.title.text.startsWith("Mac demande à voir : ")).toBe(true);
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

  it("an Allow whose key widened while its agent's limit waits says what changed, and links what waits", () => {
    expect(allowAnswerOf({ status: "proposed", keyChanged: true })).toBe(
      "partly"
    );
    expect(allowAnswerOf({ status: "proposed", keyChanged: false })).toBe(
      "proposed"
    );
    expect(
      allowPendingProposalId({
        pendingProposalId: "p-limit",
        change: { proposalId: null },
      })
    ).toBe("p-limit");
    expect(allowPendingProposalId({ change: { proposalId: "p-key" } })).toBe(
      "p-key"
    );
    expect(allowPendingProposalId({ change: null })).toBeNull();
    expect(t("access.request.partly", { key: "Mac worker" })).toBe(
      "Its key Mac worker has it now. Its agent’s limit waits for approval."
    );
    expect(tf("access.request.partly", { key: "Mac worker" })).toContain(
      "Mac worker"
    );
  });

  it("a row's Allow the pod holds back sends the person to the page", () => {
    expect(allowRefusal({ data: { code: "PRECONDITION_FAILED" } })).toBe(
      "review"
    );
    expect(allowRefusal({ data: { code: "CONFLICT" } })).toBe("review");
    expect(allowRefusal({ data: { code: "FORBIDDEN" } })).toBe("failed");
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
    requestPermissions: ["agent.read", "tool.read"],
    ...over,
  });

  it("allows from the row only when it shows all the open request asks", () => {
    const [same] = refusedRowsView(t, [refusal()], "en", NOW);
    expect(same).toMatchObject({
      canAllow: true,
      shown: ["agent.read", "tool.read"],
    });
    // A later ask merged into the request: the row does not show it.
    const [more] = refusedRowsView(
      t,
      [
        refusal({
          requestPermissions: ["agent.read", "document.delete", "tool.read"],
        }),
      ],
      "en",
      NOW
    );
    expect(more).toMatchObject({
      canAllow: false,
      href: "/access/requests/r1",
    });
  });

  it("allows from the row only a sentence that names what is granted", () => {
    // "Tried to approve …" would grant delete; "Tried to change …" reads the
    // same for create and update.
    for (const permission of [
      "entity.note.delete",
      "entity.note.create",
      "entity.note.update",
    ]) {
      const [row] = refusedRowsView(
        t,
        [
          refusal({
            lines: requestLines([permission]),
            missing: [permission],
            requestPermissions: [permission],
          }),
        ],
        "en",
        NOW
      );
      expect(row).toMatchObject({
        canAllow: false,
        href: "/access/requests/r1",
      });
    }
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
          requestPermissions: ["agent.read", "agent.update", "tool.read"],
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
      // Two rows, one request: neither shows all of it.
      canAllow: false,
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
          requestPermissions: null,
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
