/**
 * An item page's sibling menu (the menu on its section's crumb): each item a
 * door to its own page, keeping the section's filters, the open one marked;
 * capped, then "Show all N" to the gallery; a failed read (or custom cells
 * that failed while the built-ins listed) said with Try again, never an
 * empty menu.
 */
import { describe, expect, it, vi } from "vitest";

// The menu's entries read no pod data: the section hooks are the menu's own.
vi.mock("../kind-looks/use-kind-looks", () => ({ useKindLooks: vi.fn() }));
vi.mock("../../blocks/cells/_lib/use-cells", () => ({ useCells: vi.fn() }));
vi.mock("../../pages/_lib/use-pages", () => ({ usePages: vi.fn() }));
vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));

import { consoleItemHref } from "../display-tabs";
import {
  TREE_CAP,
  siblingEntries,
  uniqueByKey,
  type SectionItemsRead,
  type TreeItem,
} from "./section-tree";

const items = (n: number): TreeItem[] =>
  Array.from({ length: n }, (_, i) => ({ key: `k${i}`, name: `Item ${i}` }));

const WORDS = {
  loading: "Reading",
  failed: "Couldn't read",
  partial: "Partial",
  showAll: (n: number) => `Show all ${n}`,
};

function read(over: Partial<SectionItemsRead> = {}): SectionItemsRead {
  const list = over.items ?? items(3);
  return {
    loading: false,
    failed: false,
    partial: false,
    retry: () => {},
    total: list.length,
    items: list,
    ...over,
  };
}

describe("the sibling menu", () => {
  it("lists each item as a door to its page, with the filters, the open one marked", () => {
    const out = siblingEntries(
      read(),
      "cells",
      { origin: "custom" },
      "k1",
      WORDS
    );
    const doors = out.filter((e) => e.kind === "item");
    expect(doors).toHaveLength(3);
    expect(doors[0]).toMatchObject({
      label: "Item 0",
      href: consoleItemHref("cells", "k0", { origin: "custom" }),
      current: false,
    });
    expect(doors.filter((e) => e.kind === "item" && e.current)).toEqual([
      expect.objectContaining({ label: "Item 1" }),
    ]);
  });

  it("is capped, then Show all N opens the gallery with its filters", () => {
    const n = TREE_CAP + 5;
    const out = siblingEntries(
      read({ items: items(n), total: n }),
      "cells",
      { origin: "custom" },
      null,
      WORDS
    );
    expect(out.filter((e) => e.kind === "item")).toHaveLength(TREE_CAP);
    expect(out.at(-1)).toEqual({
      kind: "all",
      key: "all",
      label: `Show all ${n}`,
      href: consoleItemHref("cells", null, { origin: "custom" }),
    });
  });

  it("says a failed read, with Try again, never an empty menu", () => {
    const out = siblingEntries(
      read({ failed: true, items: [] }),
      "pages",
      {},
      null,
      WORDS
    );
    expect(out).toEqual([
      { kind: "retry", key: "retry", label: "Couldn't read" },
    ]);
  });

  it("says custom cells that failed while the built-ins listed", () => {
    const out = siblingEntries(
      read({ partial: true }),
      "cells",
      {},
      null,
      WORDS
    );
    expect(out.filter((e) => e.kind === "item")).toHaveLength(3);
    expect(out).toContainEqual({
      kind: "retry",
      key: "retry",
      label: "Partial",
    });
  });

  it("says it is reading while the list loads", () => {
    expect(
      siblingEntries(read({ loading: true }), "kinds", {}, null, WORDS)
    ).toEqual([{ kind: "loading", key: "loading", label: "Reading" }]);
  });
});

describe("one item per key", () => {
  it("keeps the first row of a key (a custom cell shadowing a built-in)", () => {
    expect(
      uniqueByKey([
        { key: "greeting", name: "My greeting" },
        { key: "kpi", name: "KPI" },
        { key: "greeting", name: "Greeting" },
      ])
    ).toEqual([
      { key: "greeting", name: "My greeting" },
      { key: "kpi", name: "KPI" },
    ]);
  });
});
