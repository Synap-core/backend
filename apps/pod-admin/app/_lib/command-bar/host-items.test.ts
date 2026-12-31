/**
 * Pod admin's items for the bar (`host-items.ts`, frame contract 59): the
 * light/dark switch, the person's apps and pins, and what a pick runs.
 */
import { describe, expect, it, vi } from "vitest";
import {
  COMMAND_BAR_HOST_ITEMS_MAX,
  commandBarMessage,
} from "@synap-core/types/cell-bridge";

import {
  desktopSubjectOf,
  hostItems,
  runHostItem,
  type HostItemsWords,
} from "./host-items";

const words: HostItemsWords = {
  theme: { light: "Light", dark: "Dark", system: "Device" },
  themeGroup: "Appearance",
  themeKeywords: ["theme"],
  apps: "Your apps",
  pinned: "Pinned",
  cells: "Cells",
  asDesktop: "Open as a desktop",
};

const app = (n: number) => ({
  key: `app:${n}`,
  kind: "app" as const,
  name: `App ${n}`,
  url: `https://app${n}.example/start`,
});

const doors = () => ({
  setTheme: vi.fn(),
  push: vi.fn(),
  openExternal: vi.fn(),
});

describe("the theme switch", () => {
  it("offers the modes the person is not on, and a pick sets that one", () => {
    const { items, targets } = hostItems({
      theme: "dark",
      pinned: [],
      external: [],
      words,
    });
    expect(items.map((i) => i.id)).toEqual(["theme:light", "theme:system"]);
    const d = doors();
    runHostItem(targets, "theme:light", d);
    expect(d.setTheme).toHaveBeenCalledWith("light");
  });

  it("an id that stands for nothing runs nothing", () => {
    const { targets } = hostItems({
      theme: "dark",
      pinned: [],
      external: [],
      words,
    });
    const d = doors();
    runHostItem(targets, "theme:dark", d);
    runHostItem(targets, "app:unknown", d);
    expect(d.setTheme).not.toHaveBeenCalled();
    expect(d.push).not.toHaveBeenCalled();
    expect(d.openExternal).not.toHaveBeenCalled();
  });
});

describe("cells", () => {
  it("a kept one is found by its name and opens its own page; Synap's own are not rows", () => {
    const { items, targets } = hostItems({
      theme: "system",
      pinned: [],
      external: [],
      cells: [
        { typeKey: "episode-x7k2", name: "Random episode", workspaceId: "s1" },
        { typeKey: "entity-card", name: "Card", workspaceId: null },
      ],
      words,
    });
    const cells = items.filter((i) => i.group === "Cells");
    expect(cells.map((i) => i.label)).toEqual(["Random episode"]);
    const d = doors();
    for (const i of cells) runHostItem(targets, i.id, d);
    expect(d.push.mock.calls).toEqual([["/open/cell/episode-x7k2"]]);
  });

  const labels = (
    cells: { typeKey: string; name: string; workspaceId: string | null }[]
  ) =>
    hostItems({ theme: "system", pinned: [], external: [], cells, words })
      .items.filter((i) => i.group === "Cells")
      .map((i) => i.label);

  it("one made for every space is a row; a package's renderer for every space is not", () => {
    expect(
      labels([
        { typeKey: "generated:episode", name: "Episode", workspaceId: null },
        { typeKey: "episode-x7k2", name: "Other", workspaceId: null },
        {
          typeKey: "cell:synap-renderers:whiteboard",
          name: "Whiteboard",
          workspaceId: null,
        },
        { typeKey: "cell:shop:prices", name: "Prices", workspaceId: "s1" },
      ])
    ).toEqual(["Episode", "Other", "Prices"]);
  });

  it("one key in a space and in every space is one row", () => {
    expect(
      labels([
        { typeKey: "generated:episode", name: "Episode", workspaceId: "s1" },
        { typeKey: "generated:episode", name: "Episode", workspaceId: null },
      ])
    ).toEqual(["Episode"]);
  });
});

describe("the person's apps and pins", () => {
  it("open where they live, listed at rest, pins first", () => {
    const { items, targets } = hostItems({
      theme: "system",
      pinned: [
        { key: "view:v1", kind: "surface", name: "Calendar", viewId: "v1" },
        { key: "doc:d1", kind: "document", name: "Plan", documentId: "d1" },
        // Neither has a page of its own to open here.
        { key: "kind:task", kind: "surface", name: "Tasks", viewId: null },
        { key: "space:s1", kind: "space", name: "CRM" },
      ],
      external: [app(1)],
      words,
    });
    const rest = items.filter((i) => i.atRest);
    expect(rest.map((i) => i.label)).toEqual(["Calendar", "Plan", "App 1"]);
    expect(new Set(rest.map((i) => i.section))).toEqual(new Set(["Your apps"]));
    const d = doors();
    for (const i of rest) runHostItem(targets, i.id, d);
    expect(d.push.mock.calls).toEqual([
      ["/open/view/v1"],
      ["/open/document/d1"],
    ]);
    expect(d.openExternal).toHaveBeenCalledWith("https://app1.example/start");
  });

  it("none: nothing at rest, nothing made up", () => {
    const { items } = hostItems({
      theme: "system",
      pinned: [],
      external: [],
      words,
    });
    expect(items.some((i) => i.atRest)).toBe(false);
  });

  it("at most eight at rest, the contract's most in all, and the show keeps each", () => {
    const { items } = hostItems({
      theme: "system",
      pinned: [],
      external: Array.from({ length: 150 }, (_, n) => app(n)),
      words,
    });
    expect(items.filter((i) => i.atRest)).toHaveLength(8);
    expect(items).toHaveLength(COMMAND_BAR_HOST_ITEMS_MAX);
    const context = { workspaceId: null, projectId: null, anchor: null };
    expect(
      commandBarMessage(true, context, undefined, undefined, undefined, items)
        .items
    ).toEqual(items);
  });
});

describe("open as a desktop", () => {
  const build = (asDesktop: Parameters<typeof hostItems>[0]["asDesktop"]) =>
    hostItems({
      theme: "dark",
      pinned: [],
      external: [],
      asDesktop,
      words,
    });

  it("a session's page and a goal's page have one; no other page does", () => {
    expect(desktopSubjectOf({ kind: "session", id: "s1" })).toEqual({
      kind: "session",
      id: "s1",
    });
    expect(desktopSubjectOf({ kind: "track", id: "g1" })).toEqual({
      kind: "goal",
      id: "g1",
    });
    expect(desktopSubjectOf({ kind: "document", id: "d1" })).toBeNull();
    expect(desktopSubjectOf(null)).toBeNull();
  });

  it("is first and at rest, and a pick opens that subject", () => {
    const { items, targets } = build({ kind: "goal", id: "g1" });
    expect(items[0]).toMatchObject({
      label: "Open as a desktop",
      atRest: true,
    });
    const d = { ...doors(), asDesktop: vi.fn() };
    runHostItem(targets, items[0]!.id, d);
    expect(d.asDesktop).toHaveBeenCalledWith({ kind: "goal", id: "g1" });
  });

  it("is not there without a subject", () => {
    expect(build(null).items.map((i) => i.id)).not.toContain("as-desktop");
  });
});
