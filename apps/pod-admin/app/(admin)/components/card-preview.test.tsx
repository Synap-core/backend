/**
 * Each thumbnail state renders, and "can't draw" says the type word and
 * "No preview" (colour is never the only cue).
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
      <CardPreviewView state="loading" mark={mark} noPreview="No preview" />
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
        noPreview="No preview"
      />
    );
    expect(html).toContain('data-card-preview="drawn"');
    expect(html).toContain("/t.png");
    expect(html).not.toContain("No preview");
  });
  it("can't draw: the mark on its tint, the type word and No preview", () => {
    const html = renderToStaticMarkup(
      <CardPreviewView state="cant-draw" mark={mark} noPreview="No preview" />
    );
    expect(html).toContain('data-card-preview="cant-draw"');
    expect(html).toContain("No preview");
    expect(html).toContain("Kanban");
    expect(html).toContain("--synap-tone-info-fill");
    expect(html).not.toContain("shimmer-pulse");
  });
});

describe("CardPreview", () => {
  it("a card whose read gives no preview source says No preview", () => {
    const html = renderToStaticMarkup(<CardPreview mark={mark} />);
    expect(html).toContain('data-card-preview="cant-draw"');
    expect(html).toContain("No preview");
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
