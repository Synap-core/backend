import { describe, expect, it } from "vitest";
import type { KnowhowSkillSource } from "../../../_lib/knowhow/knowhow-model";
import { newPersonalitySlug, pickedIds, refsToSend } from "./personality-model";

const row = (id: string, slug: string | null): KnowhowSkillSource => ({
  id,
  slug,
  name: `Name ${id}`,
  kind: "instruction",
  approved: true,
});
const SKILLS = [row("1", "biz/plan"), row("2", null), row("3", "tone")];

describe("a personality's refs through an edit", () => {
  it("never takes a ref already in use for a new one", () => {
    expect(newPersonalitySlug("The Critic", [])).toBe("the-critic");
    expect(
      newPersonalitySlug("The Critic", ["the-critic", "the-critic-2"])
    ).toBe("the-critic-3");
  });

  it("reads a ref written as a slug or as a row id", () => {
    expect(pickedIds(["biz/plan", "2", "gone"], SKILLS)).toEqual(["1", "2"]);
  });

  it("keeps what it cannot name, drops what was unpicked, adds by slug else id", () => {
    expect(refsToSend(["biz/plan", "gone"], ["2", "3"], SKILLS)).toEqual([
      "gone",
      "2",
      "tone",
    ]);
  });
});
