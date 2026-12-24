import { describe, it, expect } from "vitest";
import { readStoredEnumOptions } from "./property-enum.js";
import {
  mergeSystemDef,
  SYSTEM_CHOICES_GIVEN_KEY,
} from "./system-def-merge.js";

const desired = {
  constraints: { enum: ["site", "private-app", "landing"], maxLength: 10 },
  uiHints: { label: "App type", inputType: "select" },
};

describe("mergeSystemDef", () => {
  it("keeps every hint the person has and writes none back: a hint they cleared stays cleared", () => {
    const { value, waiting } = mergeSystemDef(
      {
        constraints: { enum: ["site", "private-app", "landing"] },
        uiHints: { label: "Kind", inputType: "radio", color: "red" },
      },
      { ...desired, uiHints: { ...desired.uiHints, helpText: "x" } }
    );
    expect(value.uiHints).toMatchObject({
      label: "Kind",
      inputType: "radio",
      color: "red",
    });
    expect(value.uiHints).not.toHaveProperty("helpText");
    expect(waiting.hints.sort()).toEqual(["inputType", "label"]);
  });

  it("no hint Synap declares is written back, whichever one a person cleared", () => {
    // Derived from the declared hints, never a list: clear each in turn.
    const synap = {
      ...desired,
      uiHints: { ...desired.uiHints, helpText: "x", displayAs: "badge" },
    };
    for (const cleared of Object.keys(synap.uiHints)) {
      const pod = Object.fromEntries(
        Object.entries(synap.uiHints).filter(([k]) => k !== cleared)
      );
      const { value } = mergeSystemDef(
        {
          constraints: { enum: ["site", "private-app", "landing"] },
          uiHints: pod,
        },
        synap
      );
      expect(value.uiHints, `${cleared} stays cleared`).not.toHaveProperty(
        cleared
      );
    }
  });

  it("brings back a needed choice, its label free; the rest waits when no record", () => {
    const { value, waiting } = mergeSystemDef(
      { constraints: { enum: ["site"] }, uiHints: {} },
      desired,
      ["private-app"]
    );
    expect(value.constraints.enum).toEqual(["site", "private-app"]);
    expect(waiting.choices).toEqual(["landing"]);
  });

  it("a choice new to the pod (not on its record) arrives; a removed one does not", () => {
    const { value, waiting } = mergeSystemDef(
      {
        constraints: { enum: ["site", "private-app"] },
        uiHints: { [SYSTEM_CHOICES_GIVEN_KEY]: ["site", "private-app"] },
      },
      desired
    );
    expect(value.constraints.enum).toEqual(["site", "private-app", "landing"]);
    const removed = mergeSystemDef(
      {
        constraints: { enum: ["site", "private-app"] },
        uiHints: {
          [SYSTEM_CHOICES_GIVEN_KEY]: ["site", "private-app", "landing"],
        },
      },
      desired
    );
    expect(removed.value.constraints.enum).toEqual(["site", "private-app"]);
    expect(removed.waiting.choices).toEqual(["landing"]);
    expect(waiting.choices).toEqual([]);
  });

  it("records every declared choice as judged, and converges the other constraints", () => {
    const { value } = mergeSystemDef(
      { constraints: { enum: ["site"], maxLength: 99 }, uiHints: {} },
      desired
    );
    expect(value.uiHints[SYSTEM_CHOICES_GIVEN_KEY]).toEqual([
      "landing",
      "private-app",
      "site",
    ]);
    expect(value.constraints.maxLength).toBe(10);
  });

  it("a choice arriving on a plain list leaves every other choice in the picker, in order", () => {
    const { value } = mergeSystemDef(
      {
        constraints: { enum: ["site", "mine"] },
        uiHints: { [SYSTEM_CHOICES_GIVEN_KEY]: ["site"] },
      },
      {
        constraints: { enum: ["site", "private-app"] },
        uiHints: {},
      }
    );
    // Read through the mapper a picker uses, not the stored value.
    expect(
      readStoredEnumOptions({ constraints: value.constraints })?.map(
        (o) => o.key
      )
    ).toEqual(["site", "mine", "private-app"]);
  });

  it("their labels are kept when a choice arrives on a list that has them", () => {
    const { value } = mergeSystemDef(
      {
        constraints: {
          enum: ["site", "landing"],
          enumOptions: [
            { key: "landing", label: "Page" },
            { key: "site", label: "Website" },
          ],
        },
        uiHints: { [SYSTEM_CHOICES_GIVEN_KEY]: ["site", "landing"] },
      },
      {
        constraints: { enum: ["site", "landing", "private-app"] },
        uiHints: {},
      },
      ["private-app"]
    );
    expect(
      readStoredEnumOptions({ constraints: value.constraints })?.map((o) => [
        o.key,
        o.label,
      ])
    ).toEqual([
      ["site", "Website"],
      ["landing", "Page"],
      ["private-app", undefined],
    ]);
  });
});
