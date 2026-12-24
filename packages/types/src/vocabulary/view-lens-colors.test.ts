import { describe, expect, it } from "vitest";
import {
  OBJECT_KINDS,
  VIEW_LENS_COLORS,
  VIEW_LENS_ICONS,
  resolveObjectIdentity,
} from "./index.js";

/**
 * Each view TYPE reads as its own colour and its own icon (founder, 7 Dec
 * 2026), from ONE door: `resolveObjectIdentity("view", profile, lens)`. The
 * colour map has exactly the icon map's keys, every value is an identity
 * TOKEN, and no lens borrows a hue that already means a state (ochre 1 =
 * needs you, sage 3 = done) or another kind (clay 4 = Document, plum 5 =
 * Cell).
 */
const TOKEN = /^var\(--synap-identity-(\d+)\)$/;

describe("view lens colours", () => {
  it("has a colour for every lens that has an icon, and no other", () => {
    expect(Object.keys(VIEW_LENS_COLORS).sort()).toEqual(
      Object.keys(VIEW_LENS_ICONS).sort()
    );
  });

  it("uses only identity tokens, off the state hues and the Document and Cell hues", () => {
    const slots = Object.entries(VIEW_LENS_COLORS).map(([lens, color]) => {
      const m = TOKEN.exec(color);
      expect(m, `${lens}: ${color}`).not.toBeNull();
      return Number(m![1]);
    });
    for (const reserved of [1, 3, 4, 5]) expect(slots).not.toContain(reserved);
    // Families, not one hue per lens: the eye learns 8 colours.
    expect(new Set(slots).size).toBe(8);
    expect(OBJECT_KINDS.document!.color).toBe("var(--synap-identity-4)");
    expect(OBJECT_KINDS.cell!.color).toBe("var(--synap-identity-5)");
  });

  it("a view reads as its lens: icon AND colour swap together", () => {
    const kanban = resolveObjectIdentity("view", null, "kanban");
    expect(kanban.icon).toBe(VIEW_LENS_ICONS.kanban);
    expect(kanban.color).toBe(VIEW_LENS_COLORS.kanban);
    const calendar = resolveObjectIdentity("view", null, "calendar");
    expect(calendar.color).not.toBe(kanban.color);
    // No lens, or a lens the registry does not know: the view's own identity.
    const plain = resolveObjectIdentity("view");
    expect(plain.color).toBe(OBJECT_KINDS.view!.color);
    expect(resolveObjectIdentity("view", null, "no-such-lens").color).toBe(
      plain.color
    );
    expect(resolveObjectIdentity("view", null, "constructor").icon).toBe(
      plain.icon
    );
  });

  it("only a view swaps by lens, and a profile's own colour still wins", () => {
    expect(resolveObjectIdentity("task", null, "kanban").color).toBe(
      OBJECT_KINDS.task!.color
    );
    expect(
      resolveObjectIdentity(
        "view",
        { uiHints: { color: "var(--synap-identity-9)" } },
        "kanban"
      ).color
    ).toBe("var(--synap-identity-9)");
  });
});
