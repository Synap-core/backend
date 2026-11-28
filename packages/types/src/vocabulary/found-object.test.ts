import { describe, expect, it } from "vitest";
import { resolveObjectNoun } from "./index.js";
import {
  foundKindToken,
  foundObjectNoun,
  foundObjectProse,
  foundObjectSubtitle,
} from "./found-object.js";

describe("found object wording", () => {
  it("renames only the goal's wire kind to the track token", () => {
    expect(foundKindToken("goal")).toBe("track");
    for (const k of ["session", "project", "document", "view", "rule"]) {
      expect(foundKindToken(k)).toBe(k);
    }
  });

  it("keeps a line only where a person wrote it", () => {
    expect(foundObjectProse({ kind: "entity", why: " Q4  plan " })).toBe(
      "Q4 plan"
    );
    expect(foundObjectProse({ kind: "rule", why: "Never push to main" })).toBe(
      "Never push to main"
    );
    // Synthesised agent copy never reaches a reader.
    for (const kind of ["session", "automation", "document", "goal", "view"]) {
      expect(foundObjectProse({ kind, why: "markdown document" })).toBeNull();
    }
    expect(foundObjectProse({ kind: "skill", why: "  " })).toBeNull();
  });

  it("names an entity by its own kind and every other by its wire kind", () => {
    expect(
      foundObjectNoun({ kind: "entity", why: null, profileSlug: "note" })
    ).toBe("Note");
    expect(foundObjectNoun({ kind: "entity", why: null })).toBe("");
    expect(foundObjectNoun({ kind: "goal", why: null })).toBe(
      foundObjectNoun({ kind: "track", why: null })
    );
    expect(foundObjectNoun({ kind: "session", why: null })).toBe(
      resolveObjectNoun("session")
    );
  });

  it("joins noun and line, and drops what is missing", () => {
    expect(
      foundObjectSubtitle({
        kind: "entity",
        why: "Q4 plan",
        profileSlug: "task",
      })
    ).toBe("Task · Q4 plan");
    expect(
      foundObjectSubtitle({ kind: "session", why: "Session, in_progress" })
    ).toBe(resolveObjectNoun("session"));
    expect(foundObjectSubtitle({ kind: "entity", why: null })).toBe("");
  });
});
