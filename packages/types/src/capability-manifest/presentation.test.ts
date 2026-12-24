import { describe, expect, it } from "vitest";
import { capabilityPresentationOf } from "./presentation.js";

const SKILLS = [
  { name: "github_pr_get", metadata: { readOnly: true } },
  { name: "github_pr_list", metadata: { readOnly: true } },
  { name: "github_pr_merge" },
];

describe("capabilityPresentationOf", () => {
  it("reads promise, outcomes and first run off a package nesting the capability", () => {
    const p = capabilityPresentationOf({
      profiles: [],
      capability: {
        key: "github",
        skills: SKILLS,
        promise: "Know where every pull request stands.",
        outcomes: [
          {
            key: "prs",
            question: "Is my pull request merged?",
            verbs: ["github_pr_get", "github_pr_list"],
          },
        ],
        firstRun: {
          verb: "github_pr_list",
          params: { state: "open" },
          ask: [{ name: "owner", label: "Owner", example: "Synap-core" }],
        },
      },
    });
    expect(p.promise).toBe("Know where every pull request stands.");
    expect(p.outcomes).toEqual([
      {
        key: "prs",
        question: "Is my pull request merged?",
        verbs: ["github_pr_get", "github_pr_list"],
      },
    ]);
    expect(p.firstRun?.verb).toBe("github_pr_list");
  });

  it("a capability that declares none reads as none", () => {
    expect(capabilityPresentationOf({ key: "x", skills: SKILLS })).toEqual({
      promise: null,
      outcomes: [],
      firstRun: null,
    });
  });

  it("never offers to run a write, nor an action the capability lacks", () => {
    const write = capabilityPresentationOf({
      skills: SKILLS,
      firstRun: { verb: "github_pr_merge" },
    });
    expect(write.firstRun).toBeNull();
    const missing = capabilityPresentationOf({
      skills: SKILLS,
      firstRun: { verb: "github_issue_list" },
    });
    expect(missing.firstRun).toBeNull();
  });

  it("an outcome keeps only the capability's own actions, is dropped with none, and at most 3 are read", () => {
    const p = capabilityPresentationOf({
      skills: SKILLS,
      outcomes: [
        { key: "a", question: "A?", verbs: ["github_pr_get", "gone"] },
        { key: "b", question: "B?", verbs: ["gone"] },
        { key: "c", question: "C?", verbs: ["github_pr_list"] },
        { key: "d", question: "D?", verbs: ["github_pr_merge"] },
        { key: "e", question: "E?", verbs: ["github_pr_get"] },
      ],
    });
    expect(p.outcomes.map((o) => [o.key, o.verbs])).toEqual([
      ["a", ["github_pr_get"]],
      ["c", ["github_pr_list"]],
      ["d", ["github_pr_merge"]],
    ]);
  });

  it("a promise longer than one line is dropped, not cut", () => {
    expect(
      capabilityPresentationOf({ skills: [], promise: "x".repeat(141) }).promise
    ).toBeNull();
  });
});
