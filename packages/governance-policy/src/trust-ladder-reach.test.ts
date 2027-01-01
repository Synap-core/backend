import { describe, it, expect } from "vitest";
import {
  ADMIN_ACTIONS,
  AGENT_SCHEMA_DEFINITION_EVENT_KEYS,
  AGENT_STRUCTURE_WRITE_EVENT_KEYS,
  ARBITRARY_EXECUTION_EVENT_KEYS,
  DESTRUCTIVE_ACTIONS,
  HUMAN_GATE_EVENT_KEYS,
  PROPOSE_REASON,
  decideAgentPolicy,
  isReversibleWrite,
  type AgentPolicyInput,
} from "./index.js";
// Cross-package SOURCE import, test-only: `@synap-core/types` cannot import the
// engine, so the trust ladder MIRRORS the reason-code reach and this file is
// its tripwire (the `non-widenable-floor.test.ts` precedent).
import {
  GOVERNANCE_REASON_RULE_REACH,
  ruleCanReachReason,
} from "../../types/src/trust-ladder/index.js";

/**
 * TRIPWIRE — the trust ladder's "can an `auto` rule reach this proposal?"
 * table (`GOVERNANCE_REASON_RULE_REACH`) must agree with the ENGINE.
 *
 * For every reason code the engine can emit, a fixture drives
 * `decideAgentPolicy` to exactly that code, then re-runs it with a rung-2.8
 * `auto` verdict. A code the ladder calls `rule`/`below` MUST flip to execute;
 * a code it calls `floor` must NOT — with one stated exception below. A next
 * rung offered on a `floor` item would store a rule that never fires, or worse,
 * one that widens past a floor if the engine ever reordered.
 *
 * DERIVED, not hand-listed: the fixture table is keyed by `PROPOSE_REASON`
 * and the first test asserts its key set EQUALS the engine's, so a new reason
 * code fails here until it has a fixture AND a classification.
 *
 * WHAT IT DOES NOT COVER: a code the engine emits at TWO rungs (`CHANNEL_PROPOSE`
 * at 2.7x and 7) is classified `ambiguous` and never offered; only one of its
 * sites is driven here. `HOST_ASKS_FIRST` is `ambiguous` too: the engine flips
 * it under an `auto` rule for the principal it judges (the computer), but the
 * ladder offers the AGENT's rule, which reaches the computer's pass only
 * through a host seed (`host-seed.ts`), so it is never offered. `AGENT_OWNED_DESTRUCTIVE` is only reachable once 2.5
 * yields (the optimistic pod's yield, for a soft delete; 2.5 returns first otherwise); a
 * rule WOULD flip it, so it is classified `floor` as "never offered" — and its
 * action is destructive, which the reversibility input excludes as well.
 */

const key = (k: string) => {
  const dot = k.lastIndexOf(".");
  return { subjectType: k.slice(0, dot), action: k.slice(dot + 1) };
};

