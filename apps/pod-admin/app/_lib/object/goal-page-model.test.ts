import { goalStatusMark } from "@synap-core/types/goal";
import { describe, expect, it } from "vitest";
import type { GoalMarkView } from "@synap-core/types/goal";
import { createT } from "@synap-core/types/i18n";
import {
  goalPill,
  goalSessionRows,
  goalStatusPill,
  goalSummaryText,
  goalWriteNotice,
} from "./goal-page-model";
import { GOAL_WORK_CATALOGS } from "./views/goal-work-copy";

const t = createT("en", GOAL_WORK_CATALOGS);
const tFr = createT("fr", GOAL_WORK_CATALOGS);

const mark = (tone: GoalMarkView["tone"]): GoalMarkView => ({
  state: "x",
  tone,
  glyph: "check",
  label: "Label",
});

describe("goalStatusPill", () => {
  it("an active goal and an active session wear one colour", () => {
    const goal = goalStatusPill(goalStatusMark({ status: "active" }));
    const [session] = goalSessionRows([{ id: "s", status: "active" }]);
    expect(goal).toEqual(session!.status);
  });
});

describe("goalPill — a goal mark as a console pill", () => {
  it("maps the shared tones onto the four pill kinds", () => {
    expect(goalPill(mark("success")).kind).toBe("healthy");
    // `primary` is the your-turn tone ("In review", a claimed criterion):
    // awaiting a look, never the healthy pill.
    expect(goalPill(mark("primary")).kind).toBe("stale");
    expect(goalPill(mark("warning")).kind).toBe("stale");
    expect(goalPill(mark("error")).kind).toBe("down");
  });

  it("a quiet ending (retired, dropped) is grey, never healthy", () => {
    expect(goalPill(mark("textMuted")).kind).toBe("unknown");
    expect(goalPill(mark("textSecondary")).kind).toBe("unknown");
  });

  it("keeps the mark's own words", () => {
    expect(goalPill(mark("success")).label).toBe("Label");
  });
});

describe("goalSessionRows", () => {
  it("names a session by its title, else its goal's first line", () => {
    const rows = goalSessionRows([
      { id: "a", status: "active", title: "Named", goal: "ignored" },
      { id: "b", status: "closed", title: null, goal: "First line\nmore" },
    ]);
    expect(rows.map((r) => r.title)).toEqual(["Named", "First line"]);
    expect(rows[1]!.status?.label).toBeTruthy();
  });

  it("a session closed with required work open reads Not done, never healthy", () => {
    const [row] = goalSessionRows([
      {
        id: "c",
        status: "closed",
        verificationReport: { closedNotDone: { reason: "out of time" } },
      },
    ]);
    expect(row!.status).toEqual({ kind: "stale", label: "Not done" });
  });
});

describe("goalWriteNotice — how a write answered, said once", () => {
  it("a proposed write is a success held for review, with its proposal", () => {
    expect(
      goalWriteNotice(
        "Paused.",
        { outcome: "proposed", proposalId: "p-1", goalId: null },
        t
      )
    ).toEqual({
      title: "Proposed for review — it applies once approved.",
      proposalId: "p-1",
    });
  });

  it("an unchanged write never says it did something", () => {
    expect(
      goalWriteNotice(
        "Paused.",
        { outcome: "unchanged", proposalId: null, goalId: null },
        t
      ).title
    ).toBe("Nothing to change — it already was.");
  });

  it("an applied write says the act", () => {
    expect(
      goalWriteNotice(
        "Accepted.",
        { outcome: "updated", proposalId: null, goalId: "g" },
        t
      ).title
    ).toBe("Accepted.");
  });

  it("speaks the page's language: French words, never the English ones", () => {
    expect(
      goalWriteNotice(
        "Mis en pause.",
        { outcome: "unchanged", proposalId: null, goalId: null },
        tFr
      ).title
    ).toBe("Rien à changer : c’était déjà le cas.");
  });
});

describe("goalSummaryText — the pasteable goal", () => {
  const view = {
    header: { status: { label: "Actif" }, purpose: null },
    doneWhen: { endState: "Vingt testeurs" },
    count: { label: null },
    criteria: [],
  } as unknown as Parameters<typeof goalSummaryText>[1];

  it("labels its end state with the page's words, in the page's language", () => {
    expect(goalSummaryText("Bêta", view, tFr)).toBe(
      "Bêta — Actif\n\nTerminé quand : Vingt testeurs"
    );
    expect(goalSummaryText("Beta", view, t)).toContain(
      "Done when: Vingt testeurs"
    );
  });
});
