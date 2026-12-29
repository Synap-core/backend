import { describe, expect, it } from "vitest";
import { linkedSlugsOf, targetsOf } from "./link-targets.js";

describe("targetsOf — the kinds a link field points to", () => {
  it("reads the list first, else the single target, else none", () => {
    expect(
      targetsOf({ targetProfileId: "c", targetProfileIds: ["c", "p"] })
    ).toEqual(["c", "p"]);
    expect(targetsOf({ targetProfileId: "c", targetProfileIds: null })).toEqual(
      ["c"]
    );
    expect(targetsOf({ targetProfileId: "c", targetProfileIds: [] })).toEqual([
      "c",
    ]);
    expect(targetsOf({})).toEqual([]);
  });

  it("leaves out repeats and blanks", () => {
    expect(targetsOf({ targetProfileIds: ["c", "", "c", "p"] })).toEqual([
      "c",
      "p",
    ]);
  });
});

describe("linkedSlugsOf — the kinds a resolved picker offers", () => {
  it("reads the list first, else the single slug, else none", () => {
    expect(
      linkedSlugsOf({
        linkedProfileSlug: "company",
        linkedProfileSlugs: ["company", "person"],
      })
    ).toEqual(["company", "person"]);
    expect(linkedSlugsOf({ linkedProfileSlug: "person" })).toEqual(["person"]);
    expect(linkedSlugsOf({ linkedProfileSlugs: [] })).toEqual([]);
    expect(linkedSlugsOf(null)).toEqual([]);
  });
});
