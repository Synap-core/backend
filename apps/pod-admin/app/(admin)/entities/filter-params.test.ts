import { describe, expect, it } from "vitest";
import { entitiesFilterFrom } from "./filter-params";

describe("the entities list opened from a link", () => {
  it("opens on the space and the kind the link names", () => {
    expect(
      entitiesFilterFrom(
        new URLSearchParams(
          "space=808939d1-86b3-4c52-a153-ae06ece2c54e&kind=lead&scope=workspace:x"
        )
      )
    ).toEqual({ space: "808939d1-86b3-4c52-a153-ae06ece2c54e", kind: "lead" });
  });

  it("ignores what is not an id or a slug, and opens unfiltered without a link", () => {
    expect(
      entitiesFilterFrom(new URLSearchParams("space=../x&kind=<b>"))
    ).toEqual({ space: null, kind: "" });
    expect(entitiesFilterFrom(null)).toEqual({ space: null, kind: "" });
  });
});
