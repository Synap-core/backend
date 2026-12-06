/**
 * The current section's tree in the Display sidebar: each item a door to
 * itself in the console, keeping the section's filters, the open one marked;
 * capped, then "Show all N" to the gallery; a failed read said with Try
 * again, never an empty tree.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(h.search),
}));
// TreeList reads no pod data: the section hooks are the tree's own.
vi.mock("../kind-looks/use-kind-looks", () => ({ useKindLooks: vi.fn() }));
vi.mock("../../blocks/cells/_lib/use-cells", () => ({ useCells: vi.fn() }));
vi.mock("../../pages/_lib/use-pages", () => ({ usePages: vi.fn() }));
vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));

import { en } from "../copy";
import { consoleItemHref } from "../display-tabs";
import { TREE_CAP, TreeList, uniqueByKey, type TreeItem } from "./section-tree";

const items = (n: number): TreeItem[] =>
  Array.from({ length: n }, (_, i) => ({ key: `k${i}`, name: `Item ${i}` }));

function tree(props: Partial<Parameters<typeof TreeList>[0]> = {}) {
  return renderToStaticMarkup(
    <TreeList
      section="cells"
      loading={false}
      failed={false}
      retry={() => {}}
      total={props.items?.length ?? 3}
      items={items(3)}
      {...props}
    />
  );
}

beforeEach(() => {
  h.search = "";
});

describe("the section tree", () => {
  it("lists each item as a door to it in the console, the open one marked", () => {
    h.search = "open=k1&origin=custom";
    const out = tree();
    const doors = out.match(/<a [^>]*href="[^"]+"/g) ?? [];
    expect(doors).toHaveLength(3);
    expect(out).toContain(
      `href="${consoleItemHref("cells", "k0", { origin: "custom" }).replace(/&/g, "&amp;")}"`
    );
    const current = out.match(/<a [^>]*aria-current="page"[^>]*>/g) ?? [];
    expect(current).toHaveLength(1);
    expect(current[0]).toContain("open=k1");
  });

  it("is capped, then Show all N opens the gallery with its filters", () => {
    h.search = "origin=custom";
    const n = TREE_CAP + 5;
    const out = tree({ items: items(n), total: n });
    expect(out.match(/>Item \d+</g)).toHaveLength(TREE_CAP);
    const all = en["nav.showAll"].replace("{n}", String(n));
    expect(out).toContain(all);
    expect(out).toContain(
      `href="${consoleItemHref("cells", null, { origin: "custom" })}"`
    );
  });

  it("says a failed read, with Try again, never an empty tree", () => {
    const out = tree({ failed: true, items: [] });
    expect(out).toContain(en["nav.listFailed"]);
    expect(out).toContain(en["console.tryAgain"]);
  });

  it("draws nothing for an empty list (the gallery says why)", () => {
    expect(tree({ items: [], total: 0 })).toBe("");
  });
});

describe("one tree item per key", () => {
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
