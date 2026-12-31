/**
 * Every kind the registry names draws its own icon, not the fallback cube.
 * The set is derived from `OBJECT_KINDS`, never listed here: a kind the
 * registry gains with an icon this bundle lacks fails by name.
 */
import { describe, expect, it } from "vitest";
import { Box, ListMusic } from "lucide-react";
import {
  FALLBACK_ICON,
  OBJECT_KINDS,
  VIEW_LENS_COLORS,
  VIEW_LENS_ICONS,
} from "@synap-core/types/vocabulary";
import { glyphIcon, kindIcon, objectMark } from "./kind-icon";

/** Every icon name the official templates store, copied from their `icon:`. */
const TEMPLATE_ICONS =
  `activity alert-triangle app-window arrow-left-right audio-lines audio-waveform award badge-check badge-dollar-sign ban banknote book-lock book-marked book-open book-open-check Bookmark bookmark BookOpen bot boxes Brain brain briefcase bug building-2 Building2 calculator Calendar calendar calendar-clock calendar-days candlestick-chart check-circle check-square CheckCircle CheckSquare Circle clapperboard clipboard-check cloud code code-2 columns Compass compass component cpu credit-card crosshair database Eye file-edit file-signature file-text FileText fingerprint flag flame folder-tree footprints gauge gavel git-branch git-pull-request GraduationCap hand-coins handshake headphones heart-handshake help-circle HelpCircle Highlighter Home image Inbox inbox kanban-square landmark layers layout-dashboard layout-grid layout-kanban layout-template Leaf library Lightbulb lightbulb link List list list-music Loader Mail mail MapPin megaphone message-circle messages-square Mic Mic2 microscope music music-2 Newspaper newspaper package package-check palette pen-tool pie-chart Play play play-circle plug Quote radar radio receipt refresh-cw repeat rocket route scale scroll-text server settings-2 share-2 shield-check shopping-bag sliders-horizontal Sparkles sparkles Sprout Star star swatch-book target telescope timer trending-up TrendingUp truck type upload-cloud usb User user user-check user-plus user-round Users users users-round Video video waveform waypoints workflow wrench Zap zap`.split(
    /\s+/
  );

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

describe("an icon a template stores", () => {
  it("draws itself on a kind, on its mark and as a glyph, never the cube", () => {
    expect(TEMPLATE_ICONS.length).toBeGreaterThan(100);
    const cubes = TEMPLATE_ICONS.filter((icon) => {
      const profile = { slug: "made-up", uiHints: { icon } };
      return (
        objectMark("made-up", { profile }).Icon === Box ||
        kindIcon("made-up", profile) === Box ||
        glyphIcon(icon) === null
      );
    });
    expect(cubes).toEqual([]);
  });

  it("reads one name in either spelling, and none it does not carry", () => {
    expect(glyphIcon("list-music")).toBe(ListMusic);
    expect(glyphIcon("ListMusic")).toBe(ListMusic);
    expect(glyphIcon("no-such-icon")).toBeNull();
  });
});
