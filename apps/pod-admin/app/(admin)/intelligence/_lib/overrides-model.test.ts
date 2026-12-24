import { describe, expect, it } from "vitest";
import {
  modelWords,
  overrideRows,
  personModelWords,
  podDefaultWords,
  targetOptions,
  type OverridesLike,
} from "./overrides-model";

const MODELS = [
  {
    id: "anthropic/claude-sonnet-4.5",
    label: "claude-sonnet-4.5",
    providerName: "Anthropic",
    isDefault: true,
  },
  {
    id: "openrouter/google/gemini-2.5-pro",
    label: "google/gemini-2.5-pro",
    providerName: "OpenRouter",
    isDefault: false,
  },
];

const DATA: OverridesLike = {
  spaces: [
    {
      workspaceId: "w1",
      spaceName: "Builder",
      modelId: "openrouter/google/gemini-2.5-pro",
    },
    { workspaceId: "w-gone", spaceName: null, modelId: "gone/model" },
  ],
  people: [
    {
      userId: "u1",
      personName: "Ann",
      email: "ann@example.com",
      modelId: "anthropic/claude-sonnet-4.5",
    },
  ],
  agentChoices: [
    {
      id: "c1",
      userId: "u2",
      personName: "Bob",
      workspaceId: "w1",
      spaceName: "Builder",
      agentType: "researcher",
      modelId: "anthropic/claude-sonnet-4.5",
    },
  ],
};

describe("overrideRows", () => {
  it("lists people first, then spaces, then per-agent choices: the order they win in", () => {
    expect(overrideRows(DATA, MODELS).map((r) => r.key)).toEqual([
      "person:u1",
      "space:w1",
      "space:w-gone",
      "agent:c1",
    ]);
  });

  it("says each model in words, and a model no longer offered as such", () => {
    const rows = overrideRows(DATA, MODELS);
    expect(rows[0]).toMatchObject({
      title: "Ann",
      model: "claude-sonnet-4.5 · Anthropic",
      missing: false,
    });
    expect(rows[2]).toMatchObject({
      title: "A space that no longer exists",
      model: "gone/model (no longer offered)",
      missing: true,
    });
    expect(rows[3]).toMatchObject({
      title: "Bob in Builder, researcher agent",
    });
  });

  it("nothing stored: no rows (the section says the pod default runs)", () => {
    expect(
      overrideRows({ spaces: [], people: [], agentChoices: [] }, MODELS)
    ).toEqual([]);
  });
});

describe("modelWords and podDefaultWords", () => {
  it("name the default model, or say no model is on", () => {
    expect(podDefaultWords(MODELS)).toBe("claude-sonnet-4.5 · Anthropic");
    expect(podDefaultWords([])).toMatch(/no model is on/);
    expect(modelWords("x/y", MODELS)).toEqual({
      text: "x/y (no longer offered)",
      missing: true,
    });
  });
});

describe("targetOptions", () => {
  it("marks a target that already has a model so choosing it changes it", () => {
    const opts = targetOptions(
      "space",
      [
        { id: "w1", label: "Builder" },
        { id: "w2", label: "Content OS" },
      ],
      DATA
    );
    expect(opts).toEqual([
      { key: "w1", label: "Builder (has a model: change it)" },
      { key: "w2", label: "Content OS" },
    ]);
    expect(
      targetOptions("person", [{ id: "u1", label: "Ann" }], DATA)[0]!.label
    ).toMatch(/has a model/);
  });
});

describe("personModelWords — the model one person's AI runs on, in words", () => {
  const MODELS = [
    {
      id: "m-son",
      label: "Claude Sonnet 5.5",
      providerName: "Anthropic",
      isDefault: false,
    },
    {
      id: "m-hai",
      label: "Claude Haiku 5.5",
      providerName: "Anthropic",
      isDefault: true,
    },
  ];
  const data = {
    people: [
      { userId: "u1", personName: "Ada", email: null, modelId: "m-son" },
    ],
  };

  it("their own choice, as words", () => {
    expect(personModelWords("u1", data, MODELS)).toEqual({
      text: "Claude Sonnet 5.5 · Anthropic",
      own: true,
    });
  });

  it("no choice: the pod default, said so", () => {
    expect(personModelWords("u2", data, MODELS)).toEqual({
      text: "Claude Haiku 5.5 · Anthropic",
      own: false,
    });
    expect(personModelWords(null, null, MODELS)?.own).toBe(false);
  });

  it("a choice no longer offered falls to the default, never shows its id", () => {
    const gone = {
      people: [
        { userId: "u1", personName: "Ada", email: null, modelId: "m-old" },
      ],
    };
    const w = personModelWords("u1", gone, MODELS);
    expect(w).toEqual({ text: "Claude Haiku 5.5 · Anthropic", own: false });
    expect(w?.text).not.toContain("m-old");
  });

  it("nothing on: null", () => {
    expect(personModelWords("u1", data, [])).toBeNull();
  });
});
