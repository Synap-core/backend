/**
 * The gallery's proportions (founder, 21 Dec 2026: "the cards are too big in
 * width but not in height"). One bounded-column grid and one tile ratio,
 * shared by every card list; each case rules out the old shape: a fixed
 * three-column count (380px wide cards at 1440) and a fixed 128px tile.
 */
import { Box } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CardPreviewView, typeMark } from "./card-preview";
import { GALLERY_GRID, GALLERY_TILE, GalleryCard } from "./gallery-card";

describe("GALLERY_GRID", () => {
  it("is a bounded auto-fill grid, never a fixed column count", () => {
    expect(GALLERY_GRID).toContain(
      "grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))]"
    );
    // No `grid-cols-<n>` and no breakpoint ladder to three columns.
    expect(GALLERY_GRID).not.toMatch(/grid-cols-\d/);
    expect(GALLERY_GRID).not.toMatch(/\b(sm|md|lg|xl):grid-cols/);
    // The cards of a row share one height.
    expect(GALLERY_GRID).toContain("items-stretch");
  });
});

describe("the preview tile", () => {
  it("keeps one aspect ratio, never a fixed height, in every state that draws", () => {
    expect(GALLERY_TILE).toBe("aspect-[3/2]");
    const mark = typeMark("view", "kanban", "Kanban");
    for (const state of ["loading", "drawn"] as const) {
      const html = renderToStaticMarkup(
        <CardPreviewView state={state} mark={mark} drawn={<i />} />
      );
      expect(html, state).toContain(GALLERY_TILE);
      expect(html, state).not.toMatch(/\bh-(32|\[\d+px\])/);
    }
  });
});

describe("GalleryCard", () => {
  const draw = (preview?: React.ReactNode, title = "A very long title") =>
    renderToStaticMarkup(
      <GalleryCard href="/x" Icon={Box} title={title} preview={preview} />
    );

  it("fills its grid row and keeps a minimum height when it has no preview", () => {
    const html = draw();
    expect(html).toMatch(/class="[^"]*\bh-full\b/);
    expect(html).toMatch(/class="[^"]*\bmin-h-24\b/);
  });

  it("names a long title in full on hover while it truncates", () => {
    const html = draw(undefined, "A title that is far too long to fit");
    expect(html).toContain('title="A title that is far too long to fit"');
    expect(html).toContain("truncate");
  });
});
