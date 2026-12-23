/**
 * The ONE access chooser's rules (founder, 19 Dec 2026, decision 1): presets
 * first, Normal pre-selected, Full access never offered to an AI, and what
 * Save sends is exactly the preset's grant and posture, only when it
 * changes something. Each row rules out a wrong outcome:
 *  - a first connect pre-selects Normal (never the first listed, never Full
 *    access) and Connect sends Normal's grant;
 *  - Ask first is Normal's grant plus the ask-first posture, Read & suggest
 *    a narrower grant (no run, no delete) plus the ask-first posture;
 *  - a key already on a preset reads as it; one set kind by kind reads as
 *    custom and Save never silently replaces it;
 *  - nothing that would not change is sent (a posture-only change sends no
 *    grant, and the reverse);
 *  - what always asks is never a choice: the four floors in every mode,
 *    plus "every change" for an ask-first posture.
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
} from "@synap-core/types/grants";
import {
  ALL_SPACES,
  FULL_ACCESS_PICK,
  ALWAYS_ASKS,
  alwaysAskKindOf,
  alwaysAsks,
  chooserChange,
  chooserPicks,
  chooserSentence,
  chooserStart,
  chooserWrites,
  defaultConnectGrants,
  draftOfPick,
  pickOf,
  whereOfSelection,
  whereWords,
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

describe("what the chooser offers", () => {
  it("never offers Full access to an AI; only a person's own key gets it", () => {
    expect(chooserPicks({ personKey: false })).toEqual([
      "normal",
      "ask-first",
      "read-suggest",
    ]);
    expect(chooserPicks({ personKey: true })).toContain(FULL_ACCESS_PICK);
  });
});

describe("where it starts", () => {
  it("a first connect pre-selects Normal in every space (the declared default, not the first listed)", () => {
    const start = chooserStart([], null);
    expect(start.firstConnect).toBe(true);
    expect(pickOf(start)).toBe("normal");
    expect(start.where).toEqual(ALL_SPACES);
  });

  it("a first connect keeps the posture already chosen for it", () => {
    expect(pickOf(chooserStart([], "ask-first"))).toBe("ask-first");
  });

  it("a key on a preset reads as that preset, with its spaces", () => {
    const start = chooserStart(
      [{ permissions: NORMAL, workspaceIds: ["w1"] }],
      "ask-first"
    );
    expect(pickOf(start)).toBe("ask-first");
    expect(start.where).toEqual({ kind: "spaces", ids: ["w1"] });
    expect(start.firstConnect).toBe(false);
  });

  it("a key set kind by kind, or in several scopes, is custom: no preset is on", () => {
    expect(
      pickOf(chooserStart([{ permissions: ["entity.*.read"] }], null))
    ).toBeNull();
    const several = chooserStart(
      [{ permissions: NORMAL }, { permissions: ["view.read"] }],
      null
    );
    expect(several.custom).toBe(true);
    expect(pickOf(several)).toBeNull();
  });
});

describe("what Save sends", () => {
  it("a first connect sends Normal's grant in every space even when untouched, and no posture", () => {
    const start = chooserStart([], null);
    const w = chooserWrites(start, start);
    expect(w.grants).toEqual([{ permissions: [...NORMAL] }]);
    expect(w.posture).toBeNull();
    expect(defaultConnectGrants()).toEqual(w.grants);
  });

  it("Ask first on a Normal key sends only the posture", () => {
    const start = chooserStart([{ permissions: NORMAL }], null);
    const w = chooserWrites(start, draftOfPick("ask-first", start.where));
    expect(w.grants).toBeNull();
    expect(w.posture).toEqual({ value: "ask-first" });
  });

  it("Read & suggest sends its narrower grant and the ask-first posture", () => {
    const start = chooserStart([{ permissions: NORMAL }], null);
    const w = chooserWrites(start, draftOfPick("read-suggest", start.where));
    expect(w.grants).toEqual([
      {
        permissions: [
          ...normalizeGrantPermissions(
            role(AI_READ_SUGGEST_ROLE_ID).grant.permissions
          ),
        ],
      },
    ]);
    expect(w.posture).toEqual({ value: "ask-first" });
  });

  it("chosen spaces go out as workspaceIds; all spaces as none", () => {
    const start = chooserStart([{ permissions: NORMAL }], null);
    const w = chooserWrites(start, {
      ...start,
      where: { kind: "spaces", ids: ["w2"] },
    });
    expect(w.grants).toEqual([
      { permissions: [...NORMAL], workspaceIds: ["w2"] },
    ]);
    expect(w.posture).toBeNull();
  });

  it("nothing changed sends nothing, and a custom key is never replaced unasked", () => {
    const start = chooserStart([{ permissions: NORMAL }], null);
    expect(chooserChange(start, start).changed).toBe(false);
    const custom = chooserStart(
      [{ permissions: ["entity.*.read"], projectIds: ["p1"] }],
      null
    );
    expect(chooserWrites(custom, custom)).toEqual({
      grants: null,
      posture: null,
    });
    // Only how its writes land changed: the custom grant stays as it is.
    const w = chooserWrites(custom, { ...custom, posture: "create-with-undo" });
    expect(w.grants).toBeNull();
    expect(w.posture).toEqual({ value: "create-with-undo" });
  });
});

describe("the sentence above Save", () => {
  it("says nothing changes, the preset it will have and where, or the posture alone", () => {
    const start = chooserStart([{ permissions: NORMAL }], null);
    expect(chooserSentence(start, start)).toEqual({ kind: "none" });
    expect(
      chooserSentence(start, draftOfPick("ask-first", ALL_SPACES))
    ).toEqual({ kind: "preset", pick: "ask-first", where: ALL_SPACES });
    const custom = chooserStart([{ permissions: ["view.read"] }], null);
    expect(
      chooserSentence(custom, { ...custom, posture: "ask-first" })
    ).toEqual({ kind: "posture", posture: "ask-first" });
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
      "members",
      "personalities",
      "sharing",
    ]);
    // A personality ask is its own row, never folded into another kind.
    expect(alwaysAskKindOf("personality.create")).toBe("personalities");
    expect(alwaysAskKindOf("personality.update")).toBe("personalities");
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
