/**
 * The ONE access chooser's rules (founder, 19 Dec 2026, and decision 22 Dec
 * 2026: roles in the list, "Asks first" a setting): Normal pre-selected, Full
 * access never offered to an AI, and what Save sends is the role BY ID and
 * the posture, each only when it changed. Each row rules out a wrong
 * outcome:
 *  - a first connect pre-selects Normal (never the first listed) and sends it;
 *  - the role on is the one the pod says it HOLDS: customised or narrowed,
 *    none is on and nothing is replaced unasked;
 *  - a custom role with spaces is sent with no `where` (the pod keeps them);
 *  - how its writes land is its own setting: Read & suggest pre-sets asking
 *    first, another role never loosens what was set;
 *  - what always asks is never a choice: the floors in every mode, plus
 *    "every change" for an ask-first posture.
 */
import { describe, expect, it } from "vitest";
import {
  AGENT_ACCESS_PRESETS,
  AI_PRESET_ALWAYS_ASKS,
  AI_READ_PROPOSE_ROLE_ID,
  AI_READ_SUGGEST_ROLE_ID,
  GRANT_PRESETS,
  agentAccessPreset,
  agentAccessPresetOf,
  aiDefaultCapabilities,
  normalizeGrantPermissions,
  patternMatches,
  type GrantRole,
} from "@synap-core/types/grants";
import {
  ALL_SPACES,
  ALWAYS_ASKS,
  aiRoles,
  alwaysAskKindOf,
  alwaysAsks,
  chooserChange,
  chooserSentence,
  chooserStart,
  chooserWrites,
  defaultConnectGrants,
  pickRole,
  whereOfSelection,
  whereWords,
  type ChooserStart,
} from "./agent-access-model";

const NORMAL = normalizeGrantPermissions(aiDefaultCapabilities());
const role = (id: string) => GRANT_PRESETS.find((r) => r.id === id)!;
const allows = (perms: readonly string[], p: string) => {
  const [subject, a, b] = p.split(".");
  const req = b
    ? { subject: subject!, qualifier: a!, action: b }
    : { subject: subject!, action: a! };
  return perms.some((x) => patternMatches(x, req));
};

describe("the presets, by name and list", () => {
  it("are Normal, Ask first and Read & suggest, in that order", () => {
    expect(AGENT_ACCESS_PRESETS.map((p) => p.id)).toEqual([
      "normal",
      "ask-first",
      "read-suggest",
    ]);
    expect(role(AI_READ_PROPOSE_ROLE_ID).name).toBe("Normal");
    expect(role(AI_READ_SUGGEST_ROLE_ID).name).toBe("Read & suggest");
  });

  it("Ask first is Normal's grant with the ask-first posture", () => {
    const normal = agentAccessPreset("normal");
    const askFirst = agentAccessPreset("ask-first");
    expect(askFirst.role.grant.permissions).toEqual(
      normal.role.grant.permissions
    );
    expect(normal.posture).toBeNull();
    expect(askFirst.posture).toBe("ask-first");
  });

  it("Read & suggest reads and suggests: no run, no delete, no archive, and every write asks", () => {
    const rs = agentAccessPreset("read-suggest");
    const perms = rs.role.grant.permissions;
    expect(rs.posture).toBe("ask-first");
    expect(allows(perms, "entity.note.read")).toBe(true);
    expect(allows(perms, "entity.note.create")).toBe(true);
    expect(allows(perms, "document.update")).toBe(true);
    expect(allows(perms, "entity.note.delete")).toBe(false);
    expect(allows(perms, "playbook.run")).toBe(false);
    expect(allows(perms, "automation.archive")).toBe(false);
    expect(allows(perms, "proposal.approve")).toBe(false);
    // Strictly narrower than Normal.
    for (const p of perms) expect(NORMAL).toContain(p);
    expect(perms.length).toBeLessThan(NORMAL.length);
  });

  it("reads a live grant and posture back as its preset, and none when it is neither", () => {
    expect(agentAccessPresetOf(NORMAL, null)).toBe("normal");
    expect(agentAccessPresetOf([...NORMAL].reverse(), "ask-first")).toBe(
      "ask-first"
    );
    expect(
      agentAccessPresetOf(
        role(AI_READ_SUGGEST_ROLE_ID).grant.permissions,
        "ask-first"
      )
    ).toBe("read-suggest");
    expect(agentAccessPresetOf(NORMAL, "create-with-undo")).toBeNull();
    expect(agentAccessPresetOf(["entity.*.read"], null)).toBeNull();
  });
});

