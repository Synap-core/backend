/**
 * The icon picker's host side: the space page and the project page draw their
 * mark through the ONE editable mark, and pod admin carries no picker of its
 * own (the shared `ProjectIconPicker` reaches it only as the bundle's
 * `icon-picker` cell). Source reads, like the project page's own test: a page
 * that went back to the display-only mark, or a copied picker, fails here.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { en, fr, iconPickerAbsentWords } from "./copy";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const space = read("../../(admin)/workspaces/[id]/page.tsx");
// The project's mark moved from its page to the lens header's About panel
// (design note 39964291): that is where it is changed now.
const project = read("../../(admin)/components/lens-header.tsx");
const mark = read("./editable-identity-mark.tsx");

describe("the editable mark", () => {
  it("the space page and the project's About panel open the picker from their mark", () => {
    expect(space).toMatch(/<EditableIdentityMark\s+kind="workspace"/);
    // The display-only mark; its loading shape (`<IdentityMarkSkeleton`) is not one.
    expect(space).not.toMatch(/<IdentityMark[\s/>]/);
    expect(project).toMatch(/<EditableIdentityMark\s+kind="project"/);
  });

  it("is a named button over the mark and draws the bundle's icon-picker cell, never a picker of its own", () => {
    expect(mark).toContain('aria-label={t("icon.change"');
    expect(mark).toContain('ICON_PICKER_CELL = "icon-picker"');
    expect(mark).toContain("bundleCellPlacement(status, ICON_PICKER_CELL)");
    expect(mark).toContain("<CellByKey");
    expect(mark).not.toMatch(/@synap-core\/web/);
    expect(mark).not.toMatch(/PROJECT_GLYPHS|EmojiPanel|emoji-picker/i);
  });
});

describe("the picker as a placed control, and its absent words", () => {
  it("places the cell and picks no chrome: that is the cell's own `presentation: control` declaration, read once in CellByKey", () => {
    expect(mark).not.toMatch(/chrome=/);
    expect(mark).toMatch(/PICKER_FRAME_HEIGHT = 240/);
    expect(mark).toContain("height={PICKER_FRAME_HEIGHT}");
  });

  it("a pod with no bundle is told about the plan; a bundle without the cell is told its renderers are old, with the door to update them", () => {
    for (const reason of ["no-bundle", "public-part"] as const) {
      expect(iconPickerAbsentWords(reason)).toEqual({
        kind: "plan",
        body: "icon.plan.body",
      });
    }
    const old = iconPickerAbsentWords("no-cell");
    if (old.kind !== "older") throw new Error("expected the older words");
    expect(old.title).toBe("icon.old.title");
    expect(old.door).toBe("icon.old.door");
    expect(en[old.title]).toMatch(/older/);
    expect(en[old.title]).not.toMatch(/plan/i);
    expect(fr[old.title]).toBeTruthy();
    // An admin's door is Settings, where the controls are; a member reads
    // about renderers in Building blocks (Settings would refuse them).
    expect(mark).toMatch(
      /isAdmin\s*\?\s*settingsHref\("renderers"\)\s*:\s*displayPlaceHref\("renderers"\)/
    );
  });
});
