import { describe, expect, it } from "vitest";
import { createT, type Catalog } from "@synap-core/types/i18n";
import { consoleLocaleOf, speaksReaderLocale } from "./locale";

describe("consoleLocaleOf", () => {
  it("speaks the person's language from users.me", () => {
    expect(consoleLocaleOf({ locale: "fr" })).toBe("fr");
    expect(consoleLocaleOf({ locale: "en" })).toBe("en");
    expect(consoleLocaleOf({ locale: "fr-CA" })).toBe("fr");
  });

  it("speaks English while users.me loads, after it failed, or for a language Synap does not ship", () => {
    expect(consoleLocaleOf(undefined)).toBe("en");
    expect(consoleLocaleOf(null)).toBe("en");
    expect(consoleLocaleOf({ locale: null })).toBe("en");
    expect(consoleLocaleOf({ locale: "de" })).toBe("en");
  });
});

describe("a stranger's language (the invite page)", () => {
  it("speaks the reader's browser language when no saved language exists", () => {
    expect(consoleLocaleOf(undefined, "fr")).toBe("fr");
    expect(consoleLocaleOf(null, "fr")).toBe("fr");
    expect(consoleLocaleOf({ locale: null }, "fr")).toBe("fr");
  });

  it("a saved language always wins over the browser's", () => {
    expect(consoleLocaleOf({ locale: "en" }, "fr")).toBe("en");
  });

  it("only the invite is a stranger's page", () => {
    expect(speaksReaderLocale("/invite/abc123")).toBe(true);
    expect(speaksReaderLocale("/invite/abc123/")).toBe(true);
    expect(speaksReaderLocale("/invite")).toBe(false);
    expect(speaksReaderLocale("/invite/a/b")).toBe(false);
    expect(speaksReaderLocale("/settings")).toBe(false);
    expect(speaksReaderLocale(null)).toBe(false);
  });
});

describe("useT's translator (createT over a page's copy.ts)", () => {
  const en = {
    greeting: "Hello {name}",
    count: "{n, plural, one {# request} other {# requests}}",
    broken: "Broken",
  } as const;
  const fr: Catalog<typeof en> = {
    greeting: "Bonjour {name}",
    count: "{n, plural, one {# demande} other {# demandes}}",
    // A malformed message reads English.
    broken: "{n, plural, one {",
  };

  it("reads French with French plural rules", () => {
    const t = createT("fr", { en, fr });
    expect(t("greeting", { name: "Léa" })).toBe("Bonjour Léa");
    // French treats 0 as singular.
    expect(t("count", { n: 0 })).toBe("0 demande");
  });

  it("falls back to English for a malformed French message, never a raw key", () => {
    const t = createT("fr", { en, fr });
    expect(t("broken")).toBe("Broken");
  });

  it("reads English for the source locale", () => {
    const t = createT("en", { en, fr });
    expect(t("count", { n: 2 })).toBe("2 requests");
  });
});
