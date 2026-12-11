/**
 * A capability update said as actions (S2): what it adds, changes and
 * removes, named by label, and each change that can break something the pod
 * uses, with a door to it. A plan the pod could not compare says so.
 */
import { describe, expect, it } from "vitest";
import { createT } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import { actionChangeWords } from "./update-words";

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
