import { describe, expect, it } from "vitest";
import { AGENT_ACCEPTS } from "../agent-template/index.js";
import {
  CODE_OUTPUT_KINDS,
  REPO_PARAM_KEYS,
  WORK_PROTOCOLS,
  allowedWorkProtocols,
  computerTakesOf,
  repoParams,
  sessionWorkProtocol,
} from "./work-protocol.js";

// The shape of a Produce Content run (content-os.yaml): params post/platform/
// format, a document at Script, a content-composition at Draft. The cases are
// the CLI worker's (`sessionProtocol`, synap-cli worker.test.ts), moved here
// with the rule.
const produceContent = {
  playbookId: "pb-produce-content",
  metadata: {
    prompt: "Produce content for instagram…",
    params: { post: "post-1", platform: "instagram", format: "video" },
  },
  expectedOutputs: [],
  stages: [
    { key: "brief", name: "Brief" },
    { key: "script", expectedOutputs: [{ kind: "document", label: "Script" }] },
    {
      key: "draft",
      expectedOutputs: [{ kind: "content-composition", label: "Composition" }],
    },
  ],
};

describe("sessionWorkProtocol: how a handed session is worked", () => {
  it("a playbook run over pod data is a work-folder run, from its first stage", () => {
    expect(sessionWorkProtocol(produceContent)).toBe("work-folder");
    expect(
      sessionWorkProtocol({ playbookId: "pb", metadata: {}, stages: [] })
    ).toBe("work-folder");
  });

  it("an ad-hoc hand-off (no playbook) is code, whatever it declares", () => {
    expect(sessionWorkProtocol({ playbookId: null })).toBe("code");
    expect(sessionWorkProtocol({})).toBe("code");
    expect(
      sessionWorkProtocol({
        playbookId: null,
        expectedOutputs: [{ kind: "document", label: "Report" }],
      })
    ).toBe("code");
  });

  it("a playbook run whose params name a repo or a branch is code", () => {
    expect([...REPO_PARAM_KEYS]).toEqual(["repo", "repos", "branch"]);
    for (const params of [
      { repo: "Synap-core/backend" },
      { repos: ["Synap-core/synap-cli"] },
      { branch: "fix/x" },
    ]) {
      expect(
        sessionWorkProtocol({ ...produceContent, metadata: { params } }),
        JSON.stringify(params)
      ).toBe("code");
    }
    // Blank values name nothing.
    expect(
      sessionWorkProtocol({
        ...produceContent,
        metadata: { params: { repo: " ", repos: [] } },
      })
    ).toBe("work-folder");
  });

  it("a playbook run declaring a code deliverable, on the session or on ANY stage, is code", () => {
    for (const kind of CODE_OUTPUT_KINDS) {
      expect(
        sessionWorkProtocol({
          ...produceContent,
          expectedOutputs: [{ kind, label: "x" }],
        }),
        kind
      ).toBe("code");
      const stages = [
        ...produceContent.stages,
        { key: "ship", expectedOutputs: [{ kind, label: "x" }] },
      ];
      expect(
        sessionWorkProtocol({ ...produceContent, stages }),
        `stage ${kind}`
      ).toBe("code");
    }
  });

  it("a design run is code (the worker launches it as one)", () => {
    expect(
      sessionWorkProtocol({
        ...produceContent,
        expectedOutputs: [{ kind: "design", label: "Design" }],
      })
    ).toBe("code");
  });

  it("the goal and the instruction are never read for it", () => {
    expect(
      sessionWorkProtocol({
        ...produceContent,
        goal: "open a pull request on the repo",
        metadata: { prompt: "git worktree, branch, PR" },
      } as Parameters<typeof sessionWorkProtocol>[0])
    ).toBe("work-folder");
  });
});

describe("repoParams: the repositories and branch a run names", () => {
  it("repos wins over repo; blanks are no names", () => {
    expect(repoParams({ repo: "a/b", repos: ["c/d", " "] })).toEqual({
      repos: ["c/d"],
      branch: null,
    });
    expect(repoParams({ repo: "a/b", branch: "main" })).toEqual({
      repos: ["a/b"],
      branch: "main",
    });
    expect(repoParams({ repos: "e/f" })).toEqual({
      repos: ["e/f"],
      branch: null,
    });
    expect(repoParams(undefined)).toEqual({ repos: [], branch: null });
  });
});

describe("what an agent may be handed: template accepts ∩ computer takes", () => {
  it("absent on either side is every protocol", () => {
    expect(allowedWorkProtocols(null, null)).toEqual([...WORK_PROTOCOLS]);
    expect(allowedWorkProtocols(["code"], null)).toEqual(["code"]);
    expect(allowedWorkProtocols(null, ["work-folder"])).toEqual([
      "work-folder",
    ]);
  });

  it("both sides narrow; no overlap is nothing", () => {
    expect(
      allowedWorkProtocols(["code", "work-folder"], ["work-folder"])
    ).toEqual(["work-folder"]);
    expect(allowedWorkProtocols(["code"], ["work-folder"])).toEqual([]);
  });

  it("a computer's takes: absent = every protocol, unknown words dropped, never widened", () => {
    expect(computerTakesOf({})).toBeNull();
    expect(computerTakesOf(null)).toBeNull();
    expect(computerTakesOf({ takes: ["work-folder", "anything"] })).toEqual([
      "work-folder",
    ]);
    expect(computerTakesOf({ takes: ["anything"] })).toEqual([]);
  });

  it("a template accepts exactly the work protocols (one list, one name each)", () => {
    expect([...AGENT_ACCEPTS]).toEqual([...WORK_PROTOCOLS]);
    expect(AGENT_ACCEPTS).not.toContain("playbook");
  });
});
