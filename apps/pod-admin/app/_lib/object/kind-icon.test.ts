/**
 * Every kind the registry names draws its own icon, not the fallback cube.
 * The set is derived from `OBJECT_KINDS`, never listed here: a kind the
 * registry gains with an icon this bundle lacks fails by name.
 */
import { describe, expect, it } from "vitest";
import { Box } from "lucide-react";
import {
  FALLBACK_ICON,
  OBJECT_KINDS,
  VIEW_LENS_COLORS,
  VIEW_LENS_ICONS,
} from "@synap-core/types/vocabulary";
import { kindIcon, objectMark } from "./kind-icon";

describe("kindIcon", () => {
  it("draws the registry's icon for every kind", () => {
    const cubes = Object.entries(OBJECT_KINDS)
      .filter(([, def]) => def.icon !== FALLBACK_ICON)
      .filter(([kind]) => kindIcon(kind) === Box)
      .map(([kind, def]) => `${kind} (${def.icon})`);
    expect(cubes).toEqual([]);
  });

  it("draws every view lens with its own icon and colour, from the one door", () => {
    // Derived from `VIEW_LENS_ICONS`: a lens the registry gains with an icon
    // this bundle lacks fails by name.
    const lenses = Object.keys(VIEW_LENS_ICONS);
    expect(lenses.length).toBeGreaterThan(10);
    const cubes = lenses
      .filter((lens) => objectMark("view", { subtype: lens }).Icon === Box)
      .map((lens) => `${lens} (${VIEW_LENS_ICONS[lens]})`);
    expect(cubes).toEqual([]);
    for (const lens of lenses) {
      expect(objectMark("view", { subtype: lens }).color, lens).toBe(
        VIEW_LENS_COLORS[lens]
      );
    }
    // A kanban and a calendar read apart by icon AND colour.
    const kanban = objectMark("view", { subtype: "kanban" });
    const calendar = objectMark("view", { subtype: "calendar" });
    expect(kanban.Icon).not.toBe(calendar.Icon);
    expect(kanban.color).not.toBe(calendar.color);
  });

  it("a cell and a page wear their kind's registry mark", () => {
    expect(objectMark("cell").color).toBe(OBJECT_KINDS.cell!.color);
    expect(objectMark("cell").Icon).toBe(kindIcon("cell"));
    expect(objectMark("document").color).toBe(OBJECT_KINDS.document!.color);
  });

  it("an unknown kind draws the fallback", () => {
    expect(kindIcon("no-such-kind")).toBe(Box);
  });
});
