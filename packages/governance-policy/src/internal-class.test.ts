/**
 * THE OPTIMISTIC POD (`@internal`, founder 17 Dec 2026), at the pure engine:
 * with the pod's `@internal` row on (`floorsYield.internal`) and its `auto`
 * verdict at rung 2.8, every write that stays inside the pod applies, and
 * what reaches outside, removes for good or changes who may act still asks.
 *
 * Rows chosen where a naive reading disagrees:
 *   - a soft delete (`entity.delete`) applies, a hard delete
 *     (`relation.delete`) and a purge do not, though all three are rung 2.5
 *     "destructive" verbs;
 *   - an automation EDIT and a cell create, which no switch yielded before,
 *     apply; the run choice, also a 2.09 struct door, still asks;
 *   - an html page (2.09 page) applies;
 *   - a capability run and an outward automation send still ask though an
 *     `auto` row is handed in (the outward floor);
 *   - admin and human gates (keys, members, app connect) still ask;
 *   - a person's Never still refuses;
 *   - the floors hold when the row is off, whatever rule is handed in.
 */
import { describe, expect, it } from "vitest";
import {
  INTERNAL_CLASS_EVENT_KEYS,
  INTERNAL_CLASS_PATTERN,
  INTERNAL_YIELDS_STRUCTURE_EVENT_KEYS,
  decideAgentPolicy,
  findMatchingPattern,
  isInternalClassWrite,
  isSoftDestroyWrite,
  nonWidenableFloorFor,
  type AgentPolicyInput,
} from "./index.js";

const OPTIMISTIC: NonNullable<AgentPolicyInput["floorsYield"]> = {
  agentDefinesKinds: true,
  agentBuildsStructure: true,
  internal: true,
};

/** The verdict an agent's write gets with the `@internal` row deciding 2.8. */
function decide(
  key: string,
  extra: Partial<AgentPolicyInput> = {},
  floorsYield: AgentPolicyInput["floorsYield"] = OPTIMISTIC
) {
  const dot = key.indexOf(".");
  const subjectType = key.slice(0, dot);
  const action = key.slice(dot + 1);
  // What the resolver hands in: the class row's verdict when its pattern
  // matches the write (it never NAMES a write: score 1, like a glob).
  const matched = findMatchingPattern(key, [INTERNAL_CLASS_PATTERN]);
  return decideAgentPolicy({
    subjectType,
    action,
    floorsYield,
    ...(matched ? { governanceRuleVerdict: "auto" as const } : {}),
    ...extra,
  });
}

describe("the @internal class: what it opens", () => {
  it("non-vacuity: it reaches past @reversible into structure, schema, rules, skills and soft deletes", () => {
    expect(INTERNAL_CLASS_EVENT_KEYS.length).toBeGreaterThan(60);
    for (const k of [
      "profile.create",
      "property_def.update",
      "automation.create",
      "automation.update",
      "playbook.update",
      "cell.create",
      "project.create",
      "track.create",
      "rule.create",
      "skill.create",
      "skill.update",
      "entity.delete",
      "automation.archive",
    ])
      expect(isInternalClassWrite(k), k).toBe(true);
  });

  it("never opens an outward, scope, tool, hard-delete or run-choice door", () => {
    for (const k of [
      "channel.create_external",
      "channel.bind",
      "messaging.import_history",
      "proactive.recap",
      "share.create",
      "workspaceMember.add",
      "apiKey.create",
      "aiProvider.create",
      "app.connect",
      "tool.create",
      "capability.create",
      "focus_session.grant_capability",
      "relation.delete",
      "link.delete",
      "playbook.set_run_choice",
      "cell.install",
      "project.update",
      "capability.run",
      "webhook.send",
    ])
      expect(isInternalClassWrite(k), k).toBe(false);
  });

  it("a soft delete is one; a hard delete is not", () => {
    expect(isSoftDestroyWrite("entity.delete")).toBe(true);
    expect(isSoftDestroyWrite("playbook.archive")).toBe(true);
    expect(isSoftDestroyWrite("relation.delete")).toBe(false);
    expect(isSoftDestroyWrite("automation.delete")).toBe(false);
    expect(isSoftDestroyWrite("entity.purge")).toBe(false);
  });

  it("yields the 2.09 doors no switch yielded, never the run choice", () => {
    for (const k of [
      "automation.update",
      "cell.create",
      "cell.define",
      "playbook.update",
      "profile.renderer.set",
      "widget.register",
    ])
      expect(INTERNAL_YIELDS_STRUCTURE_EVENT_KEYS, k).toContain(k);
    expect(INTERNAL_YIELDS_STRUCTURE_EVENT_KEYS).not.toContain(
      "playbook.set_run_choice"
    );
    // An install asks in every mode.
    expect(INTERNAL_YIELDS_STRUCTURE_EVENT_KEYS).not.toContain("cell.install");
    // The create / activate half stays the structure switch's.
    expect(INTERNAL_YIELDS_STRUCTURE_EVENT_KEYS).not.toContain(
      "automation.create"
    );
  });
});

