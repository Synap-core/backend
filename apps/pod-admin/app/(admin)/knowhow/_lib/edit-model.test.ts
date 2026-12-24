import { describe, expect, it } from "vitest";
import {
  agentTypeChoices,
  agentTypesPatch,
  editPlanOf,
  sameWords,
  saveProseRule,
  type EditableRow,
} from "./edit-model";

/**
 * Which door an edit takes is decided by the row, never guessed: a rule the
 * loop wrote goes back through `skills.updateRule` with what it joins and
 * runs; anything else is the skill door, which cannot move a row into a space.
 */

const row = (over: Partial<EditableRow> = {}): EditableRow => ({
  id: "r1",
  name: "Never publish on Brand without my OK",
  body: "Never publish on Brand without my OK.",
  scope: "pod",
  workspaceId: null,
  ...over,
});

describe("an edit's door", () => {
  it("sends a loop rule back through updateRule, unchanged but for its words and where", () => {
    const plan = editPlanOf("rule", row(), {
      form: "loop",
      intent: "Never publish without OK",
      draft: true,
      factSkillId: "s1",
      automationIds: ["a1"],
    });
    expect(plan).toEqual({
      door: "rule",
      words: "Never publish without OK",
      whereChoices: ["pod", "workspace", "user"],
      draft: true,
      factSkillId: "s1",
      automationIds: ["a1"],
    });
  });

  it("sends a prose rule and a skill through the skill door, which keeps a space's own in its space", () => {
    const prose = editPlanOf("rule", row(), {
      form: "prose",
      intent: "Never publish on Brand without my OK.",
      draft: false,
      factSkillId: null,
      automationIds: [],
    });
    expect(prose?.door).toBe("skill");
    expect(prose?.whereChoices).toEqual(["pod", "user"]);
    const spaceSkill = editPlanOf(
      "skill",
      row({ scope: "workspace", workspaceId: "w1" }),
      null
    );
    expect(spaceSkill).toEqual({
      door: "skill",
      words: "Never publish on Brand without my OK.",
      whereChoices: ["workspace"],
    });
  });

  it("waits for a rule's read: no door while its form is unknown", () => {
    expect(editPlanOf("rule", row(), null)).toBeNull();
    // A rule known by its slug only (NOT_FOUND at the rule door): plain words.
    expect(editPlanOf("rule", row({ body: "" }), "words-only")).toMatchObject({
      door: "skill",
      words: "Never publish on Brand without my OK",
    });
  });
});

describe("sameWords", () => {
  it("reads a title and its words as one sentence, quotes, case and a full stop aside", () => {
    expect(sameWords("Never publish.", "“never  publish”")).toBe(true);
    expect(sameWords("Brand checklist", "Before a Brand post goes out")).toBe(
      false
    );
    expect(sameWords("", "")).toBe(false);
  });
});

describe("Which agents", () => {
  it("offers one choice per agent type, named by its agents, keeping a type no agent carries now", () => {
    expect(
      agentTypeChoices(
        [
          { name: "Claude Code", agentMetadata: { agentType: "claude-code" } },
          {
            name: "Claude Code (devbox)",
            agentMetadata: { agentType: "claude-code" },
          },
          { name: "Codex", agentMetadata: { agentType: "codex" } },
          { name: "No type", agentMetadata: null },
        ],
        ["developer"]
      )
    ).toEqual([
      { agentType: "claude-code", label: "Claude Code, Claude Code (devbox)" },
      { agentType: "codex", label: "Codex" },
      { agentType: "developer", label: "developer" },
    ]);
  });
  it("sends nothing when unchanged, null for every agent, else the types", () => {
    expect(agentTypesPatch(null, true, [])).toBeUndefined();
    expect(agentTypesPatch(["a", "b"], false, ["b", "a"])).toBeUndefined();
    expect(agentTypesPatch(["a"], true, ["a"])).toBeNull();
    expect(agentTypesPatch(null, false, ["codex"])).toEqual(["codex"]);
  });
});

describe("a prose rule saved with a new strength", () => {
  const stored = { intent: "Never publish", scope: { kind: "pod" as const } };
  const save = async (
    patch: { body?: string; scope?: "user" },
    words: string,
    strength: string
  ) => {
    const sent: unknown[] = [];
    const outcome = await saveProseRule({
      stored,
      patch,
      saveWords: async () => {
        sent.push("words");
        return { status: words };
      },
      saveStrength: async (current) => {
        sent.push(current);
        return { status: strength };
      },
    });
    return { sent, outcome };
  };

  it("saves the words first, then files the strength on the words as saved", async () => {
    const { sent, outcome } = await save(
      { body: "Never post", scope: "user" },
      "updated",
      "proposed"
    );
    expect(sent).toEqual([
      "words",
      { intent: "Never post", scope: { kind: "user" } },
    ]);
    expect(outcome).toEqual({
      status: "proposed",
      what: "strength",
      wordsSaved: true,
    });
  });

  it("files no strength over words still waiting, and says so", async () => {
    const { sent, outcome } = await save(
      { body: "Never post" },
      "proposed",
      "proposed"
    );
    expect(sent).toEqual(["words"]);
    expect(outcome).toMatchObject({ what: "words-only" });
  });

  it("sends the stored words when only the strength changed", async () => {
    const { sent, outcome } = await save({}, "updated", "proposed");
    expect(sent).toEqual([stored]);
    expect(outcome).toMatchObject({ what: "all" });
  });
});
