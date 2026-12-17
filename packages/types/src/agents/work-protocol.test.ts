import { describe, expect, it } from "vitest";
import { AGENT_ACCEPTS } from "../agent-template/index.js";
import * as rule from "./work-protocol.js";
import {
  CODE_DELIVERABLE_KINDS,
  DEFAULT_PLAYBOOK_WORK,
  WORK_PROTOCOLS,
  allowedWorkProtocols,
  computerTakesOf,
  sessionWorkProtocol,
} from "./work-protocol.js";

describe("sessionWorkProtocol: what is declared for the session (decision 6b4012f0)", () => {
  it("a playbook run gets the work type its playbook declares", () => {
    for (const work of WORK_PROTOCOLS) {
      for (const declaresCode of [false, true]) {
        expect(
          sessionWorkProtocol({
            playbookId: "pb",
            playbookWork: work,
            declaresCode,
          })
        ).toBe(work);
      }
    }
  });

  it("the default is general work, never code: no playbook and no code deliverable is work-folder (founder, 17 Dec 2026)", () => {
    expect(
      sessionWorkProtocol({
        playbookId: null,
        playbookWork: null,
        declaresCode: false,
      })
    ).toBe("work-folder");
    expect(DEFAULT_PLAYBOOK_WORK).toBe("work-folder");
    // A playbook's declaration with no playbook is no declaration of this
    // session's: it does not make it code either.
    expect(
      sessionWorkProtocol({
        playbookId: null,
        playbookWork: "code",
        declaresCode: false,
      })
    ).toBe("work-folder");
  });

  it("no playbook: code only when the session itself declares a code deliverable", () => {
    expect(
      sessionWorkProtocol({
        playbookId: null,
        playbookWork: null,
        declaresCode: true,
      })
    ).toBe("code");
    // The kinds that declare it: the 0501 backfill's (a design included: the
    // worker runs a design in the code protocol).
    expect([...CODE_DELIVERABLE_KINDS]).toEqual([
      "pull_request",
      "branch",
      "code",
      "design",
    ]);
  });

  it("a stored value that is not a work type reads as the column default, work-folder", () => {
    for (const playbookWork of [null, undefined, "playbook", "CODE", 1]) {
      expect(
        sessionWorkProtocol({
          playbookId: "pb",
          playbookWork,
          declaresCode: true,
        }),
        String(playbookWork)
      ).toBe("work-folder");
    }
  });

  it("nothing is inferred from params or the goal: the shape holds no such key", () => {
    // A playbook run that names a repo still gets what its playbook declares.
    expect(
      sessionWorkProtocol({
        playbookId: "pb",
        playbookWork: "work-folder",
        declaresCode: false,
        metadata: { params: { repo: "Synap-core/backend" } },
        goal: "Open a pull request on the backend",
      } as Parameters<typeof sessionWorkProtocol>[0])
    ).toBe("work-folder");
    expect(Object.keys(rule).sort()).toEqual([
      "CODE_DELIVERABLE_KINDS",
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
