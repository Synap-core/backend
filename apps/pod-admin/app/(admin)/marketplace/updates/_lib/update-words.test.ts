/**
 * A capability update said as actions (S2): what it adds, changes and
 * removes, named by label, and each change that can break something the pod
 * uses, with a door to it. A plan the pod could not compare says so.
 */
import { describe, expect, it } from "vitest";
import { createT } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import { actionChangeWords, spaceChangeSections } from "./update-words";

const t = createT("en", { en, fr });

describe("actionChangeWords", () => {
  it("says the update as actions and names what it can break, each a door", () => {
    const w = actionChangeWords(t, {
      state: "read",
      added: ["github_pr_merge"],
      changed: ["github_pr_get", "github_pr_list"],
      removed: ["github_job_log_tail"],
      breaking: [
        {
          action: "github_job_log_tail",
          change: "removed",
          usedBy: [{ kind: "automation", id: "a-1", name: "Nightly digest" }],
        },
      ],
    });
    expect(w.unread).toBeNull();
    expect(w.lines.map((l) => [l.key, l.text, l.items.length])).toEqual([
      ["added", "Adds 1 action", 1],
      ["changed", "Changes 2 actions", 2],
      ["removed", "Removes 1 action", 1],
    ]);
    // Named by label, never by id.
    expect(w.lines.flatMap((l) => l.items).join(" ")).not.toMatch(/_/);
    expect(w.breaking).toHaveLength(1);
    expect(w.breaking[0]!.text).toMatch(/is removed\. Used by:$/);
    expect(w.breaking[0]!.usedBy[0]).toMatchObject({
      key: "automation:a-1",
      href: "/open/automation/a-1",
    });
    expect(w.breaking[0]!.usedBy[0]!.text).toMatch(/Nightly digest$/);
  });

  it("an update that changes no action says nothing changes in a line, and breaks nothing", () => {
    const w = actionChangeWords(t, {
      state: "read",
      added: [],
      changed: [],
      removed: [],
      breaking: [],
    });
    expect(w.lines).toEqual([]);
    expect(w.breaking).toEqual([]);
  });

  it("a plan the pod could not compare says so, never 'nothing changes'", () => {
    const w = actionChangeWords(t, {
      state: "unread",
      reason: "the catalog did not answer",
    });
    expect(w.unread).toBe(
      "Couldn’t compare its actions with the catalog: the catalog did not answer"
    );
    expect(w.lines).toEqual([]);
  });
});

describe("spaceChangeSections", () => {
  const row = (path: string, label: string, after: string[]) => ({
    path,
    label,
    operation: "update" as const,
    after,
    valueType: "array" as const,
  });
  const changes = [
    row("updatePreview.fieldsAdded", "Fields added", ["Due (Invoice)"]),
    row("updatePreview.requirementsAdded", "Pod words", ["pod line"]),
    row("updatePreview.labelsChanged", "Pod words", ["pod line"]),
    row("updatePreview.labelsKept", "Pod words", ["pod line"]),
  ];
  const space = {
    changes,
    waits: [
      {
        kind: "Invoice",
        state: "Draft",
        requirement: "Who it bills",
        waiting: 12,
      },
      { kind: "Invoice", state: "Sent", requirement: "A due date", waiting: 0 },
      {
        kind: "Deal",
        state: "Won",
        requirement: "A signed contract",
        waiting: 500,
        atLeast: true as const,
      },
      {
        kind: "Deal",
        state: "Lost",
        requirement: "A reason",
        unread: "counting them took too long",
      },
    ],
    labels: [
      {
        kind: "Company",
        from: "ICP score",
        to: "Fit (1–5)",
        outcome: "follows" as const,
      },
      {
        kind: "Company",
        from: "My score",
        to: "Fit (1–5)",
        outcome: "kept" as const,
      },
    ],
  };

  it("says the waits and the field names in the page's words, where the pod put them", () => {
    expect(spaceChangeSections(t, space)).toEqual([
      {
        key: "updatePreview.fieldsAdded",
        label: "Fields added",
        lines: ["Due (Invoice)"],
      },
      {
        key: "waits",
        label: "Steps that now require something (no record is edited)",
        lines: [
          "“Draft” (Invoice) now requires “Who it bills”: 12 records will wait on it",
          "“Sent” (Invoice) now requires “A due date”: no record waits on it",
          "“Won” (Deal) now requires “A signed contract”: more than 500 records will wait on it",
          "“Lost” (Deal) now requires “A reason”: couldn’t count the records that would wait (counting them took too long)",
        ],
      },
      {
        key: "labels",
        label: "Field names updated from the template",
        lines: ["“ICP score” (Company) becomes “Fit (1–5)”"],
      },
      {
        key: "labelsKept",
        label: "Field names you chose, kept",
        lines: ["“My score” (Company): the template now says “Fit (1–5)”"],
      },
    ]);
  });

  it("speaks French from the French catalog", () => {
    const fr_ = createT("fr", { en, fr });
    const lines = spaceChangeSections(fr_, space).flatMap((s) => s.lines);
    expect(lines).toContain(
      "« Draft » (Invoice) exige désormais « Who it bills » : 12 fiches attendront"
    );
    expect(lines).toContain("« ICP score » (Company) devient « Fit (1–5) »");
  });

  it("keeps the pod's own lines when it sends no data (an older pod)", () => {
    expect(
      spaceChangeSections(t, { changes }).map((s) => [s.key, s.lines])
    ).toEqual(changes.map((c) => [c.path, c.after]));
  });
});
