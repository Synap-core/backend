/**
 * Synap's renderers have ONE door, Building blocks › Renderers (plan ed393d79 W2:
 * no surface draws a second copy). Fails when Pod updates draws the card
 * again instead of linking here, when any other page imports the card, or
 * when the card's doors back to Pod updates stop naming its cards.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ADMIN = fileURLToPath(new URL("../../../", import.meta.url));
const read = (rel: string) => readFileSync(join(ADMIN, rel), "utf8");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name))
    .filter((e) => !/\.test\.tsx?$/.test(e.name))
    .map((e) => join(e.parentPath, e.name));
}

describe("the Renderers card has one door", () => {
  it("is drawn only by Building blocks › Renderers", () => {
    const importers = sources(ADMIN)
      .filter((f) => /renderers-card["']/.test(readFileSync(f, "utf8")))
      .map((f) => relative(ADMIN, f));
    expect(importers).toEqual(["display/blocks/renderers/renderers-page.tsx"]);
  });

  it("is linked from Pod updates, which no longer draws it", () => {
    const page = read("updates/page.tsx");
    expect(page).not.toMatch(/RenderersCard/);
    expect(page).toMatch(/displayTabHref\("renderers"\)/);
  });

  it("leads back to Pod updates' own cards, by the anchors that page sets", () => {
    const page = read("updates/page.tsx");
    expect(page).toMatch(/id=\{AUTO_UPDATE_ANCHOR\}/);
    expect(page).toMatch(/id=\{UPDATE_NOW_ANCHOR\}/);
    const card = read("display/renderers/_lib/renderers-card.tsx");
    expect(card).toMatch(/navHref\("updates"\)\}#\$\{AUTO_UPDATE_ANCHOR\}/);
    expect(card).toMatch(/navHref\("updates"\)\}#\$\{UPDATE_NOW_ANCHOR\}/);
  });
});
