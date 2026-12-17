import { describe, expect, it } from "vitest";
import { AGENT_ACCEPTS } from "../agent-template/index.js";
import * as rule from "./work-protocol.js";
import {
  WORK_PROTOCOLS,
  allowedWorkProtocols,
  computerTakesOf,
  sessionWorkProtocol,
} from "./work-protocol.js";

describe("sessionWorkProtocol: what the session's playbook declares (decision 6b4012f0)", () => {
  it("a playbook run gets the work type its playbook declares", () => {
    for (const work of WORK_PROTOCOLS) {
      expect(
        sessionWorkProtocol({ playbookId: "pb", playbookWork: work })
      ).toBe(work);
    }
  });

  it("an ad-hoc hand-off (no playbook) is code", () => {
    expect(sessionWorkProtocol({ playbookId: null, playbookWork: null })).toBe(
      "code"
    );
    // A declaration with no playbook is no declaration of this session's.
    expect(
      sessionWorkProtocol({ playbookId: null, playbookWork: "work-folder" })
    ).toBe("code");
  });

  it("a stored value that is not a work type reads as the column default, work-folder", () => {
    for (const playbookWork of [null, undefined, "playbook", "CODE", 1]) {
      expect(
        sessionWorkProtocol({ playbookId: "pb", playbookWork }),
        String(playbookWork)
      ).toBe("work-folder");
    }
  });

  it("nothing is inferred from outputs, params or the goal: the shape holds no such key", () => {
    // A session that declares a code deliverable and names a repo still gets
    // what its playbook declares.
    expect(
      sessionWorkProtocol({
        playbookId: "pb",
        playbookWork: "work-folder",
        expectedOutputs: [{ kind: "pull_request", label: "PR" }],
        metadata: { params: { repo: "Synap-core/backend" } },
      } as Parameters<typeof sessionWorkProtocol>[0])
    ).toBe("work-folder");
    // The inference's vocabulary is gone from the rule's exports.
    expect(Object.keys(rule).sort()).toEqual([
      "DEFAULT_PLAYBOOK_WORK",
      "TRUSTED_FOLDERS_MAX",
      "WORK_PROTOCOLS",
      "allowedWorkProtocols",
      "computerTakesOf",
      "computerTrustedFoldersOf",
      "isTrustedFolderPath",
      "sessionWorkProtocol",
    ]);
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
