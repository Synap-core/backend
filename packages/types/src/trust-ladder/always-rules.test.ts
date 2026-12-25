/**
 * THE always derivation (design c38564eb, B6): per reason and level, the
 * words, and the refused approve on a floored request.
 */
import { describe, expect, it } from "vitest";
import {
  alwaysRuleName,
  deriveAlwaysRuleOptions,
  nextRungRuleDraft,
  type AlwaysRuleContext,
} from "./index.js";
import { GOVERNANCE_POLICY_SENTENCES } from "../proposals/governance-policy-sentences.js";

const UPDATE: AlwaysRuleContext = {
  proposalId: "p-1",
  agentUserId: "agent-1",
  agentName: "Claude Code",
  eventKey: "entity.update",
  profileSlug: "change",
  governanceReason: null,
};

describe("deriveAlwaysRuleOptions — the two levels", () => {
  it("offers this AI first, then your AIs, both pod-wide on this action × kind", () => {
    const o = deriveAlwaysRuleOptions(UPDATE);
    expect(o.change).toBe("Update changes");
    expect(o.approve.map((x) => [x.level, x.label])).toEqual([
      ["agent", "Always let Claude Code update changes"],
      ["pod", "Always let your AIs update changes"],
    ]);
    expect(o.approve[0]!.rule).toEqual({
      principalKind: "agent",
      agentUserId: "agent-1",
      scopeKind: "pod",
      targetKind: "action",
      targetPattern: "entity.update",
      targetProfile: "change",
      verdict: "auto",
      sourceProposalId: "p-1",
    });
    expect(o.approve[1]!.rule).toEqual({
      principalKind: "any",
      scopeKind: "pod",
      targetKind: "action",
      targetPattern: "entity.update",
      targetProfile: "change",
      verdict: "auto",
      sourceProposalId: "p-1",
    });
    expect(o.stillAsks).toBe("Sending, publishing and deleting still ask.");
    expect(o.refused).toBeNull();
  });

  it("a reopening may be allowed for good; the offer says how wide, and never that publishing still asks", () => {
    // A kind's done status may be "Published": a yes to its moves covers it.
    const says = {
      en: "This covers every status move it may make, finishing and reopening included.",
      fr: "Cela couvre tout changement de statut qui lui est permis, y compris terminer et rouvrir.",
    } as const;
    for (const locale of ["en", "fr"] as const) {
      const o = deriveAlwaysRuleOptions(
        {
          ...UPDATE,
          eventKey: "entity.transition",
          profileSlug: "post",
          governanceReason: "REOPENS_FINISHED",
        },
        { locale }
      );
      expect(o.approve.map((x) => x.level)).toEqual(["agent", "pod"]);
      expect(o.stillAsks).toBe(says[locale]);
    }
  });

  it("the AI level is the trust ladder's narrowest grant, never a space", () => {
    const o = deriveAlwaysRuleOptions({ ...UPDATE });
    expect(o.approve[0]!.rule).toEqual(
      nextRungRuleDraft({
        proposalId: "p-1",
        agentUserId: "agent-1",
        workspaceId: null,
        eventKey: "entity.update",
        profileSlug: "change",
      })
    );
    for (const x of [...o.approve, ...o.reject])
      expect(x.rule.scopeKind).toBe("pod");
  });

  it("reject twins write a deny on the same action × kind, never every kind", () => {
    const o = deriveAlwaysRuleOptions(UPDATE);
    expect(o.reject.map((x) => x.label)).toEqual([
      "Never let Claude Code update changes",
      "Never let your AIs update changes",
    ]);
    for (const x of o.reject) {
      expect(x.rule.verdict).toBe("deny");
      expect(x.rule.targetPattern).toBe("entity.update");
      expect(x.rule.targetProfile).toBe("change");
    }
    expect(o.reject[0]!.rule.agentUserId).toBe("agent-1");
    expect(o.reject[1]!.rule.principalKind).toBe("any");
  });

  it("names the saved rule in the same words", () => {
    const o = deriveAlwaysRuleOptions(UPDATE);
    expect(o.approve.map((x) => x.name)).toEqual([
      "Claude Code may update changes",
      "Your AIs may update changes",
    ]);
    expect(o.reject[0]!.name).toBe("Claude Code may not update changes");
    expect(
      alwaysRuleName(
        { ...o.approve[0]!.rule, principalKind: "agent" },
        { agentName: "Claude Code" }
      )
    ).toBe("Claude Code may update changes");
    expect(alwaysRuleName(o.approve[1]!.rule)).toBe(
      "Your AIs may update changes"
    );
    // The pod default and a glob keep their own words.
    expect(
      alwaysRuleName({
        principalKind: "any",
        targetKind: "action",
        targetPattern: "@reversible",
        verdict: "auto",
      })
    ).toBeNull();
    expect(
      alwaysRuleName({
        principalKind: "any",
        targetKind: "action",
        targetPattern: "entity.*",
        verdict: "auto",
      })
    ).toBeNull();
  });

  it("speaks French through the catalogs", () => {
    const o = deriveAlwaysRuleOptions(UPDATE, { locale: "fr" });
    expect(o.approve[0]!.label).toBe(
      "Toujours laisser Claude Code mettre à jour les changes"
    );
  });
});