const FIXTURES: Record<keyof typeof PROPOSE_REASON, AgentPolicyInput> = {
  ADMIN: key(ADMIN_ACTIONS.find((k) => k.includes("."))!),
  HUMAN_GATE: key(HUMAN_GATE_EVENT_KEYS[0]!),
  ARBITRARY_EXECUTION: key(ARBITRARY_EXECUTION_EVENT_KEYS[0]!),
  POD_ADMIN_SCHEMA_CHANGE: {
    subjectType: "property_def",
    action: "create",
    podAdminSchemaChange: true,
  },
  AGENT_SCHEMA_DEFINITION: key(AGENT_SCHEMA_DEFINITION_EVENT_KEYS[0]!),
  AGENT_STRUCTURE_WRITE: key(AGENT_STRUCTURE_WRITE_EVENT_KEYS[0]!),
  SCOPE_IDENTITY_CHANGE: {
    subjectType: "entity",
    action: "update",
    forcePropose: true,
  },
  // The entity door's own reason for an AI's change of home space.
  HOME_SPACE_CHANGE: {
    subjectType: "entity",
    action: "update",
    forcePropose: true,
    forcedForMemberReason: "HOME_SPACE_CHANGE",
  },
  PROJECT_FILING: {
    subjectType: "project",
    action: "file_entities",
    forcePropose: true,
  },
  // The confused-deputy guard: a person's automation an AI's change set off.
  AGENT_SET_OFF_AUTOMATION: {
    subjectType: "entity",
    action: "update",
    forcePropose: true,
    setOffAutomation: true,
  },
  // An agent withdrawing a step that waits on the person: the door's own
  // reason, carried with its force.
  WITHDRAWS_PERSONS_ASK: {
    subjectType: "focus_session",
    action: "update",
    forcePropose: true,
    forcedForMemberReason: "WITHDRAWS_PERSONS_ASK",
  },
  // A write in a session that asks first: the gate's (and the capture
  // graph's) reason, carried with the session's force.
  SESSION_ASKS_FIRST: {
    subjectType: "entity",
    action: "update",
    forcePropose: true,
    forcedForMemberReason: "SESSION_ASKS_FIRST",
  },
  // An agent releasing a blocker that is not its own: the link door's own
  // reason, carried with its force (the release is judged as the session's
  // update, `releasesSessionBlocker`).
  RELEASES_BLOCKER_NOT_ITS_OWN: {
    subjectType: "focus_session",
    action: "update",
    forcePropose: true,
    forcedForMemberReason: "RELEASES_BLOCKER_NOT_ITS_OWN",
  },
  // An agent rewriting a whole document: the patch door's own reason.
  WHOLE_REWRITE: {
    subjectType: "document",
    action: "update",
    forcePropose: true,
    forcedForMemberReason: "WHOLE_REWRITE",
  },
  // An agent changing a page's scripts or handlers: the patch door's own reason.
  PAGE_CODE_CHANGE: {
    subjectType: "document",
    action: "update",
    forcePropose: true,
    forcedForMemberReason: "PAGE_CODE_CHANGE",
  },
  // An agent changing an approved skill or rule: the skill doors' own reason,
  // carried with their force.
  APPROVED_SKILL_EDIT: {
    subjectType: "skill",
    action: "update",
    forcePropose: true,
    forcedForMemberReason: "APPROVED_SKILL_EDIT",
  },
  CRITERIA_CHANGE: {
    subjectType: "focus_session",
    action: "update",
    criteriaChange: true,
  },
  POSSIBLE_DUPLICATE: {
    subjectType: "entity",
    action: "create",
    possibleDuplicate: true,
  },
  DESTRUCTIVE_HARD_FLOOR: {
    subjectType: "entity",
    action: DESTRUCTIVE_ACTIONS[0]!,
  },
  // Rung 2.52: a send outside (act type), no other floor on the key.
  IRREVERSIBLE_ACT: {
    subjectType: "webhook",
    action: "send",
  },
  UNTRUSTED_ORIGIN: {
    subjectType: "entity",
    action: "update",
    originTrust: "untrusted",
  },
  DAILY_WRITE_CEILING: {
    subjectType: "entity",
    action: "update",
    ceilingVerdict: "propose",
  },
  USER_OBSERVATION_INFERENCE: {
    subjectType: "entity",
    action: "create",
    subjectProfileSlug: "user_observation",
  },
  CAPABILITY_PROPOSE: {
    subjectType: "capability",
    action: "run",
    capabilityGovernance: "propose",
  },
  GOVERNANCE_RULE: {
    subjectType: "entity",
    action: "update",
    governanceRuleVerdict: "propose",
  },
  AGENT_OWNED_DESTRUCTIVE: {
    subjectType: "entity",
    action: DESTRUCTIVE_ACTIONS[0]!,
    isAgentOwnedWorkspace: true,
    // Reached only once 2.5 yields: the optimistic pod's yield for a soft
    // delete (`entity.delete`), with no rule deciding at 2.8.
    floorsYield: { internal: true },
  },
  WRITES_REQUIRE_PROPOSAL: {
    subjectType: "entity",
    action: "update",
    writesRequireProposal: true,
  },
  CHANNEL_PROPOSE: {
    subjectType: "entity",
    action: "update",
    channelCapabilities: { canAct: false, canPropose: true },
  },
  HUMAN_ONLY_STATUS: {
    subjectType: "entity",
    action: "transition",
    lifecycleMove: { intoTerminal: true, humanOnly: true },
  },
  LIFECYCLE_TERMINAL: {
    subjectType: "entity",
    action: "transition",
    lifecycleMove: { intoTerminal: true, humanOnly: false },
  },
  // A row born done/lost (the create door's floor): the same rung 2.85.
  BORN_FINAL: {
    subjectType: "entity",
    action: "create",
    lifecycleMove: { intoTerminal: true, humanOnly: false, born: true },
  },
  LIFECYCLE_REOPEN: {
    subjectType: "entity",
    action: "transition",
    lifecycleMove: {
      intoTerminal: false,
      humanOnly: false,
      outOfTerminal: true,
      atSessionBirth: true,
    },
  },
  REOPENS_FINISHED: {
    subjectType: "entity",
    action: "transition",
    lifecycleMove: {
      intoTerminal: false,
      humanOnly: false,
      outOfTerminal: true,
    },
  },
  // The host step's second pass: the agent's COMPUTER asks.
  HOST_ASKS_FIRST: {
    subjectType: "entity",
    action: "update",
    writesRequireProposal: true,
    hostPass: true,
  },
};

