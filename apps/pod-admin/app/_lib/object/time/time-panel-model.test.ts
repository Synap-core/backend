/**
 * A document's time, folded from its four sources: a waiting change leads
 * and is never counted twice, past requests are the history line's acts,
 * versions and comments join them newest first, filters narrow and count,
 * a failed source is carried (never folded into empty), days group in the
 * viewer's zone and the cap keeps whole days' order.
 */
import { describe, expect, it } from "vitest";
import type { ActivityRow } from "@synap-core/types/activity";
import {
  capDays,
  filteredRows,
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
  versions: ok([]),
  comments: ok([]),
};
const waitingFact = (id: string, mins: number) => ({
  id,
  createdAt: ago(mins),
  heading: "Update the report",
  actor: { kind: "agent" as const, name: "Claude", you: false },
  session: null,
});
const version = (id: string, mins: number, author = "user") => ({
  id,
  version: 3,
  message: "Before the rewrite",
  author,
  createdBy: "u-1",
  authorName: "Antoine",
  createdAt: ago(mins),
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
        versions: ok([version("v-1", 30)]),
      },
      "u-1"
    );
    expect(m.rows.map((r) => r.kind)).toEqual(["waiting", "version", "act"]);
    expect(m.waitingCount).toBe(1);
  });

  it("orders the past newest first across the three sources", () => {
    const m = timeModel(
      {
        ...empty,
        acts: ok([act("p-1", 120)]),
        versions: ok([version("v-1", 30)]),
        comments: ok([thread("c-1", 60)]),
      },
      "u-1"
    );
    expect(m.rows.map((r) => r.key)).toEqual([
      "version:v-1",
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
        versions: ok([version("v-1", 30), version("v-2", 40)]),
        comments: ok([thread("c-1", 60)]),
      },
      "u-1"
    );
    expect(m.counts).toEqual({ all: 5, comments: 1, changes: 2, versions: 2 });
    expect(filteredRows(m.rows, "versions").map((r) => r.kind)).toEqual([
      "version",
      "version",
    ]);
    expect(filteredRows(m.rows, "all")).toHaveLength(5);
  });

  it("names the viewer's own version and an agent's, and the pod's checkpoint", () => {
    const m = timeModel(
      {
        ...empty,
        versions: ok([
          version("v-me", 1),
          version("v-ai", 2, "ai"),
          version("v-sys", 3, "system"),
        ]),
      },
      "u-1"
    );
    const actors = m.rows.map((r) => (r.kind === "version" ? r.actor : null));
    expect(actors[0]).toMatchObject({ kind: "person", you: true });
    expect(actors[1]).toMatchObject({ kind: "agent", you: false });
    expect(actors[2]).toMatchObject({ kind: "pod" });
  });

  it("carries a failed source and still draws the others (never folds it into empty)", () => {
    const retry = () => undefined;
    const m = timeModel(
      {
        ...empty,
        versions: { status: "failed", retry },
        comments: ok([thread("c-1", 60)]),
      },
      "u-1"
    );
    expect(m.failed).toEqual([{ key: "versions", retry }]);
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

describe("days and the cap", () => {
  const rows = (mins: number[]) =>
    timeModel(
      { ...empty, versions: ok(mins.map((m, i) => version(`v-${i}`, m))) },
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