describe("an optimistic pod: an agent's internal writes apply", () => {
  it("a kind, an automation, its edit, a cell, a skill and a rule", () => {
    for (const k of [
      "profile.create",
      "automation.create",
      "automation.activate",
      "automation.update",
      "playbook.update",
      "cell.create",
      "skill.create",
      "rule.create",
      "project.create",
    ])
      expect(decide(k).verdict, k).toBe("execute");
  });

  it("an html page applies", () => {
    expect(decide("document.create", { agentHtmlPage: true }).verdict).toBe(
      "execute"
    );
  });

  it("archive and a soft delete apply", () => {
    expect(decide("entity.delete").verdict).toBe("execute");
    expect(decide("automation.archive").verdict).toBe("execute");
  });
});

describe("an optimistic pod: what still asks", () => {
  it("a hard delete and a purge, even with an auto rule handed in", () => {
    for (const k of ["relation.delete", "link.delete", "entity.purge"]) {
      expect(decide(k, { governanceRuleVerdict: "auto" }), k).toMatchObject({
        verdict: "propose",
        reasonCode: "DESTRUCTIVE_HARD_FLOOR",
      });
    }
  });

  it("the run choice keeps its 2.09 floor", () => {
    expect(
      decide("playbook.set_run_choice", { governanceRuleVerdict: "auto" })
    ).toMatchObject({
      verdict: "propose",
      reasonCode: "AGENT_STRUCTURE_WRITE",
    });
  });

  it("a send outside: a capability run and an automation's webhook", () => {
    for (const k of [
      "capability.run",
      "webhook.send",
      "channel_message.send",
    ]) {
      expect(decide(k, { governanceRuleVerdict: "auto" }).verdict, k).toBe(
        "propose"
      );
    }
  });

  it("members, keys, providers, connecting apps and agents, installs", () => {
    for (const k of [
      "workspaceMember.add",
      "apiKey.create",
      "aiProvider.create",
      "app.connect",
      "installation.request",
      "tool.create",
    ]) {
      expect(decide(k, { governanceRuleVerdict: "auto" }).verdict, k).toBe(
        "propose"
      );
    }
  });

  it("a person's Never refuses", () => {
    expect(
      decide("profile.create", { governanceRuleVerdict: "deny" })
    ).toMatchObject({ verdict: "deny", reasonCode: "DENIED_BY_RULE" });
    expect(
      decide("entity.delete", { governanceRuleVerdict: "deny" }).verdict
    ).toBe("deny");
  });

  it("a write its door forces to review still asks", () => {
    expect(decide("entity.update", { forcePropose: true }).verdict).toBe(
      "propose"
    );
  });
});

describe("a careful pod (the row off): the floors hold", () => {
  it("an automation edit, a cell, an html page and a soft delete ask even with an auto rule", () => {
    const off = { agentDefinesKinds: true, agentBuildsStructure: true };
    for (const k of ["automation.update", "cell.create", "entity.delete"]) {
      expect(decide(k, { governanceRuleVerdict: "auto" }, off).verdict, k).toBe(
        "propose"
      );
    }
    expect(
      decide(
        "document.create",
        { agentHtmlPage: true, governanceRuleVerdict: "auto" },
        off
      ).verdict
    ).toBe("propose");
  });
});

describe("the rule doors see the yield (nonWidenableFloorFor)", () => {
  it("a yielded floor is not a floor; a hard delete still is", () => {
    expect(nonWidenableFloorFor("automation.update")).toBe(
      "AGENT_STRUCTURE_WRITE"
    );
    expect(nonWidenableFloorFor("automation.update", OPTIMISTIC)).toBeNull();
    expect(nonWidenableFloorFor("entity.delete", OPTIMISTIC)).toBeNull();
    expect(nonWidenableFloorFor("relation.delete", OPTIMISTIC)).toBe(
      "DESTRUCTIVE_HARD_FLOOR"
    );
  });
});

describe("RBAC roles are an admin act, never the inside class", () => {
  // `role/*` writes the permission table of `routers/roles.ts`. Its reach read
  // `schema`, so `@internal` opened it and an optimistic pod applied an
  // agent's role write with no person asked (lane L6, 17 Dec 2026).
  it("role.create and role.update are outside @internal and ask, even on an optimistic pod with an auto rule", () => {
    for (const k of ["role.create", "role.update"]) {
      expect(isInternalClassWrite(k), k).toBe(false);
      const v = decide(k, { governanceRuleVerdict: "auto" });
      expect(v.verdict, k).toBe("propose");
      expect(v.reasonCode, k).toBe("ADMIN");
    }
  });

  it("a kind's role-profile (profile.create) stays inside: only the RBAC door moved", () => {
    expect(isInternalClassWrite("profile.create")).toBe(true);
  });
});