const CUSTOM: GrantRole = {
  id: "c0000000-0000-4000-8000-000000000001",
  name: "Brand editor",
  description: "",
  grant: { permissions: ["entity.*.update"], workspaceIds: ["w1"] },
  stored: true,
};
const held = (roleId: string, state: "holds" | "customised" | "narrowed") => ({
  roleId,
  match: "lineage" as const,
  state,
});
const onNormal = (posture: "ask-first" | null = null): ChooserStart =>
  chooserStart(
    [{ permissions: NORMAL }],
    posture,
    held(AI_READ_PROPOSE_ROLE_ID, "holds")
  );
const pick = (start: ChooserStart, id: string) => pickRole(start, start, id);

describe("what the chooser offers", () => {
  it("offers every role that gives something, never Full access", () => {
    const empty = { ...CUSTOM, id: "e", grant: { permissions: [] } };
    const everything = { ...CUSTOM, id: "f", grant: { permissions: ["*"] } };
    const ids = aiRoles([...GRANT_PRESETS, CUSTOM, empty, everything]).map(
      (r) => r.id
    );
    expect(ids).toContain(AI_READ_PROPOSE_ROLE_ID);
    expect(ids).toContain(CUSTOM.id);
    expect(ids).not.toContain("full-access");
    expect(ids).not.toContain("e");
    expect(ids).not.toContain("f");
  });
});

describe("where it starts", () => {
  it("a first connect pre-selects Normal in every space, keeping the posture already chosen", () => {
    const start = chooserStart([], "ask-first", undefined);
    expect(start).toMatchObject({
      firstConnect: true,
      role: AI_READ_PROPOSE_ROLE_ID,
      posture: "ask-first",
      where: ALL_SPACES,
    });
  });

  it("the role on is the one the pod says it holds, with its spaces", () => {
    const start = chooserStart(
      [{ permissions: NORMAL, workspaceIds: ["w1"] }],
      null,
      held(AI_READ_PROPOSE_ROLE_ID, "holds")
    );
    expect(start.role).toBe(AI_READ_PROPOSE_ROLE_ID);
    expect(start.where).toEqual({ kind: "spaces", ids: ["w1"] });
  });

  it("changed since (customised, narrowed) or no role: none is on, whatever it looks like", () => {
    for (const h of [
      held(AI_READ_PROPOSE_ROLE_ID, "customised"),
      held(AI_READ_PROPOSE_ROLE_ID, "narrowed"),
      undefined,
    ])
      expect(chooserStart([{ permissions: NORMAL }], null, h).role).toBeNull();
  });
});

describe("what Save sends", () => {
  it("a first connect sends Normal by its id even when untouched, and no posture", () => {
    const start = chooserStart([], null, undefined);
    const w = chooserWrites(start, start, role(AI_READ_PROPOSE_ROLE_ID));
    expect(w.role).toEqual({ presetId: AI_READ_PROPOSE_ROLE_ID });
    expect(w.posture).toBeNull();
    // The one-tap connect leaves the same thing behind, lineage included.
    expect(defaultConnectGrants()).toEqual([
      { permissions: [...NORMAL], presetId: AI_READ_PROPOSE_ROLE_ID },
    ]);
  });

  it("a custom role with spaces sends its id and no where, even with spaces picked", () => {
    const start = onNormal();
    const draft = {
      ...pick(start, CUSTOM.id),
      where: { kind: "spaces" as const, ids: ["w2"] },
    };
    expect(chooserWrites(start, draft, CUSTOM).role).toEqual({
      roleId: CUSTOM.id,
    });
    expect(chooserSentence(start, draft, CUSTOM)).toEqual({
      kind: "role",
      where: { kind: "spaces", ids: ["w1"] },
    });
  });

  it("Read & suggest pre-sets asking first; another role never loosens what was set", () => {
    const start = onNormal();
    const suggest = chooserWrites(
      start,
      pick(start, AI_READ_SUGGEST_ROLE_ID),
      role(AI_READ_SUGGEST_ROLE_ID)
    );
    expect(suggest.role).toEqual({ presetId: AI_READ_SUGGEST_ROLE_ID });
    expect(suggest.posture).toEqual({ value: "ask-first" });
    const asking = onNormal("ask-first");
    const site = chooserWrites(
      asking,
      pick(asking, "read-only-site"),
      role("read-only-site")
    );
    expect(site.posture).toBeNull();
  });

  it("chosen spaces go out as where; the posture alone sends no role", () => {
    const start = onNormal();
    const moved = { ...start, where: { kind: "spaces" as const, ids: ["w2"] } };
    expect(
      chooserWrites(start, moved, role(AI_READ_PROPOSE_ROLE_ID)).role
    ).toEqual({ presetId: AI_READ_PROPOSE_ROLE_ID, where: ["w2"] });
    const w = chooserWrites(
      start,
      { ...start, posture: "ask-first" },
      role(AI_READ_PROPOSE_ROLE_ID)
    );
    expect(w.role).toBeNull();
    expect(w.posture).toEqual({ value: "ask-first" });
  });

  it("nothing changed sends nothing, and a customised AI is never replaced unasked", () => {
    const start = onNormal();
    expect(
      chooserChange(start, start, role(AI_READ_PROPOSE_ROLE_ID)).changed
    ).toBe(false);
    const custom = chooserStart(
      [{ permissions: ["view.read"] }],
      null,
      undefined
    );
    expect(chooserWrites(custom, custom, undefined)).toEqual({
      role: null,
      posture: null,
    });
    const w = chooserWrites(
      custom,
      { ...custom, posture: "create-with-undo" },
      undefined
    );
    expect(w.role).toBeNull();
    expect(w.posture).toEqual({ value: "create-with-undo" });
    expect(
      chooserSentence(
        custom,
        { ...custom, posture: "create-with-undo" },
        undefined
      )
    ).toEqual({ kind: "posture", posture: "create-with-undo" });
  });
});

