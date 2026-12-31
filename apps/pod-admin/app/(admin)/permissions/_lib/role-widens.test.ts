import { describe, expect, it } from "vitest";
import { setAreaLevel } from "@synap-core/types/grants";
import { roleWidens, teamRoleWidens } from "./role-widens";

const SEE = setAreaLevel([], "records", "see");
const CHANGE = setAreaLevel([], "records", "change");

describe("roleWidens", () => {
  it("is true when the new list gives something the old one did not", () => {
    expect(roleWidens(SEE, CHANGE)).toBe(true);
    expect(roleWidens(["entity.read"], ["*"])).toBe(true);
  });

  it("is false for the same list or a narrower one", () => {
    expect(roleWidens(CHANGE, CHANGE)).toBe(false);
    expect(roleWidens(CHANGE, SEE)).toBe(false);
    expect(roleWidens(["*"], CHANGE)).toBe(false);
  });
});

type Acts = Parameters<typeof teamRoleWidens>[0]["acts"];
type Base = Parameters<typeof teamRoleWidens>[0]["base"];
/** An edit of the answers alone, on a role that names records. */
const actsWiden = (base: Base, before: Acts, after: Acts) =>
  teamRoleWidens(
    { permissions: ["entity.read"], base, acts: before },
    { permissions: ["entity.read"], base, acts: after }
  );

describe("teamRoleWidens: the answers", () => {
  it("is true when an act goes from asking first to going ahead", () => {
    expect(
      actsWiden(
        "editor",
        { "record.delete": "asks_first" },
        { "record.delete": "goes_ahead" }
      )
    ).toBe(true);
    // The Editor row's own default asks first: stating nothing is that answer.
    expect(actsWiden("editor", {}, { "record.delete": "goes_ahead" })).toBe(
      true
    );
  });

  it("is true for an act that goes from never to asking first", () => {
    expect(
      actsWiden(
        "editor",
        { "record.delete": "never" },
        { "record.delete": "asks_first" }
      )
    ).toBe(true);
  });

  it("is false for the same answers, a stricter one, or words that change nothing", () => {
    expect(
      actsWiden(
        "editor",
        { "record.delete": "asks_first" },
        { "record.delete": "never" }
      )
    ).toBe(false);
    expect(actsWiden("editor", {}, { "record.delete": "asks_first" })).toBe(
      false
    );
    // A viewer base never approves, whatever is stored: nothing is given.
    expect(actsWiden("viewer", {}, { "proposal.approve": "goes_ahead" })).toBe(
      false
    );
  });
});

describe("teamRoleWidens: what a role does not name", () => {
  const viewer = (permissions: string[]) => ({
    permissions,
    base: "viewer" as const,
    acts: {},
  });

  it("is true when an edit stops naming records: nothing limits them then", () => {
    expect(
      teamRoleWidens(
        viewer(["entity.task.read", "document.read"]),
        viewer(["document.read"])
      )
    ).toBe(true);
  });

  it("is false when it starts naming a resource it left open", () => {
    expect(
      teamRoleWidens(
        viewer(["document.read"]),
        viewer(["document.read", "entity.task.read"])
      )
    ).toBe(false);
  });
});
