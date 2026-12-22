/**
 * The lens header (design note 39964291 §2), read from source like the
 * shell's other chrome tests: the top bar's left slot IS the lens, the menu
 * stays within its six rows, the project's description left its page for the
 * About panel, and the pod address left for the avatar menu.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { en, fr } from "../../_lib/lens/copy";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const lens = read("./lens-header.tsx");
const top = read("./top-nav.tsx");

describe("the lens header", () => {
  it("takes the top bar's left slot from the Synap lockup and the pod address", () => {
    expect(top).toContain("<LensHeader />");
    expect(top).not.toContain("<SynapLockup");
    // The address is said once, in the avatar menu.
    expect(top).toContain('tl("lens.signedIn", { host: podHost })');
    expect(top.match(/\{podHost\}/g) ?? []).toHaveLength(0);
  });

  it("washes the names with identity TOKENS only, through the one pure rule", () => {
    expect(lens).toContain("lensWash(");
    expect(lens).toContain("identitySlot(");
    expect(lens).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/);
  });

  it("the lens menu has at most six rows, only the ones that apply", () => {
    const menu = lens.slice(
      lens.indexOf("function LensMenu"),
      lens.indexOf("function AboutPanel")
    );
    // About · Change Home · whole space · the note · Leave (+ the divider).
    const rows =
      (menu.match(/className=\{row\}/g) ?? []).length +
      (menu.match(/role="note"/g) ?? []).length;
    expect(rows).toBeLessThanOrEqual(6);
    for (const key of [
      "lens.about",
      "lens.changeHome",
      "lens.wholeSpaceNamed",
      "lens.unfiltered",
      "lens.leave",
    ])
      expect(menu).toContain(`"${key}"`);
    // Inside a project, a space has no Home of its own to change from here.
    expect(menu).toContain("!pair && homeIsSet");
  });

  it("puts the project's description in the About panel, not on its page", () => {
    expect(lens).toContain("project.description");
    expect(lens).toContain("lens.about.readAll");
    expect(
      read("../projects/[id]/page.tsx").includes("project.description")
    ).toBe(false);
  });

  it("says every word in English and French", () => {
    expect(Object.keys(fr).sort()).toEqual(Object.keys(en).sort());
  });
});
