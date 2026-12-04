/**
 * The fixes a person can press for a capture's items that could not be
 * filed (`proposals.repairOptions` `members[].fixes`), and the repair's
 * member arm. Moved from the desktop's copy (app-bases
 * `proposal-types/stoppedGraph.test.ts`) on 4 Dec 2026.
 */
import { describe, expect, it } from "vitest";
import {
  memberFixAct,
  memberRepairInput,
  readMemberFixAnswer,
  readMemberFixes,
} from "./member-fixes.js";

const CONTENT_OS = "33333333-3333-4333-8333-333333333333";
const RESEARCH = "44444444-4444-4444-8444-444444444444";
const REASON = "Couldn't file it: the kind isn't available in Content OS.";

const PARTIAL_CAPTURE_REPAIR = {
  proposalId: "p",
  repairable: false,
  fields: [],
  members: [
    {
      key: "src",
      opIndex: 1,
      errorClass: "kind_missing",
      reason: REASON,
      fixes: [
        {
          kind: "share_kind",
          kindName: "Source",
          spaceId: CONTENT_OS,
          spaceName: "Content OS",
        },
        {
          kind: "file_elsewhere",
          kindName: "Source",
          spaceId: RESEARCH,
          spaceName: "Research",
        },
        { kind: "connect" },
      ],
      waiting: [{ key: "src->proj:relates_to" }],
    },
  ],
};

describe("the member fixes", () => {
  it("reads the pod's fixes per item, in its order, dropping what it cannot name", () => {
    const fixes = readMemberFixes(PARTIAL_CAPTURE_REPAIR).get("src")!;
    expect(fixes.map((f) => f.kind)).toEqual([
      "share_kind",
      "file_elsewhere",
      "connect",
    ]);
    expect(fixes.map(memberFixAct)).toEqual([
      { fix: "share_kind" },
      { fix: "file_elsewhere", spaceId: RESEARCH },
      null,
    ]);
    expect(memberFixAct({ kind: "connect", provider: "github" })).toEqual({
      connect: "github",
    });
  });

  it("builds the repair's member arm bound to the revision drawn", () => {
    expect(
      memberRepairInput({
        proposalId: "p",
        expectedRevision: 2,
        key: "src",
        act: { fix: "file_elsewhere", spaceId: RESEARCH },
      })
    ).toEqual({
      proposalId: "p",
      expectedRevision: 2,
      set: {},
      member: { key: "src", fix: "file_elsewhere", spaceId: RESEARCH },
    });
  });

  it("reads the pod's answer: approve now, or it waits for someone else", () => {
    expect(
      readMemberFixAnswer({
        revision: 3,
        member: { fixed: "done", key: "src" },
      })
    ).toEqual({
      fixed: "done",
      revision: 3,
    });
    expect(
      readMemberFixAnswer({
        revision: 2,
        member: { fixed: "sent_for_approval", key: "src" },
      })
    ).toEqual({ fixed: "sent_for_approval", revision: 2 });
    expect(readMemberFixAnswer({ revision: 2 })).toBeNull();
  });
});

describe("a fix the page cannot name is never offered", () => {
  it("a share needs its kind and space; a file-elsewhere its space; a create its kind", () => {
    expect(memberFixAct({ kind: "share_kind", kindName: "Source" })).toBeNull();
    expect(memberFixAct({ kind: "file_elsewhere" })).toBeNull();
    expect(memberFixAct({ kind: "create_kind" })).toBeNull();
    expect(memberFixAct({ kind: "create_kind", kindName: "Source" })).toEqual({
      fix: "create_kind",
    });
  });

  it("reads nothing from an answer that is not a list of members", () => {
    expect(readMemberFixes(null).size).toBe(0);
    expect(readMemberFixes({ members: "x" }).size).toBe(0);
    expect(
      readMemberFixes({
        members: [{ key: "a", fixes: [{ kind: "teleport" }] }],
      }).get("a")
    ).toEqual([]);
  });
});
