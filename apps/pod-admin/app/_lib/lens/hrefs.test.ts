import { describe, expect, it } from "vitest";
import { projectGoalHref, projectSpaceHref } from "./hrefs";

const P = "d4b84ad8-6fbe-4c09-9cee-5715be1637d9";
const S = "808939d1-86b3-4c52-a153-ae06ece2c54e";

describe("the project lens paths", () => {
  it("a space seen through a project, and a goal inside it", () => {
    expect(projectSpaceHref(P, S)).toBe(`/projects/${P}/spaces/${S}`);
    expect(projectGoalHref(P, "g1")).toBe(`/projects/${P}/goals/g1`);
  });

  it("encodes what it is given", () => {
    expect(projectGoalHref(P, "a/b")).toBe(`/projects/${P}/goals/a%2Fb`);
  });
});
