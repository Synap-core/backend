/**
 * The reading of an agent's personality ask (`personality/create | update |
 * archive`, decision 689e87e9): the text agents would wear, whole, and for an
 * edit what it was when filed (`__before`); nothing guessed when missing.
 */
import { describe, expect, it } from "vitest";
import { personalityRequestView } from "./personality.js";
import { objectTextPath, textIsObject } from "./object-text.js";
import { readProposal, readingKindOf } from "./index.js";

const FIELDS = {
  slug: "release-editor",
  name: "Release editor",
  icon: null,
  description: "Writes the notes",
  instructions: "Write release notes in plain words.",
  skills: ["system/synap/asks"],
  contextRefs: [],
  toolEmphasis: [],
  modelTier: null,
  scope: "person",
};

describe("an agent's personality ask", () => {
  it("is registered for the three doors and read from the gate's nested payload", () => {
    for (const act of ["create", "update", "archive"])
      expect(
        readingKindOf({ targetType: "personality", proposalType: act })
      ).toBe("personality");
    const reading = readProposal({
      targetType: "personality",
      proposalType: "create",
      data: { changeType: "create", data: FIELDS },
    });
    expect(reading.key).toBe("personality/create");
    expect(reading.body).toEqual({
      kind: "personality",
      personality: {
        act: "create",
        slug: "release-editor",
        scope: "person",
        fields: {
          name: "Release editor",
          icon: null,
          description: "Writes the notes",
          instructions: "Write release notes in plain words.",
          skills: ["system/synap/asks"],
          toolEmphasis: [],
          modelTier: null,
        },
        before: null,
        changed: [],
      },
    });
  });

  it("an edit carries what it was and names only the fields it changes", () => {
    const view = personalityRequestView(
      {
        data: {
          ...FIELDS,
          instructions: "Shorter notes.",
          __before: { ...FIELDS, instructions: "Long notes." },
        },
      },
      "update"
    );
    expect(view?.changed).toEqual(["instructions"]);
    expect(view?.before?.instructions).toBe("Long notes.");
    expect(view?.fields.instructions).toBe("Shorter notes.");
  });

  it("an archive reads what it takes away", () => {
    const view = personalityRequestView(
      {
        id: "row-1",
        slug: "release-editor",
        scope: "person",
        name: "Release editor",
        __before: FIELDS,
      },
      "personality.archive"
    );
    expect(view).toMatchObject({
      act: "archive",
      before: null,
      fields: { instructions: "Write release notes in plain words." },
    });
  });

  it("is generic when the payload names no personality", () => {
    expect(personalityRequestView({}, "create")).toBeNull();
    expect(personalityRequestView(FIELDS, "delete")).toBeNull();
    expect(
      personalityRequestView({ ...FIELDS, scope: "space" }, "create")
    ).toBeNull();
    expect(
      readProposal({
        targetType: "personality",
        proposalType: "update",
        data: {},
      }).body
    ).toEqual({ kind: "generic" });
  });

  it("its instructions are the object's own text (drawn as a text change)", () => {
    expect(textIsObject("personality")).toBe(true);
    expect(objectTextPath("personality", [{ path: "instructions" }])).toBe(
      "instructions"
    );
  });
});
