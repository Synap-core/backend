/**
 * Work model W14 — the lifecycle floor in `decideAgentPolicy`:
 *  - a human-only option ALWAYS proposes, even under an "auto" rule (2.075);
 *  - a move into done/lost proposes BY DEFAULT, and only a rule that NAMES
 *    the write may widen it — never a class/glob/profile-wide rule (2.8/2.85);
 *  - any other move executes once attributed (2.86), still under the origin /
 *    ceiling floors above it.
 */
import { describe, it, expect } from "vitest";
import {
  PROPOSE_REASON,
  decideAgentPolicy,
  requiredPermissionFor,
} from "./index.js";

const base = { subjectType: "entity", action: "transition" } as const;

describe("lifecycle move governance", () => {
  it("human-only options propose and no rule can widen them", () => {
    const v = decideAgentPolicy({
      ...base,
      lifecycleMove: { intoTerminal: true, humanOnly: true },
      governanceRuleVerdict: "auto",
    });
    expect(v).toMatchObject({
      verdict: "propose",
      reasonCode: "HUMAN_ONLY_STATUS",
    });
  });

  it("a move into done/lost proposes by default; a rule NAMING the write widens it", () => {
    expect(
      decideAgentPolicy({
        ...base,
        lifecycleMove: { intoTerminal: true, humanOnly: false },
      })
    ).toMatchObject({ verdict: "propose", reasonCode: "LIFECYCLE_TERMINAL" });
    expect(
      decideAgentPolicy({
        ...base,
        lifecycleMove: { intoTerminal: true, humanOnly: false },
        governanceRuleVerdict: "auto",
        governanceRuleId: "rule-explicit-transition",
        governanceRuleNamesWrite: true,
      })
    ).toEqual({
      verdict: "execute",
      governanceRuleId: "rule-explicit-transition",
    });
    // ownership does NOT decide it (rung 3 sits below)
    expect(
      decideAgentPolicy({
        ...base,
        lifecycleMove: { intoTerminal: true, humanOnly: false },
        isAgentOwnedWorkspace: true,
      }).verdict
    ).toBe("propose");
  });

  // Dogfood 2026-10-12, proposal 66f24f68: the pod's `@reversible` class row
  // auto-approved Briefed → Published. A rule that does not name the write
  // (class, glob, `*`, profile-wide — or a caller that never said) must not
  // widen a terminal move; it falls to 2.85.
  it("a broad auto rule (e.g. @reversible) does NOT widen a move into done/lost", () => {
    for (const governanceRuleNamesWrite of [false, undefined]) {
      expect(
        decideAgentPolicy({
          ...base,
          lifecycleMove: { intoTerminal: true, humanOnly: false },
          governanceRuleVerdict: "auto",
          governanceRuleId: "rule-reversible-class",
          governanceRuleNamesWrite,
          // even a strict agent's ownership/whitelist rungs sit below 2.85
          isAgentOwnedWorkspace: true,
        })
      ).toMatchObject({ verdict: "propose", reasonCode: "LIFECYCLE_TERMINAL" });
    }
  });

  // A session's end moves nothing (decision 5e377b06; plan 73fa04b5 D1), so
  // no move skips the done/lost floor any more: the retired `atSessionEnd`
  // exemption is gone, and a caller that still sends it is not obeyed.
  it("the done/lost floor holds at a session's close too (no end-move exemption)", () => {
    const staleEndMove = {
      intoTerminal: true,
      humanOnly: false,
      atSessionEnd: true,
    } as unknown as { intoTerminal: boolean; humanOnly: boolean };
    expect(
      decideAgentPolicy({ ...base, lifecycleMove: staleEndMove })
    ).toMatchObject({ verdict: "propose", reasonCode: "LIFECYCLE_TERMINAL" });
    // a broad auto rule does not widen it either (2.85 holds)
    expect(
      decideAgentPolicy({
        ...base,
        lifecycleMove: staleEndMove,
        governanceRuleVerdict: "auto",
        governanceRuleId: "rule-reversible-class",
        governanceRuleNamesWrite: false,
      })
    ).toMatchObject({ verdict: "propose", reasonCode: "LIFECYCLE_TERMINAL" });
  });

  it("a broad auto rule still widens a NON-terminal move", () => {
    expect(
      decideAgentPolicy({
        ...base,
        lifecycleMove: { intoTerminal: false, humanOnly: false },
        governanceRuleVerdict: "auto",
        governanceRuleId: "rule-reversible-class",
        governanceRuleNamesWrite: false,
        writesRequireProposal: true,
      })
    ).toEqual({
      verdict: "execute",
      governanceRuleId: "rule-reversible-class",
    });
  });

  it("a broad PROPOSE rule still tightens a terminal move (reason = the rule)", () => {
    expect(
      decideAgentPolicy({
        ...base,
        lifecycleMove: { intoTerminal: true, humanOnly: false },
        governanceRuleVerdict: "propose",
        governanceRuleNamesWrite: false,
      })
    ).toMatchObject({ verdict: "propose", reasonCode: "GOVERNANCE_RULE" });
  });

  it("a non-terminal move executes, but the origin floor still applies", () => {
    expect(
      decideAgentPolicy({
        ...base,
        lifecycleMove: { intoTerminal: false, humanOnly: false },
        writesRequireProposal: true,
      }).verdict
    ).toBe("execute");
    expect(
      decideAgentPolicy({
        ...base,
        lifecycleMove: { intoTerminal: false, humanOnly: false },
        originTrust: "untrusted",
      }).verdict
    ).toBe("propose");
  });

  // Finding 2d84febb: a session BIRTH (a session started into a playbook's
  // first stage) on a thing already done or lost reopened it with no
  // proposal. A birth that reopens always proposes, whatever the rule; a
  // birth that reopens nothing keeps 2.86.
  it("a session BIRTH move out of done/lost always proposes, whatever the rule", () => {
    const birthReopen = {
      intoTerminal: false,
      humanOnly: false,
      outOfTerminal: true,
      atSessionBirth: true,
    };
    expect(
      decideAgentPolicy({ ...base, lifecycleMove: birthReopen })
    ).toMatchObject({ verdict: "propose", reasonCode: "LIFECYCLE_REOPEN" });
    // no rule widens it, not even one naming the write
    expect(
      decideAgentPolicy({
        ...base,
        lifecycleMove: birthReopen,
        governanceRuleVerdict: "auto",
        governanceRuleId: "rule-explicit-transition",
        governanceRuleNamesWrite: true,
        isAgentOwnedWorkspace: true,
      })
    ).toMatchObject({ verdict: "propose", reasonCode: "LIFECYCLE_REOPEN" });
    // a birth that reopens nothing executes (the first stage of an open thing)
    expect(
      decideAgentPolicy({
        ...base,
        lifecycleMove: { ...birthReopen, outOfTerminal: false },
      })
    ).toEqual({ verdict: "execute" });
  });

  // Taking a finished thing back asks like finishing it: before 25 Dec 2026 a
  // reopen outside a birth fell through to 2.86, written for moves between
  // open, active and paused, and executed.
  it("a reopen outside a birth proposes; only a rule naming the write lifts it", () => {
    const reopen = {
      ...base,
      lifecycleMove: {
        intoTerminal: false,
        humanOnly: false,
        outOfTerminal: true,
      },
    };
    const asks = {
      verdict: "propose",
      reason: PROPOSE_REASON.REOPENS_FINISHED,
      reasonCode: "REOPENS_FINISHED",
    };
    expect(decideAgentPolicy(reopen)).toEqual(asks);
    expect(
      decideAgentPolicy({ ...reopen, isAgentOwnedWorkspace: true })
    ).toEqual(asks);
    expect(
      decideAgentPolicy({
        ...reopen,
        governanceRuleVerdict: "auto",
        governanceRuleId: "rule-reversible-class",
        governanceRuleNamesWrite: false,
      })
    ).toEqual(asks);
    expect(
      decideAgentPolicy({
        ...reopen,
        governanceRuleVerdict: "auto",
        governanceRuleId: "rule-explicit-transition",
        governanceRuleNamesWrite: true,
      })
    ).toEqual({
      verdict: "execute",
      governanceRuleId: "rule-explicit-transition",
    });
  });

  // Finding 6dada149: a decision is born `accepted` (done), so the born-status
  // floor asks for every one an agent captures, and the card said "Closes it"
  // although it closes nothing. A row BORN final keeps the verdict and gets
  // its own reason; a real move into done/lost keeps LIFECYCLE_TERMINAL.
  describe("a row born in a final status (create / attach floor)", () => {
    const create = { subjectType: "entity", action: "create" } as const;
    const born = { intoTerminal: true, humanOnly: false, born: true };

    it("proposes with BORN_FINAL, its own words, never 'Closes it'", () => {
      expect(decideAgentPolicy({ ...create, lifecycleMove: born })).toEqual({
        verdict: "propose",
        reason: PROPOSE_REASON.BORN_FINAL,
        reasonCode: "BORN_FINAL",
      });
    });

    it("the verdict is the move's: a rule NAMING the write widens it, a broad one does not", () => {
      expect(
        decideAgentPolicy({
          ...create,
          lifecycleMove: born,
          governanceRuleVerdict: "auto",
          governanceRuleId: "rule-decision-create",
          governanceRuleNamesWrite: true,
        })
      ).toEqual({
        verdict: "execute",
        governanceRuleId: "rule-decision-create",
      });
      expect(
        decideAgentPolicy({
          ...create,
          lifecycleMove: born,
          governanceRuleVerdict: "auto",
          governanceRuleNamesWrite: false,
          isAgentOwnedWorkspace: true,
        })
      ).toMatchObject({ verdict: "propose", reasonCode: "BORN_FINAL" });
    });

    it("a move INTO done/lost still reads LIFECYCLE_TERMINAL", () => {
      for (const lifecycleMove of [
        { intoTerminal: true, humanOnly: false },
        { intoTerminal: true, humanOnly: false, born: false },
      ]) {
        expect(decideAgentPolicy({ ...base, lifecycleMove })).toEqual({
          verdict: "propose",
          reason: PROPOSE_REASON.LIFECYCLE_TERMINAL,
          reasonCode: "LIFECYCLE_TERMINAL",
        });
      }
    });

    it("born in an open status executes; born person-only stays HUMAN_ONLY_STATUS", () => {
      expect(
        decideAgentPolicy({
          ...create,
          lifecycleMove: { intoTerminal: false, humanOnly: false, born: true },
        })
      ).toEqual({ verdict: "execute" });
      expect(
        decideAgentPolicy({
          ...create,
          lifecycleMove: { intoTerminal: true, humanOnly: true, born: true },
        })
      ).toMatchObject({ verdict: "propose", reasonCode: "HUMAN_ONLY_STATUS" });
    });
  });

  // The text capture door forces a whole batch when a member proposes
  // (`capture.execute`); rung 2.1 said "Changes its kind" for a batch whose
  // member was a decision born accepted. The member's reason rides the force.
  describe("a batch forced for a member's reason (rung 2.1)", () => {
    const batch = { subjectType: "entity", action: "create" } as const;

    it("names the member's reason, same verdict", () => {
      expect(
        decideAgentPolicy({
          ...batch,
          forcePropose: true,
          forcedForMemberReason: "BORN_FINAL",
        })
      ).toEqual({
        verdict: "propose",
        reason: PROPOSE_REASON.BORN_FINAL,
        reasonCode: "BORN_FINAL",
      });
    });

    it("without a known member reason it stays SCOPE_IDENTITY_CHANGE", () => {
      for (const forcedForMemberReason of [
        undefined,
        "NOT_A_CODE",
        "toString",
      ]) {
        expect(
          decideAgentPolicy({
            ...batch,
            forcePropose: true,
            forcedForMemberReason,
          })
        ).toMatchObject({
          verdict: "propose",
          reasonCode: "SCOPE_IDENTITY_CHANGE",
        });
      }
    });

    it("words only: a member reason without the force forces nothing", () => {
      expect(
        decideAgentPolicy({ ...batch, forcedForMemberReason: "BORN_FINAL" })
      ).toEqual(decideAgentPolicy(batch));
    });
  });

  it("transition needs write permission", () => {
    expect(requiredPermissionFor("transition")).toBe("write");
  });
});
