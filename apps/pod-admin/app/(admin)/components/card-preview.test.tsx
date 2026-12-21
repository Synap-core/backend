/**
 * Each thumbnail state renders; "can't draw" draws no tile (the card's own
 * header carries the type's glyph, tone and word).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CardPreview,
  CardPreviewView,
  TypeGlyph,
  typeMark,
} from "./card-preview";

const mark = typeMark("view", "kanban", "Kanban");

describe("CardPreviewView", () => {
  it("loading: a skeleton, no words", () => {
    const html = renderToStaticMarkup(
      <CardPreviewView state="loading" mark={mark} />
    );
    expect(html).toContain('data-card-preview="loading"');
    expect(html).toContain("shimmer-pulse");
    expect(html).not.toContain("No preview");
  });
  it("drawn: the source's picture", () => {
    const html = renderToStaticMarkup(
      <CardPreviewView
        state="drawn"
        mark={mark}
        drawn={<img alt="" src="/t.png" />}
      />
    );
    expect(html).toContain('data-card-preview="drawn"');
    expect(html).toContain("/t.png");
    expect(html).not.toContain("No preview");
  });
  it("can't draw: the quiet tile, the mark and no text", () => {
    const html = renderToStaticMarkup(
      <CardPreviewView state="cant-draw" mark={mark} />
    );
    expect(html).toContain('data-gallery-tile="quiet"');
    expect(html).toContain("aspect-[3/2]");
    expect(html.replace(/<[^>]*>/g, "")).toBe("");
  });
});

describe("CardPreview", () => {
  it("a card whose read gives no preview source draws the quiet tile, not a preview", () => {
    const html = renderToStaticMarkup(<CardPreview mark={mark} />);
    expect(html).toContain('data-gallery-tile="quiet"');
    expect(html).not.toContain("data-card-preview");
    // Non-vacuity: a pending source draws the skeleton tile instead.
    const pending = renderToStaticMarkup(
      <CardPreview mark={mark} source="pending" />
    );
    expect(pending).toContain("data-card-preview");
    expect(pending).not.toContain("data-gallery-tile");
  });
  it("a pending source shows the skeleton first", () => {
    const html = renderToStaticMarkup(
      <CardPreview mark={mark} source="pending" />
    );
    expect(html).toContain('data-card-preview="loading"');
  });
  it("a ready source draws its picture", () => {
    const html = renderToStaticMarkup(
      <CardPreview mark={mark} source="ready" drawn={<i>picture</i>} />
    );
    expect(html).toContain("picture");
  });
});

describe("typeMark and TypeGlyph", () => {
  it("a page wears success with its own word", () => {
    const page = typeMark("document", "html", "HTML artifact");
    expect(page.word).toBe("HTML artifact");
    expect(page.color).toBe("var(--synap-tone-success-fill)");
    const html = renderToStaticMarkup(
      <TypeGlyph Icon={page.Icon} color={page.color} />
    );
    expect(html).toContain("--synap-tone-success-fill");
  });
});