describe("trust ladder reach ↔ the engine", () => {
  it("classifies EXACTLY the engine's reason codes (a new code fails here)", () => {
    const engine = Object.keys(PROPOSE_REASON).sort();
    expect(Object.keys(GOVERNANCE_REASON_RULE_REACH).sort()).toEqual(engine);
    expect(Object.keys(FIXTURES).sort()).toEqual(engine);
    // Non-vacuity: the table is the size of the engine, and both halves exist.
    expect(engine.length).toBeGreaterThan(10);
    const reaches = Object.values(GOVERNANCE_REASON_RULE_REACH);
    expect(reaches).toContain("floor");
    expect(reaches).toContain("rule");
  });

  it("each fixture drives the engine to exactly its own code", () => {
    for (const [code, input] of Object.entries(FIXTURES)) {
      const decided = decideAgentPolicy(input);
      expect(decided.verdict, code).toBe("propose");
      expect(
        decided.verdict === "propose" ? decided.reasonCode : undefined,
        code
      ).toBe(code);
    }
  });

  it("rule/below codes flip to execute under an `auto` rule; floor codes do not", () => {
    for (const [code, input] of Object.entries(FIXTURES)) {
      // The rule the ladder OFFERS (`nextRungRuleDraft`) is always an EXACT
      // action rule — it names the write — so that is the rule modelled here.
      // (A broad rule naming nothing does NOT reach LIFECYCLE_TERMINAL —
      // lifecycle-move.test.ts.)
      const withRule = decideAgentPolicy({
        ...input,
        governanceRuleVerdict: "auto",
        governanceRuleNamesWrite: true,
      });
      const reach = (GOVERNANCE_REASON_RULE_REACH as Record<string, string>)[
        code
      ];
      if (reach === "rule" || reach === "below") {
        expect(withRule.verdict, code).toBe("execute");
        expect(ruleCanReachReason(code), code).toBe(true);
        continue;
      }
      expect(ruleCanReachReason(code), code).toBe(false);
      if (code === "AGENT_OWNED_DESTRUCTIVE") {
        // The stated exception: a rule would flip it, so it is NEVER offered —
        // and its action is destructive, so reversibility refuses it too.
        expect(isReversibleWrite(`${input.subjectType}.${input.action}`)).toBe(
          false
        );
        continue;
      }
      if (reach === "ambiguous") continue;
      expect(withRule.verdict, code).not.toBe("execute");
    }
  });
});
