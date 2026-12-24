/**
 * A place's mark follows the ProjectMark rule through the shared doors: the
 * stored slot, else one derived from the id (stable, never written back); a
 * stored emoji or glyph, else the initials. A space and a project with the
 * same identity draw the same mark (decision 8ec6b558).
 */
import { describe, expect, it } from "vitest";
import { Briefcase } from "lucide-react";
import { resolveProjectColorSlot } from "@synap-core/types/projects";
import { glyphIcon } from "../object/kind-icon";
import {
  identityColor,
  identityMarkFace,
  settingsIdentity,
} from "./identity-mark-model";

describe("identityMarkFace", () => {
  it("draws the stored slot and emoji", () => {
    expect(
      identityMarkFace({ id: "p1", name: "Launch", colorSlot: 5, icon: "🚀" })
    ).toEqual({
      kind: "emoji",
      emoji: "🚀",
      color: "var(--synap-identity-5)",
      initials: "LA",
    });
  });

  it("reads a glyph by its lucide name", () => {
    expect(
      identityMarkFace({ id: "s1", name: "Sales", icon: "glyph:briefcase" })
    ).toMatchObject({ kind: "glyph", glyph: "briefcase" });
  });

  it("derives the slot from the id when none is chosen, the same one ProjectMark derives", () => {
    const face = identityMarkFace({ id: "space-xyz", name: "Brand" });
    expect(face.color).toBe(
      `var(--synap-identity-${resolveProjectColorSlot({ id: "space-xyz" })})`
    );
    // Stable: the same id gives the same colour on every read.
    expect(identityColor({ id: "space-xyz" })).toBe(face.color);
  });

  it("falls back to the initials for a malformed icon or slot", () => {
    const face = identityMarkFace({
      id: "s2",
      name: "Content OS",
      colorSlot: 99,
      icon: "not an icon",
    });
    expect(face).toMatchObject({ kind: "initials", initials: "CO" });
    expect(face.color).toBe(
      `var(--synap-identity-${resolveProjectColorSlot({ id: "s2" })})`
    );
  });
});

describe("glyphIcon", () => {
  it("maps a kebab lucide name to the bundled icon, and an unknown one to null", () => {
    expect(glyphIcon("briefcase")).toBe(null);
    expect(glyphIcon("building-2")).not.toBe(null);
    expect(glyphIcon("git-pull-request")).not.toBe(null);
    expect(glyphIcon("no-such-glyph")).toBe(null);
    // Not carried by this bundle: the mark draws the initials, never a cube.
    expect(glyphIcon("briefcase")).not.toBe(Briefcase);
  });
});

describe("settingsIdentity (the space header's mark reads settings.identity)", () => {
  it("reads the stored slot and icon", () => {
    expect(
      settingsIdentity({ identity: { colorSlot: 5, icon: "glyph:briefcase" } })
    ).toEqual({ colorSlot: 5, icon: "glyph:briefcase" });
  });

  it("none stored, or a malformed value, is none chosen", () => {
    const none = { colorSlot: null, icon: null };
    expect(settingsIdentity({})).toEqual(none);
    expect(settingsIdentity(null)).toEqual(none);
    expect(settingsIdentity({ identity: "x" })).toEqual(none);
    expect(settingsIdentity({ identity: { colorSlot: 99, icon: 3 } })).toEqual(
      none
    );
    expect(settingsIdentity({ identity: { colorSlot: 1.5 } })).toEqual(none);
  });

  it("feeds the mark: a stored glyph is drawn, not the initials", () => {
    const face = identityMarkFace({
      id: "s-1",
      name: "Brand",
      ...settingsIdentity({
        identity: { colorSlot: 5, icon: "glyph:briefcase" },
      }),
    });
    expect(face.kind).toBe("glyph");
    expect(face.color).toBe("var(--synap-identity-5)");
  });
});
