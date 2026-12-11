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

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const space = read("../../(admin)/workspaces/[id]/page.tsx");
const project = read("../../(admin)/projects/[id]/page.tsx");
const mark = read("./editable-identity-mark.tsx");

describe("the editable mark", () => {
  it("the space page and the project page open the picker from their mark", () => {
    expect(space).toMatch(/<EditableIdentityMark\s+kind="workspace"/);
    expect(space).not.toContain("<IdentityMark");
    expect(project).toMatch(/<EditableIdentityMark\s+kind="project"/);
    expect(project).toContain("leading={");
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
