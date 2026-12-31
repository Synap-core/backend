/**
 * The gallery's proportions (founder, 21 Dec 2026: "the cards are too big in
 * width but not in height"). One bounded-column grid and ONE card anatomy:
 * the type's mark in the header, a 3:2 tile ONLY for a real preview, a
 * description only when there is one, a foot. Each case rules out an old
 * shape: a fixed three-column count (380px wide cards at 1440), a fixed
 * 128px tile, and a big empty placeholder tile on a card with nothing to draw.
 */
import { Box } from "lucide-react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CardPreviewView, typeMark } from "./card-preview";
import {
  GALLERY_GRID,
  GALLERY_MASONRY,
  GALLERY_TILE,
  GalleryCard,
} from "./gallery-card";

describe("GALLERY_GRID", () => {
  it("is a bounded auto-fill grid of at least 16rem, never a fixed column count", () => {
    expect(GALLERY_GRID).toContain(
      "grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))]"
    );
    // No `grid-cols-<n>` and no breakpoint ladder to three columns.
    expect(GALLERY_GRID).not.toMatch(/grid-cols-\d/);
    expect(GALLERY_GRID).not.toMatch(/\b(sm|md|lg|xl):grid-cols/);
  });

  it("a card keeps its OWN height: no stretch to a taller neighbour in the row", () => {
    // A real 3:2 preview in one card must not turn its no-preview neighbours
    // into tall boxes with an empty void (Building blocks, founder 23 Dec 2026).
    expect(GALLERY_GRID).toMatch(/\bitems-start\b/);
    const html = renderToStaticMarkup(
      <GalleryCard Icon={Box} title="x" foot={<i />} />
    );
    expect(html).not.toMatch(/class="[^"]*\bh-full\b/);
    expect(html).not.toMatch(/min-h-(24|40)/);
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

  it("draws NO tile when there is nothing to draw (never a big placeholder)", () => {
    const mark = typeMark("view", "kanban", "Kanban");
    expect(
      renderToStaticMarkup(<CardPreviewView state="cant-draw" mark={mark} />)
    ).toBe("");
  });
});

describe("GalleryCard: one anatomy", () => {
  const draw = (props: {
    preview?: React.ReactNode;
    description?: string;
    title?: string;
    color?: string;
  }) =>
    renderToStaticMarkup(
      <GalleryCard
        href="/x"
        Icon={Box}
        color={props.color}
        title={props.title ?? "A title"}
        preview={props.preview}
        description={props.description}
      />
    );

  it("the type's mark is drawn in the header of EVERY card: no preview, an empty preview, a real one", () => {
    const mark = typeMark("document", "markdown", "Markdown");
    const cases = {
      none: draw({}),
      emptyView: draw({
        preview: <CardPreviewView state="cant-draw" mark={mark} />,
      }),
      real: draw({
        preview: (
          <div data-real-preview className={GALLERY_TILE}>
            <i />
          </div>
        ),
      }),
    };
    for (const [name, html] of Object.entries(cases)) {
      expect(html, name).toMatch(/data-gallery-mark[^>]*>\s*<svg/);
    }
    expect(cases.none).not.toContain(GALLERY_TILE);
    expect(cases.emptyView).not.toContain(GALLERY_TILE);
    expect(cases.real).toContain("data-real-preview");
  });

  it("omits the description slot when there is none (no filler)", () => {
    expect(draw({})).not.toContain("data-gallery-description");
    const html = draw({ description: "Two lines of words." });
    expect(html).toContain("data-gallery-description");
    expect(html).not.toContain("min-h-10");
  });

  it("names a long title in full on hover while it truncates", () => {
    const html = draw({ title: "A title that is far too long to fit" });
    expect(html).toContain('title="A title that is far too long to fit"');
    expect(html).toContain("truncate");
  });
});

describe("GALLERY_MASONRY", () => {
  it("is CSS multi-column of at least 16rem, each card unbroken, never a grid", () => {
    expect(GALLERY_MASONRY).toContain("columns-[16rem]");
    expect(GALLERY_MASONRY).toContain("break-inside-avoid");
    expect(GALLERY_MASONRY).not.toMatch(/\bgrid\b/);
  });

  it("the Building blocks cells wall uses it (reachability), the all-compact galleries keep the grid", () => {
    const cells = readFileSync(
      new URL("../display/blocks/cells/cells-page.tsx", import.meta.url),
      "utf8"
    );
    expect(cells).toContain("className={GALLERY_MASONRY}");
    expect(cells).not.toContain("className={GALLERY_GRID}");
    for (const rel of [
      "../documents/_lib/documents-page.tsx",
      "../display/views/_lib/views-tab.tsx",
      "../tools/_lib/tools-list.tsx",
    ]) {
      const src = readFileSync(new URL(rel, import.meta.url), "utf8");
      expect(src, rel).toContain("GALLERY_GRID");
      expect(src, rel).not.toContain("GALLERY_MASONRY");
    }
  });
});
