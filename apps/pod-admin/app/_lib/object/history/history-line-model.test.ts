/**
 * The history line's model, from the wire rows `activity.list({ subject })`
 * answers: one act per request (its decision folded in), the waiting change
 * kept for the top, rejected and undone acts kept muted, repeats grouped, the
 * 5 newest shown, the rest counted behind "Show all", the creation last.
 */
import { describe, expect, it } from "vitest";
import type { ActivityRow } from "@synap-core/types/activity";
import {
  HISTORY_LINE_SHOWN,
  groupRepeats,
  historyActs,
  historyLineModel,
} from "./history-line-model";

const TZ = "Europe/Paris";
const AGENT = { kind: "agent", id: "ag-1", name: "Claude" } as const;
const ME = {
  kind: "human",
  id: "u-1",
  name: "Antoine",
  isViewer: true,
} as const;

const clock = Date.parse("2026-12-01T12:00:00.000Z");
const at = (minsAgo: number) =>
  new Date(clock - minsAgo * 60_000).toISOString();

function filed(
  id: string,
  minsAgo: number,
  over: Partial<ActivityRow> = {}
): ActivityRow {
  return {
    id: `proposal:${id}`,
    source: "proposal",
    occurredAt: at(minsAgo),
    actor: AGENT,
    action: "update",
    verb: "Updated",
    title: `Update company “Maison Delorme”`,
    object: { kind: "entity", id: "e-1", name: "Maison Delorme" },
    proposalId: id,
    project: null,
    session: null,
    outcome: "succeeded",
    undo: null,
    error: null,
    ...over,
  };
}

function decided(
  id: string,
  minsAgo: number,
  action: "approve" | "reject" | "revert",
  over: Partial<ActivityRow> = {}
): ActivityRow {
  return {
    ...filed(id, minsAgo),
    id: `decision:${id}`,
    source: "decision",
    actor: ME,
    action,
    verb: action,
    outcome:
      action === "reject"
        ? "rejected"
        : action === "revert"
          ? "reverted"
          : "succeeded",
    ...over,
  };
}

describe("historyActs — one act, one row", () => {
  it("folds a decision into the request it decided, said by who filed it", () => {
    const acts = historyActs([
      decided("p1", 59, "approve", {
        undo: { proposalId: "p1", changeCount: 1 },
      }),
      filed("p1", 60),
    ]);
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({
      key: "p1",
      actor: AGENT,
      verb: "Updated",
      object: "company “Maison Delorme”",
      decision: { kind: "approved", by: ME },
      direct: false,
      off: false,
      undoProposalId: "p1",
    });
    expect(acts[0]!.at).toBe(at(60));
  });

  it("a person's own edit with no decision is 'directly'; a rule's is not", () => {
    const acts = historyActs([
      filed("mine", 10, { actor: ME }),
      filed("rule", 20),
    ]);
    expect(acts.map((a) => [a.key, a.direct, a.decision])).toEqual([
      ["mine", true, null],
      ["rule", false, null],
    ]);
  });

  it("leaves out what still waits: a proposed act, and what the waiting read holds", () => {
    const acts = historyActs(
      [
        filed("pend", 5, { outcome: "proposed" }),
        filed("failed", 8, { outcome: "failed" }),
        filed("done", 9),
      ],
      new Set(["failed"])
    );
    expect(acts.map((a) => a.key)).toEqual(["done"]);
  });

  it("keeps rejected and undone acts, muted, with who decided", () => {
    const acts = historyActs([
      decided("rej", 19, "reject"),
      filed("rej", 20, { outcome: "rejected" }),
      decided("rev", 29, "revert"),
      filed("rev", 30, { outcome: "reverted" }),
    ]);
    expect(acts.map((a) => [a.key, a.off, a.decision?.kind])).toEqual([
      ["rej", true, "rejected"],
      ["rev", true, "reverted"],
    ]);
  });

  it("offers Undo on the newest applied act only", () => {
    const acts = historyActs([
      filed("new", 5, {
        actor: ME,
        undo: { proposalId: "new", changeCount: 1 },
      }),
      filed("old", 50, {
        actor: ME,
        undo: { proposalId: "old", changeCount: 1 },
      }),
    ]);
    expect(acts.map((a) => a.undoProposalId)).toEqual(["new", null]);
  });
});

describe("groupRepeats", () => {
  it("groups the same act by the same actor on the same day, never across a day or an actor", () => {
    const base = historyActs([
      filed("a", 10),
      filed("b", 11),
      filed("c", 12),
      filed("d", 13, { actor: ME }),
      filed("e", 60 * 30),
    ]);
    const grouped = groupRepeats(base, TZ);
    expect(grouped.map((g) => [g.key, g.count])).toEqual([
      ["a", 3],
      ["d", 1],
      ["e", 1],
    ]);
  });
});

describe("historyLineModel", () => {
  const many = () => {
    const rows: ActivityRow[] = [];
    // 8 edits, alternating actors so none group, then the create.
    for (let i = 0; i < 8; i++)
      rows.push(filed(`p${i}`, 10 + i, i % 2 ? { actor: ME } : {}));
    rows.push(decided("c", 99, "approve"));
    rows.push(
      filed("c", 100, {
        action: "create",
        verb: "Created",
        title: "Create company “Maison Delorme”",
      })
    );
    return rows;
  };

  it("shows the 5 newest acts, counts the rest, and draws the creation last", () => {
    const m = historyLineModel({ rows: many(), complete: true, timeZone: TZ });
    expect(m.shown).toHaveLength(HISTORY_LINE_SHOWN);
    expect(m.shown.map((a) => a.key)).toEqual(["p0", "p1", "p2", "p3", "p4"]);
    expect(m.earlier).toBe(3);
    expect(m.total).toBe(9);
    expect(m.created?.key).toBe("c");
    expect(m.created?.decision).toEqual({ kind: "approved", by: ME });
    expect(m.latest?.key).toBe("p0");
    expect(m.justCreated).toBe(false);
  });

  it("an unfinished read knows neither the count nor the creation", () => {
    const m = historyLineModel({ rows: many(), complete: false, timeZone: TZ });
    expect(m.total).toBeNull();
    expect(m.earlier).toBeNull();
    expect(m.created).toBeNull();
    expect(m.shown).toHaveLength(HISTORY_LINE_SHOWN);
  });

  it("only its creation recorded: just created", () => {
    const m = historyLineModel({
      rows: [filed("c", 5, { action: "create", verb: "Created" })],
      complete: true,
      timeZone: TZ,
    });
    expect(m.justCreated).toBe(true);
    expect(m.shown).toEqual([]);
    expect(m.earlier).toBe(0);
  });

  it("nothing recorded: no latest act", () => {
    const m = historyLineModel({ rows: [], complete: true, timeZone: TZ });
    expect(m.latest).toBeNull();
    expect(m.total).toBe(0);
  });
});
