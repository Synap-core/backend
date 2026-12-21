/**
 * The gallery's proportions (founder, 21 Dec 2026: "the cards are too big in
 * width but not in height"). One bounded-column grid, one tile ratio and ONE
 * card anatomy, shared by every card list. Each case rules out the old shape:
 * a fixed three-column count (380px wide cards at 1440), a fixed 128px tile,
 * and a tileless compact card that only reached its row's height by
 * stretching (a void under "No description.").
 */
import { Box } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CardPreviewView, typeMark } from "./card-preview";
import {
  GALLERY_GRID,
  GALLERY_TILE,
  GalleryCard,
  QuietTile,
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

  it("does not lean on stretching: height comes from the card's own anatomy", () => {
    expect(GALLERY_GRID).not.toContain("items-stretch");
  });
});

describe("the preview tile", () => {
  it("keeps one aspect ratio, never a fixed height, in every state that draws", () => {
    expect(GALLERY_TILE).toBe("aspect-[3/2]");
    const mark = typeMark("view", "kanban", "Kanban");
    for (const state of ["loading", "drawn", "cant-draw"] as const) {
      const html = renderToStaticMarkup(
        <CardPreviewView state={state} mark={mark} drawn={<i />} />
      );
      expect(html, state).toContain(GALLERY_TILE);
      expect(html, state).not.toMatch(/\bh-(32|\[\d+px\])/);
    }
  });

  it("is quiet when there is nothing to draw: the mark, no text, no phrase", () => {
    const html = renderToStaticMarkup(<QuietTile Icon={Box} color="red" />);
    expect(html).toContain('data-gallery-tile="quiet"');
    expect(html).toContain("<svg");
    expect(html.replace(/<[^>]*>/g, "")).toBe("");
  });
});

describe("GalleryCard: one anatomy", () => {
  const draw = (props: {
    preview?: React.ReactNode;
    description?: string;
    title?: string;
  }) =>
    renderToStaticMarkup(
      <GalleryCard
        href="/x"
        Icon={Box}
        title={props.title ?? "A title"}
        preview={props.preview}
        description={props.description}
      />
    );

  it("every card has a tile: a real preview, else the quiet tile", () => {
    const quiet = draw({});
    expect(quiet).toContain('data-gallery-tile="quiet"');
    expect(quiet).toContain(GALLERY_TILE);
    const real = draw({
      preview: (
        <div data-real-preview className={GALLERY_TILE}>
          <i />
        </div>
      ),
    });
    expect(real).toContain("data-real-preview");
    expect(real).not.toContain("data-gallery-tile");
  });

  it("keeps the same slots with or without a description, so heights match by construction", () => {
    for (const html of [
      draw({}),
      draw({ description: "Two lines of words." }),
    ]) {
      expect(html).toContain("data-gallery-description");
      expect(html).toMatch(/data-gallery-description[^>]*class="[^"]*min-h-10/);
      expect(html).toContain(GALLERY_TILE);
    }
    // No min-height stand-in for a missing tile (the old compact card).
    expect(draw({})).not.toContain("min-h-24");
  });

  it("names a long title in full on hover while it truncates", () => {
    const html = draw({ title: "A title that is far too long to fit" });
    expect(html).toContain('title="A title that is far too long to fit"');
    expect(html).toContain("truncate");
  });
});