describe("deriveAlwaysRuleOptions — what it refuses", () => {
  it("a floored reason offers NO approve, says which floor, keeps reject", () => {
    for (const code of [
      "AGENT_SET_OFF_AUTOMATION",
      "SCOPE_IDENTITY_CHANGE",
      "UNTRUSTED_ORIGIN",
      "DAILY_WRITE_CEILING",
      "POSSIBLE_DUPLICATE",
    ] as const) {
      const o = deriveAlwaysRuleOptions({ ...UPDATE, governanceReason: code });
      expect(o.approve, code).toEqual([]);
      expect(o.refused, code).toMatchObject({
        code,
        sentence: GOVERNANCE_POLICY_SENTENCES[code],
      });
      expect(o.reject.length, code).toBe(2);
    }
  });

  it("a reason a rule reaches still offers both levels", () => {
    for (const code of ["WRITES_REQUIRE_PROPOSAL", "GOVERNANCE_RULE"]) {
      const o = deriveAlwaysRuleOptions({ ...UPDATE, governanceReason: code });
      expect(o.approve.length, code).toBe(2);
      expect(o.refused, code).toBeNull();
    }
  });

  it("an entity write without its kind offers nothing (it would cover every kind)", () => {
    const o = deriveAlwaysRuleOptions({ ...UPDATE, profileSlug: null });
    expect(o.approve).toEqual([]);
    expect(o.reject).toEqual([]);
  });

  it("an AI the page could not name is 'this AI', never an id", () => {
    const o = deriveAlwaysRuleOptions({ ...UPDATE, agentName: null });
    expect(o.approve[0]!.label).toBe("Always let this AI update changes");
  });

  it("no AI, or no single act, offers nothing", () => {
    expect(
      deriveAlwaysRuleOptions({ ...UPDATE, agentUserId: null }).approve
    ).toEqual([]);
    expect(
      deriveAlwaysRuleOptions({ ...UPDATE, eventKey: "entity.*" }).reject
    ).toEqual([]);
    expect(
      deriveAlwaysRuleOptions({ ...UPDATE, eventKey: "capability.run" }).approve
    ).toEqual([]);
  });

  it("a non-entity write names its own subject", () => {
    const o = deriveAlwaysRuleOptions({
      ...UPDATE,
      eventKey: "document.update",
      profileSlug: null,
    });
    expect(o.approve[0]!.label).toBe("Always let Claude Code update documents");
    expect(o.approve[0]!.rule.targetProfile).toBeUndefined();
  });
});

describe("deriveAlwaysRuleOptions — a tool run", () => {
  const RUN: AlwaysRuleContext = {
    ...UPDATE,
    eventKey: "capability.run",
    profileSlug: null,
    capabilityTarget: "gmail_send",
    capabilityMayRunOnItsOwn: true,
  };

  it("keeps its own pair: the tool's run mode, and this AI's never", () => {
    const o = deriveAlwaysRuleOptions(RUN);
    expect(o.approve).toHaveLength(1);
    expect(o.approve[0]).toMatchObject({
      level: "pod",
      via: "action-mode",
      label: "Always let your AIs use “gmail_send”",
    });
    expect(o.reject).toHaveLength(1);
    expect(o.reject[0]).toMatchObject({
      level: "agent",
      label: "Never let Claude Code use “gmail_send”",
      rule: {
        principalKind: "agent",
        agentUserId: "agent-1",
        targetKind: "capability",
        targetPattern: "gmail_send",
        verdict: "deny",
      },
    });
    expect(o.stillAsks).toBeNull();
  });

  it("the tool's own ask (its run mode) is what the approve changes, so it stays", () => {
    const o = deriveAlwaysRuleOptions({
      ...RUN,
      governanceReason: "CAPABILITY_PROPOSE",
    });
    expect(o.approve).toHaveLength(1);
    expect(o.refused).toBeNull();
    // A floor no rule widens still refuses it.
    expect(
      deriveAlwaysRuleOptions({ ...RUN, governanceReason: "HUMAN_GATE" })
        .approve
    ).toEqual([]);
  });

  it("a tool that never runs on its own offers no approve", () => {
    expect(
      deriveAlwaysRuleOptions({ ...RUN, capabilityMayRunOnItsOwn: false })
        .approve
    ).toEqual([]);
    expect(
      deriveAlwaysRuleOptions({ ...RUN, capabilityTarget: "postiz_publish" })
        .approve
    ).toEqual([]);
  });
});
