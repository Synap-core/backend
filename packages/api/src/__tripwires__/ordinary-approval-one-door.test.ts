/**
 * TRIPWIRE — an ORDINARY approval inside a trusted app has ONE door, ONE rule,
 * and a closed list.
 *
 * `proposal.approve` is never held by a non-Synap app's token
 * (`appSignInReach` rule 3). The narrower in-app lane
 * (`services/proposals/ordinary-approval.ts`) gets past `applyProposalApproval`'s
 * `proposal.approve` check only with a pass (`ordinary-pass.ts`). What this
 * pins, read from the source:
 *
 *  1. ONE issuer. `issueOrdinaryPass(` is called from
 *     `routers/proposals/approve-in-app.ts` and from nowhere else; and
 *     `ordinary:` reaches `applyProposalApproval` from that file only.
 *  2. The skip is a branch, not a removal. In `applyProposalApproval` the
 *     `proposal.approve` checks still run for every call without a pass
 *     (inside `if (!ordinaryPassHolds(`), and the presence gate stays OUTSIDE
 *     that branch, so an ordinary approval is gated by presence like any other.
 *  3. The door asks the ONE verdict, and the verdict asks the narrow right.
 *  4. The list of doors the lane may ever approve is closed, and each is
 *     `reversible` and `internal` in the pod's own tables and undoable by its
 *     planner. A door reclassified out of those falls out of the lane: this
 *     test fails first.
 *  4b. Starting a playbook is NOT one of those doors but its own branch
 *     (`ordinary-run.ts`): the verdict skips the undo planner for that one door
 *     only, after both halves of the run rule; a tap tells the executor it
 *     allows this run only, and the executor then renews no rule's pin.
 *  4c. Letting a process go on and a simple import are two more branches of
 *     that kind (`ordinary-step.ts`, `ordinary-import.ts`), each read by its
 *     door before the shape of the five; undo is skipped for the two run
 *     branches only; a step asks the one reading of a playbook a run asks.
 *  4d. Every yes names one kind of a closed list, and the app's own choice of
 *     groups is asked before it; no kind maps to sends or deletions.
 *  5. `proposal.approve` and `proposal.approve_ordinary` do not cover each
 *     other, and `*` does not reach an app (it is cut with the review verbs).
 *
 * NOT covered: the verdict's behaviour (`ordinary-approval.pglite.test.ts`).
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join, relative } from "path";
import {
  GATE_DOOR_REACH,
  REVERSIBILITY_DOOR_CLASS,
} from "@synap/governance-policy";
import { patternMatches } from "@synap/governance-policy/grants";
import { wouldBeRevertable } from "../routers/proposals/revert.js";
import {
  ORDINARY_APPROVAL_PERMISSION,
  ORDINARY_DOORS,
  ORDINARY_KINDS,
  ordinaryKindOf,
} from "../services/proposals/ordinary-approval.js";
import { ORDINARY_IMPORT_DOOR } from "../services/proposals/ordinary-import.js";
import { ORDINARY_STEP_DOOR } from "../services/proposals/ordinary-step.js";
import {
  ORDINARY_RUN_DOOR,
  RUN_READ_INTENTS,
} from "../services/proposals/ordinary-run.js";
import { grantsDecision } from "../routers/oauth/app-client.js";
import { DECIDABLE_GROUPS } from "../services/pod-app-policy.js";
import { APP_DECIDES_GROUP_OF_KIND } from "@synap-core/types/app-decides";

const SRC = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(SRC, rel), "utf8");

function tsFiles(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) tsFiles(p, acc);
    else if (e.name.endsWith(".ts") && !/\.test\.ts$/.test(e.name)) acc.push(p);
  }
  return acc;
}
const sources = tsFiles(SRC).map((f) => ({
  path: relative(SRC, f),
  src: readFileSync(f, "utf8"),
}));

describe("one issuer of the pass", () => {
  it("non-vacuity: the scan sees the issuer and the definition", () => {
    const callers = sources.filter((s) => /\bissueOrdinaryPass\(/.test(s.src));
    expect(callers.map((s) => s.path)).toEqual(
      expect.arrayContaining([
        "routers/proposals/approve-in-app.ts",
        "services/proposals/ordinary-pass.ts",
      ])
    );
  });

  it("only the in-app door issues a pass or hands one to the approval door", () => {
    const issuers = sources
      .filter((s) => /\bissueOrdinaryPass\(/.test(s.src))
      .map((s) => s.path)
      .sort();
    expect(issuers).toEqual([
      "routers/proposals/approve-in-app.ts",
      "services/proposals/ordinary-pass.ts",
    ]);
    const passers = sources
      .filter((s) => /^\s*ordinary: /m.test(s.src))
      .map((s) => s.path)
      .sort();
    // The one caller (the approval door only DECLARES `ordinary?:`).
    expect(passers).toEqual(["routers/proposals/approve-in-app.ts"]);
  });
});

describe("the skip is a branch of the approval door, never a removal", () => {
  const src = read("routers/proposals/apply-approval.ts");
  const at = src.indexOf("export async function applyProposalApproval(");
  const body = src.slice(at, src.indexOf("\n}\n", at));

  it("the proposal.approve checks still run when there is no pass", () => {
    expect(body).toMatch(
      /if \(!ordinaryPassHolds\(args\.ordinary, args\.proposal\.id\)\) \{\s*assertMayDecideProposal\("approve"\);[\s\S]*?assertMayDecideProposalAt\(\s*"approve"/
    );
  });

  it("the presence gate is outside that branch", () => {
    const branchEnd = body.indexOf("assertAppSignInMayApprove(");
    const presence = body.indexOf("assertPresenceForApproval(");
    expect(branchEnd).toBeGreaterThan(-1);
    expect(presence).toBeGreaterThan(branchEnd);
  });
});

describe("the door asks the one verdict, the verdict asks the narrow right", () => {
  it("approveOrdinaryInApp: verdict, then a pass for that proposal only", () => {
    const door = read("routers/proposals/approve-in-app.ts");
    expect(door).toMatch(/ordinaryApprovalVerdict\(\{/);
    expect(door.indexOf("ordinaryApprovalVerdict(")).toBeLessThan(
      door.indexOf("issueOrdinaryPass(")
    );
    expect(door).toMatch(/assertReviewedRevision\(args\.expectedRevision/);
    expect(door).toMatch(/assertUserRateLimit\(/);
    expect(door).toMatch(/refuseAgentProposalApprover\(args\.ctx\)/);
  });

  it("the verdict reads the grant on the proposal's own space, trust, undo and presence", () => {
    const v = read("services/proposals/ordinary-approval.ts");
    for (const piece of [
      /assertMayDecideProposal\(\s*"approve_ordinary"/,
      /podAppTrustNow\(/,
      /wouldBeRevertable\(/,
      /sensitiveApprovalReason\(/,
      /proposalPageOnlyReason\(/,
      /computeCanReviewApproval\(/,
      /appSignInPublicId\(\)/,
    ]) {
      expect(v).toMatch(piece);
    }
  });
});

describe("the closed list of doors", () => {
  const REPRESENTATIVE: Record<string, unknown> = {
    "document/update": {
      data: { ops: [{ op: "replace_text", old: "a", new: "b" }] },
    },
    "document/section_update": {
      data: { ops: [{ op: "upsert_section", id: "s", title: "S", body: "x" }] },
    },
  };

  it("is exactly these five (a new door is a decision, not an accident)", () => {
    expect([...ORDINARY_DOORS].sort()).toEqual([
      "document/create",
      "document/section_update",
      "document/update",
      "entity/create",
      "entity/update",
    ]);
  });

  it.each([...ORDINARY_DOORS])(
    "%s is reversible, internal and undoable in the pod's own tables",
    (door) => {
      expect((REVERSIBILITY_DOOR_CLASS as Record<string, string>)[door]).toBe(
        "reversible"
      );
      expect((GATE_DOOR_REACH as Record<string, string>)[door]).toBe(
        "internal"
      );
      const slash = door.indexOf("/");
      expect(
        wouldBeRevertable({
          targetType: door.slice(0, slash),
          targetId: "00000000-0000-4000-8000-000000000001",
          proposalType: door.slice(slash + 1),
          data: REPRESENTATIVE[door] ?? {},
        })
      ).toBe(true);
    }
  );
});

describe("starting a playbook is its own branch", () => {
  const v = read("services/proposals/ordinary-approval.ts");

  it("never joins the five doors, and stays disruptive with an effect", () => {
    expect(ORDINARY_DOORS.has(ORDINARY_RUN_DOOR)).toBe(false);
    expect(REVERSIBILITY_DOOR_CLASS[ORDINARY_RUN_DOOR]).toBe("disruptive");
    expect(GATE_DOOR_REACH[ORDINARY_RUN_DOOR]).toBe("effect");
  });

  it("the undo planner is skipped for the two run branches only", () => {
    expect(v).toMatch(
      /kind !== "runs" &&\s*kind !== "steps" &&\s*\(!p\.targetId \|\|\s*!wouldBeRevertable\(/
    );
  });

  it("each branch has its own shape and its own last word", () => {
    expect(v).toMatch(
      /kind === "runs"\s*\? isOrdinaryRunShape\(p\)\s*: kind === "steps"\s*\? isOrdinaryStepShape\(p\)\s*: kind === "imports"\s*\? isOrdinaryImportShape\(p\)\s*: isOrdinaryShape\(p\)/
    );
    const yes = v.lastIndexOf("return { ...decides, kind };");
    for (const [kind, rule] of [
      ["runs", "isOrdinaryRun"],
      ["steps", "isOrdinaryStep"],
      ["imports", "isOrdinaryImport"],
    ]) {
      const at = v.indexOf(
        `if (kind === "${kind}" && !(await ${rule}(p, args.userId)))`
      );
      expect(at, rule).toBeGreaterThan(-1);
      // Nothing answers yes before it.
      expect(yes).toBeGreaterThan(at);
    }
    expect(v.match(/return \{ \.\.\.decides, kind \};/g)).toHaveLength(1);
  });

  it("reads only two intents, and asks the safe run rule for the rest", () => {
    expect([...RUN_READ_INTENTS].sort()).toEqual([
      "fetch_record",
      "list_records",
    ]);
    const r = read("services/proposals/ordinary-run.ts");
    expect(r).toMatch(/preApprovalEligibility\(\{/);
    expect(r).toMatch(/resolveRunChoice\(\{/);
  });

  it("a tap allows this run only: no rule's pin is renewed", () => {
    expect(read("routers/proposals/apply-approval.ts")).toMatch(
      /ordinaryPassHolds\(args\.ordinary, proposal\.id\)\s*\? \{ thisRunOnly: true as const \}/
    );
    expect(read("routers/proposals/executors/playbook.ts")).toMatch(
      /!thisRunOnly &&\s*typeof raw\.automationId === "string"/
    );
  });
});

describe("a step and an import are their own branches", () => {
  it("never join the five doors", () => {
    expect(ORDINARY_STEP_DOOR).toBe("focus_session/playbook.stage_gate");
    expect(ORDINARY_IMPORT_DOOR).toBe("entity/import.graph");
    expect(ORDINARY_DOORS.has(ORDINARY_STEP_DOOR)).toBe(false);
    expect(ORDINARY_DOORS.has(ORDINARY_IMPORT_DOOR)).toBe(false);
  });

  it("a step asks the one reading of a playbook, then and now", () => {
    const step = read("services/proposals/ordinary-step.ts");
    expect(step).toMatch(/await worksInsideThePod\(started, \{/);
    expect(step).toMatch(/await worksInsideThePod\(playbook, \{/);
    const run = read("services/proposals/ordinary-run.ts");
    expect(run).toMatch(/return worksInsideThePod\(playbook, \{/);
    // The rule itself is asked in one place, never written again here.
    expect(run.match(/preApprovalEligibility\(\{/g)).toHaveLength(1);
    expect(step).not.toMatch(/preApprovalEligibility\(/);
  });

  it("an import and a batch of creates share one reading of a create", () => {
    for (const file of ["ordinary-approval", "ordinary-import"]) {
      expect(read(`services/proposals/${file}.ts`)).toMatch(
        /isPlainCreateOp\(op, p\.workspaceId\)/
      );
    }
    expect(read("services/proposals/ordinary-create-op.ts")).toMatch(
      /!mayMergeOntoExisting\(op\.profileSlug, op\.properties\)/
    );
    // It creates records, so the pod's undo planner answers for it too.
    expect(
      wouldBeRevertable({
        targetType: "entity",
        targetId: "00000000-0000-4000-8000-000000000001",
        proposalType: "import.graph",
        data: { operations: [{ op: "create_entity", profileSlug: "note" }] },
      })
    ).toBe(true);
  });
});

describe("every yes names one kind", () => {
  it("of a closed list, one per door", () => {
    expect([...ORDINARY_KINDS].sort()).toEqual([
      "documents",
      "imports",
      "records",
      "runs",
      "steps",
    ]);
    const kindOf = (door: string, data: unknown = {}) => {
      const slash = door.indexOf("/");
      return ordinaryKindOf({
        targetType: door.slice(0, slash),
        proposalType: door.slice(slash + 1),
        data,
      });
    };
    expect(
      Object.fromEntries(
        [
          ...ORDINARY_DOORS,
          ORDINARY_RUN_DOOR,
          ORDINARY_STEP_DOOR,
          ORDINARY_IMPORT_DOOR,
        ].map((door) => [door, kindOf(door)])
      )
    ).toEqual({
      "entity/create": "records",
      "entity/update": "records",
      "document/create": "documents",
      "document/update": "documents",
      "document/section_update": "documents",
      "playbook/run": "runs",
      "focus_session/playbook.stage_gate": "steps",
      "entity/import.graph": "imports",
    });
    // A batch of creates is records, whatever filed it.
    expect(
      kindOf("entity/capture.graph", { operations: [{ op: "create_entity" }] })
    ).toBe("records");
  });
});

describe("what a pod admin turned off for the app", () => {
  const v = read("services/proposals/ordinary-approval.ts");

  it("is asked before every yes, and never of a no", () => {
    const asked = v.indexOf("if (!decides.caller.decides.includes(group))");
    expect(asked).toBeGreaterThan(-1);
    expect(v.lastIndexOf("return { ...decides, kind };")).toBeGreaterThan(
      asked
    );
    const no = v.indexOf("export async function inAppRefusalVerdict(");
    expect(v.slice(no, v.indexOf("\n}\n", no))).not.toMatch(/\.decides\b/);
  });

  it("every kind has a group this pod can open", () => {
    expect(Object.keys(APP_DECIDES_GROUP_OF_KIND).sort()).toEqual(
      [...ORDINARY_KINDS].sort()
    );
    expect(
      [...new Set(Object.values(APP_DECIDES_GROUP_OF_KIND))].sort()
    ).toEqual([...DECIDABLE_GROUPS].sort());
    expect(DECIDABLE_GROUPS).not.toContain("sends");
    expect(DECIDABLE_GROUPS).not.toContain("deletions");
  });
});

describe("the no in the app: same checks, bound to what the person saw", () => {
  const v = read("services/proposals/ordinary-approval.ts");
  const bodyOf = (head: string) => {
    const at = v.indexOf(head);
    expect(at, head).toBeGreaterThan(-1);
    return v.slice(at, v.indexOf("\n}\n", at));
  };

  it("both verdicts ask the one who-and-where check", () => {
    expect(bodyOf("export async function ordinaryApprovalVerdict(")).toMatch(
      /await mayDecideHere\(args, "approve"\)/
    );
    const no = bodyOf("export async function inAppRefusalVerdict(");
    expect(no).toMatch(/ProposalStatus\.PENDING/);
    expect(no).toMatch(/await mayDecideHere\(args, "reject"\)/);
    expect(no).toMatch(/await aNoDestroys\(p\)/);
  });

  it("the door reads as the app, asks the verdict and the revision, and the write holds both", () => {
    const door = read("routers/proposals/reject-in-app.ts");
    expect(door).toMatch(/refuseAgentProposalApprover\(args\.ctx\)/);
    expect(door).toMatch(/assertUserRateLimit\(/);
    expect(door).toMatch(/scopedDb\(AccessContext\.from\(args\.ctx\)\)/);
    expect(door).toMatch(/inAppRefusalVerdict\(\{/);
    expect(door).toMatch(/assertReviewedRevision\(args\.expectedRevision/);
    const router = read("routers/proposals.ts");
    expect(router).toMatch(/asSeen: input\.expectedRevision/);
    expect(router).toMatch(
      /asSeen !== undefined \? \{ from: \[ProposalStatus\.PENDING\] \}/
    );
  });
});

describe("the two rights do not cover each other", () => {
  it("proposal.approve does not hold the narrow right, and it does not hold approve", () => {
    const narrow = { subject: "proposal", action: "approve_ordinary" };
    const wide = { subject: "proposal", action: "approve" };
    expect(ORDINARY_APPROVAL_PERMISSION).toBe("proposal.approve_ordinary");
    expect(patternMatches("proposal.approve_ordinary", narrow)).toBe(true);
    expect(patternMatches("proposal.approve", narrow)).toBe(false);
    expect(patternMatches("proposal.*", narrow)).toBe(false);
    expect(patternMatches("proposal", narrow)).toBe(false);
    expect(patternMatches("proposal.approve_ordinary", wide)).toBe(false);
  });

  it("the review-verbs cut (rule 3) does not take the narrow right, and does take `*`", () => {
    expect(grantsDecision("proposal.approve_ordinary")).toBe(false);
    expect(grantsDecision("proposal.approve")).toBe(true);
    expect(grantsDecision("*")).toBe(true);
  });
});
