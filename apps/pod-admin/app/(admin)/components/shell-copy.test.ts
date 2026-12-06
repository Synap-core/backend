import { describe, expect, it } from "vitest";
import { catalogProblems, createT } from "@synap-core/types/i18n";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { NAV_GROUPS, NAV_SECTIONS, navItem } from "../../../lib/console-nav";
import { en, fr } from "./copy";
import { en as displayEn, fr as displayFr } from "../display/_lib/copy";
import { en as hubEn, fr as hubFr } from "./section-hub-copy";

describe("the shell's catalogs", () => {
  it("translates every English key, with the same arguments", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
    expect(catalogProblems({ en: hubEn, fr: hubFr })).toEqual([]);
  });

  it("names each group and section in English exactly as the nav table does", () => {
    // One English word per place: the table is what the palette, Home and
    // the redirects read, the catalog what the nav draws.
    const groups = NAV_GROUPS.filter((g) => g.label !== null);
    expect(groups.length).toBeGreaterThan(3);
    for (const g of groups) {
      expect(en[`nav.group.${g.id}` as keyof typeof en], g.id).toBe(g.label);
    }
    expect(NAV_SECTIONS.length).toBeGreaterThan(10);
    for (const s of NAV_SECTIONS) {
      expect(en[`nav.section.${s.id}` as keyof typeof en], s.id).toBe(s.label);
    }
  });

  it("names every listed page: its kind's plural, else its catalog word equal to the table's", () => {
    const pages = NAV_SECTIONS.flatMap((s) => s.pages).map(navItem);
    expect(pages.length).toBeGreaterThan(15);
    for (const item of pages) {
      const english = item.kind
        ? resolveObjectNounPlural(item.kind, "en")
        : en[`nav.page.${item.id}` as keyof typeof en];
      expect(english, item.id).toBe(item.label);
    }
  });

  it("says Display's parts in Display's own words, in both languages", () => {
    const parts = [
      ["displayViews", "tab.views"],
      ["displayPages", "tab.pages"],
      ["displayLooks", "tab.looks"],
      ["displayBlocks", "tab.blocks"],
    ] as const;
    for (const [id, tab] of parts) {
      expect(en[`nav.page.${id}`], id).toBe(displayEn[tab]);
      expect(fr[`nav.page.${id}`], id).toBe(displayFr[tab]);
    }
  });

  it("says the client's words in French (audit 110dd4ab G1)", () => {
    const t = createT("fr", { en, fr });
    expect(
      ["nav.section.home", "nav.section.review", "nav.page.members"].map((k) =>
        t(k as keyof typeof en)
      )
    ).toEqual(["Accueil", "Demandes", "Équipe"]);
  });

  it("gives every section with a page of its own its line, and each of its pages one", () => {
    const hubs = NAV_SECTIONS.filter((s) => !s.landing);
    expect(hubs.map((s) => s.id)).toEqual([
      "data",
      "engine",
      "people",
      "governance",
      "pod",
    ]);
    for (const s of hubs) {
      expect(hubEn[`about.${s.id}` as keyof typeof hubEn], s.id).toBeTruthy();
      for (const id of s.pages) {
        expect(hubEn[`page.${id}` as keyof typeof hubEn], id).toBeTruthy();
      }
    }
  });
});
