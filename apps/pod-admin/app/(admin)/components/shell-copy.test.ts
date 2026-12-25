import { afterEach, describe, expect, it } from "vitest";
import {
  catalogProblems,
  createT,
  setAmbientCatalogLocale,
} from "@synap-core/types/i18n";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import {
  NAV_GROUPS,
  NAV_ITEMS,
  NAV_SECTIONS,
  navItem,
  type NavId,
} from "../../../lib/console-nav";
import { en, fr, navWord } from "./copy";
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
      const english = s.kind
        ? resolveObjectNounPlural(s.kind, "en")
        : en[`nav.section.${s.id}` as keyof typeof en];
      expect(english, s.id).toBe(s.label);
      // A kind-backed section has no catalog word to fork from the registry.
      if (s.kind) {
        expect(`nav.section.${s.id}` in en, s.id).toBe(false);
      }
    }
  });

  it("names a section after the kind of the page it lands on, unless it says why not", () => {
    // Derived: every section landing on a kind-backed page. A new one joins
    // the check by existing; only Apps is wider than its kind (it holds the
    // apps made on your pod too, decision 8ec6b558).
    const WIDER_THAN_ITS_KIND = ["apps"];
    const kindBacked = NAV_SECTIONS.filter(
      (s) => s.landing && navItem(s.landing).kind
    );
    expect(kindBacked.length).toBeGreaterThan(2);
    for (const s of kindBacked) {
      if (WIDER_THAN_ITS_KIND.includes(s.id) || !s.landing) continue;
      expect(s.kind, s.id).toBe(navItem(s.landing).kind);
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

  it("says Views and Building blocks as the Views and Building blocks pages do, in both languages", () => {
    // The Display section's pages and the pages' own titles are one word.
    expect(en["nav.page.views"]).toBe(displayEn["tab.views"]);
    expect(fr["nav.page.views"]).toBe(displayFr["tab.views"]);
    expect(en["nav.page.buildingBlocks"]).toBe(displayEn["tab.blocks"]);
    expect(fr["nav.page.buildingBlocks"]).toBe(displayFr["tab.blocks"]);
  });

  it("has the word 'Display' (or its French) only as the Display section's own name", () => {
    // The founder named the section on 21 Dec 2026; the registry noun for a
    // renderer is also "Display", so nowhere else in the shell says it.
    for (const [key, text] of Object.entries({ ...en })) {
      if (key === "nav.section.display") continue;
      expect(`${key} ${text}`, key).not.toMatch(/display/i);
    }
    for (const [key, text] of Object.entries({ ...fr })) {
      if (key === "nav.section.display") continue;
      expect(`${key} ${text}`, key).not.toMatch(/apparence|affichage/i);
    }
  });

  it("says the client's words in French (audit 110dd4ab G1)", () => {
    const t = createT("fr", { en, fr });
    expect(
      ["nav.section.home", "nav.group.team"].map((k) => t(k as keyof typeof en))
    ).toEqual(["Accueil", "Équipe"]);
    // Requests is a kind's plural: the vocabulary says it in French.
    expect(resolveObjectNounPlural("proposal", "fr")).toBe("Demandes");
  });

  it("gives every section with a page of its own its line, and each of its pages one", () => {
    // Display has no page of its own: its row opens Views (a member's, Pages).
    const hubs = NAV_SECTIONS.filter((s) => !s.landing && s.id !== "display");
    expect(hubs.map((s) => s.id)).toEqual([
      "data",
      "engine",
      "knowhow",
      "status",
      "safety",
    ]);
    for (const s of hubs) {
      expect(hubEn[`about.${s.id}` as keyof typeof hubEn], s.id).toBeTruthy();
      for (const id of s.pages) {
        expect(hubEn[`page.${id}` as keyof typeof hubEn], id).toBeTruthy();
      }
    }
  });
});

describe("a page's name outside the side nav", () => {
  afterEach(() => setAmbientCatalogLocale("en"));

  it("is the nav table's word in English and has a French word for every page", () => {
    for (const item of NAV_ITEMS) {
      const id = item.id as NavId;
      expect(navWord(id), id).toBe(item.label);
      if (!item.kind) {
        expect(en[`nav.page.${id}` as keyof typeof en], id).toBe(item.label);
      }
    }
    setAmbientCatalogLocale("fr");
    expect(navWord("intelligence")).toBe("Fournisseurs d’IA");
    for (const item of NAV_ITEMS) {
      expect(navWord(item.id as NavId), item.id).not.toMatch(/^nav\.|^$/);
    }
    expect(navWord("home")).toBe("Accueil");
    expect(navWord("computers")).toBe("Appareils");
  });
});
