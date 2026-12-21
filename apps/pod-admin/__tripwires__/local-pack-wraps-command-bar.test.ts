/**
 * A local pack draws ⌘K too (`defaults["command-bar"]`, rule renderer-work):
 * the command bar resolves its cell through `useObjectRenderer`, which reads
 * the local pack from `LocalPackProvider`'s context. `CommandBarProvider`
 * draws the bar BESIDE its children, so the bar sees the pack only when
 * `LocalPackProvider` encloses `CommandBarProvider` itself. With the pack
 * inside the bar's provider (until 21 Dec 2026), a founder previewing a
 * command-bar change on Display › Renderers › Local pack saw the pod's
 * installed bar and no change at all.
 *
 * What it does not see: a provider ADDED later that also draws a frame beside
 * its children; only the two that do today (the command bar and the
 * Marketplace modal) are checked, by name.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  join(__dirname, "..", "app", "providers.tsx"),
  "utf8"
);

/** The offsets of an element's one opening and one closing tag in the tree. */
function span(name: string): { open: number; close: number } {
  const opens = [...source.matchAll(new RegExp(`<${name}[\\s>]`, "g"))];
  const closes = [...source.matchAll(new RegExp(`</${name}>`, "g"))];
  // Non-vacuity: the tree mounts each provider exactly once.
  expect(opens, `<${name}> opened once`).toHaveLength(1);
  expect(closes, `</${name}> closed once`).toHaveLength(1);
  return { open: opens[0].index ?? -1, close: closes[0].index ?? -1 };
}

describe("the local pack wraps what draws frames beside the page", () => {
  const pack = span("LocalPackProvider");

  for (const drawer of ["CommandBarProvider", "MarketplaceModalProvider"]) {
    it(`LocalPackProvider encloses ${drawer}`, () => {
      const inner = span(drawer);
      expect(pack.open).toBeLessThan(inner.open);
      expect(inner.close).toBeLessThan(pack.close);
    });
  }
});