describe("Where", () => {
  it("picking All spaces, or unpicking the last space, is every space; never none", () => {
    const some = { kind: "spaces", ids: ["w1"] } as const;
    expect(whereOfSelection(some, ["w1", "__all__"], "__all__")).toEqual(
      ALL_SPACES
    );
    expect(whereOfSelection(some, [], "__all__")).toEqual(ALL_SPACES);
    expect(whereOfSelection(ALL_SPACES, ["__all__", "w2"], "__all__")).toEqual({
      kind: "spaces",
      ids: ["w2"],
    });
  });

  it("names spaces, counts them when a name is unknown, never shows an id", () => {
    const words = {
      all: "all spaces",
      count: (n: number) => `${n} spaces`,
      and: (items: string[]) => items.join(" and "),
    };
    const name = (id: string) => ({ w1: "Brand" })[id];
    expect(whereWords(ALL_SPACES, words, name)).toBe("all spaces");
    expect(whereWords({ kind: "spaces", ids: ["w1"] }, words, name)).toBe(
      "Brand"
    );
    expect(whereWords({ kind: "spaces", ids: ["w1", "w9"] }, words, name)).toBe(
      "2 spaces"
    );
  });
});

describe("what always asks you", () => {
  it("lists the kinds of act the AI preset holds only to ask, in every mode, and never fewer", () => {
    for (const podMode of ["optimistic", "careful", "custom", null] as const)
      expect(alwaysAsks({ posture: null, podMode })).toEqual(
        expect.arrayContaining(["connect", "sharing", "members"])
      );
  });

  it("reads them from AI_PRESET_ALWAYS_ASKS: every act has its words, and nothing else is claimed", () => {
    const acts = Object.keys(AI_PRESET_ALWAYS_ASKS);
    expect(acts.length).toBeGreaterThan(0);
    for (const act of acts) expect(alwaysAskKindOf(act), act).not.toBeNull();
    expect([...ALWAYS_ASKS].sort()).toEqual([
      "connect",
      "credentials",
      "members",
      "personalities",
      "sharing",
    ]);
    // A personality ask is its own row, never folded into another kind.
    expect(alwaysAskKindOf("personality.create")).toBe("personalities");
    expect(alwaysAskKindOf("personality.update")).toBe("personalities");
    // A tool's credentials always ask; its other acts are not claimed to.
    expect(alwaysAskKindOf("tool.bind_credential")).toBe("credentials");
    expect(alwaysAskKindOf("tool.unbind_credential")).toBe("credentials");
    expect(alwaysAskKindOf("tool.update")).toBeNull();
    // An AI is refused keys and (until the purge verb) deleting for good:
    // the chooser never says they ask.
    expect(ALWAYS_ASKS as readonly string[]).not.toContain("members-keys");
    expect(ALWAYS_ASKS as readonly string[]).not.toContain("purge");
    expect(alwaysAskKindOf("api_key.create")).toBeNull();
  });

  it("adds every change for an ask-first posture, and structure for a Careful pod", () => {
    expect(
      alwaysAsks({ posture: "ask-first", podMode: "optimistic" })
    ).toContain("every-change");
    expect(alwaysAsks({ posture: null, podMode: "careful" })).toContain(
      "structure"
    );
    expect(alwaysAsks({ posture: null, podMode: "optimistic" })).not.toContain(
      "every-change"
    );
  });
});
