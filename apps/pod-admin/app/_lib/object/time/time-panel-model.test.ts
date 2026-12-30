/**
 * A document's time, folded from its four sources: a waiting change leads
 * and is never counted twice, past requests are the history line's acts,
 * acts and comments join them newest first, filters narrow and count,
 * a failed source is carried (never folded into empty), days group in the
 * viewer's zone and the cap keeps whole days' order.
 */
import { describe, expect, it } from "vitest";
import type { ActivityRow } from "@synap-core/types/activity";
import {
  capDays,
  filteredRows,
  threadActor,
  timeDays,
  timeModel,
  type Source,
  type TimeSources,
} from "./time-panel-model";

const AGENT = { kind: "agent", id: "ag-1", name: "Claude" } as const;
const NOW = new Date("2026-12-06T12:00:00.000Z");
const ago = (mins: number) =>
  new Date(NOW.getTime() - mins * 60_000).toISOString();

function act(
  id: string,
  mins: number,
  over: Partial<ActivityRow> = {}
): ActivityRow {
  return {
    id: `proposal:${id}`,
    source: "proposal",
    occurredAt: ago(mins),
    actor: AGENT,
    action: "update",
    verb: "Updated",
    title: "Update document “Report”",
    object: { kind: "document", id: "d-1", name: "Report" },
    proposalId: id,
    project: null,
    session: null,
    outcome: "succeeded",
    undo: null,
    error: null,
    ...over,
  };
}

const ok = <T>(items: T[]): Source<T> => ({ status: "ok", items });
const empty: TimeSources = {
  waiting: ok([]),
  acts: ok([]),
  comments: ok([]),
};
const waitingFact = (id: string, mins: number) => ({
  id,
  createdAt: ago(mins),
  heading: "Update the report",
  actor: { kind: "agent" as const, name: "Claude", you: false },
  session: null,
});
const thread = (id: string, mins: number) => ({
  id,
  content: "Is this final?",
  userId: "u-2",
  authorType: "human",
  timestamp: ago(mins),
  replyCount: 2,
});

describe("the time feed", () => {
  it("puts a waiting change first and draws it once, whatever the acts say", () => {
    const m = timeModel(
      {
        ...empty,
        waiting: ok([waitingFact("p-w", 5)]),
        acts: ok([act("p-w", 5, { outcome: "proposed" }), act("p-1", 60)]),
        comments: ok([thread("c-1", 30)]),
      },
      "u-1"
    );
    expect(m.rows.map((r) => r.kind)).toEqual(["waiting", "comment", "act"]);
    expect(m.waitingCount).toBe(1);
  });

  it("orders the past newest first across its sources", () => {
    const m = timeModel(
      {
        ...empty,
        acts: ok([act("p-1", 120), act("p-2", 30)]),
        comments: ok([thread("c-1", 60)]),
      },
      "u-1"
    );
    expect(m.rows.map((r) => r.key)).toEqual([
      "act:p-2",
      "comment:c-1",
      "act:p-1",
    ]);
  });

  it("counts every filter and narrows to it", () => {
    const m = timeModel(
      {
        ...empty,
        waiting: ok([waitingFact("p-w", 5)]),
        acts: ok([act("p-1", 120)]),
        comments: ok([thread("c-1", 60), thread("c-2", 70)]),
      },
      "u-1"
    );
    // Versions are not feed rows: the Versions section counts its own.
    expect(m.counts).toEqual({ all: 4, comments: 2, changes: 2 });
    expect(filteredRows(m.rows, "comments").map((r) => r.kind)).toEqual([
      "comment",
      "comment",
    ]);
    expect(filteredRows(m.rows, "all")).toHaveLength(4);
  });

  it("carries a failed source and still draws the others (never folds it into empty)", () => {
    const retry = () => undefined;
    const m = timeModel(
      {
        ...empty,
        acts: { status: "failed", retry },
        comments: ok([thread("c-1", 60)]),
      },
      "u-1"
    );
    expect(m.failed).toEqual([{ key: "acts", retry }]);
    expect(m.rows).toHaveLength(1);
    expect(m.settled).toBe(false);
  });

  it("is settled only when every source answered", () => {
    expect(timeModel(empty, null).settled).toBe(true);
    expect(
      timeModel({ ...empty, acts: { status: "loading" } }, null).settled
    ).toBe(false);
  });
});

describe("a comment's author", () => {
  // The pod stores an AI's comment as `ai_agent` (messages schema): it is
  // credited to the agent, never to a person (founder's test, 28 Dec 2026).
  it("credits an AI's comment to the agent, whichever spelling it is stored with", () => {
    for (const authorType of ["ai_agent", "ai", "agent"]) {
      expect(
        threadActor({ ...thread("c-1", 5), userId: "u-1", authorType }, "u-1")
      ).toEqual({ kind: "agent", name: null, you: false });
    }
  });

  it("credits a person's comment to them, and says when it is the viewer's", () => {
    expect(threadActor(thread("c-1", 5), "u-2")).toEqual({
      kind: "person",
      name: null,
      you: true,
    });
    expect(threadActor(thread("c-1", 5), "u-1").you).toBe(false);
  });
});

describe("days and the cap", () => {
  const rows = (mins: number[]) =>
    timeModel(
      { ...empty, comments: ok(mins.map((m, i) => thread(`c-${i}`, m))) },
      null
    ).rows;

  it("groups by the viewer's calendar day: today, yesterday, then dated", () => {
    const days = timeDays(rows([10, 60 * 30, 60 * 24 * 5]), "UTC", NOW);
    expect(days.map((d) => d.day.kind)).toEqual(["today", "yesterday", "date"]);
  });

  it("a waiting change leads its own group, whatever day it was filed", () => {
    const m = timeModel(
      { ...empty, waiting: ok([waitingFact("p-w", 60 * 24 * 3)]) },
      null
    );
    expect(timeDays(m.rows, "UTC", NOW)[0]!.day.kind).toBe("waiting");
  });

  it("the cap keeps the newest rows and drops a day left empty", () => {
    const days = timeDays(rows([10, 20, 60 * 30]), "UTC", NOW);
    const capped = capDays(days, 2);
    expect(capped).toHaveLength(1);
    expect(capped[0]!.rows).toHaveLength(2);
  });
});
