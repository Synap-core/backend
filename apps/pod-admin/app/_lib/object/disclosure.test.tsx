/**
 * Finding 47ff4216: the "Advanced" disclosure's chevron pointed LEFT while
 * the section was collapsed (HeroUI's own icon). Pinned on the real panel:
 * the left-pointing path is gone, a right-pointing chevron turns down open.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AdvancedPanel } from "./advanced-panel";
import { catalogProblems } from "@synap-core/types/i18n";
import { en, fr } from "./details-copy";
import { DISCLOSURE_INDICATOR_PROPS } from "./disclosure";

const locale = vi.hoisted(() => ({ value: "en" as "en" | "fr" }));
vi.mock("../../../lib/i18n/locale-provider", async () => {
  const { createT } = await import("@synap-core/types/i18n");
  return {
    useT: (catalogs: Parameters<typeof createT>[1]) =>
      createT(locale.value, catalogs),
  };
});

/** HeroUI's `ChevronIcon` path: a chevron pointing left. */
const LEFT_CHEVRON = "M15.5 19l-7-7 7-7";

describe("an object page's Advanced disclosure", () => {
  it("never draws HeroUI's left-pointing chevron", () => {
    const html = renderToStaticMarkup(
      <AdvancedPanel ids={[{ label: "Tool id", value: "x" }]} />
    );
    expect(html).toContain("Details");
    expect(html).not.toContain("Advanced");
    expect(html).not.toContain(LEFT_CHEVRON);
    expect(html).toContain("lucide-chevron-right");
    // The slot's own "-rotate-90 when open" is replaced, not left to fight.
    const slot = html.match(/<span[^>]*data-slot="indicator"[^>]*>/)?.[0];
    expect(slot, "the indicator slot is drawn").toBeTruthy();
    expect(slot).toContain("data-[open=true]:rotate-90");
    expect(slot).not.toContain("-rotate-90");
  });

  it("turns down when open, never up", () => {
    const cls = DISCLOSURE_INDICATOR_PROPS.classNames.indicator;
    expect(cls).toContain("data-[open=true]:rotate-90");
    expect(cls).not.toContain("-rotate-90");
  });
});

describe("the disclosure's words", () => {
  afterEach(() => {
    locale.value = "en";
  });

  it("is one word in both languages: Details, Détails", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
    locale.value = "fr";
    const html = renderToStaticMarkup(
      <AdvancedPanel ids={[{ label: "Tool id", value: "x" }]} />
    );
    expect(html).toContain("Détails");
    expect(html).not.toContain("Advanced");
  });
});
