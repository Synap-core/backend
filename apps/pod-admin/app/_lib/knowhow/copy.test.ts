import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import {
  en as rulesEn,
  fr as rulesFr,
} from "../../(admin)/knowhow/rules/_lib/copy";

describe("Know-how's catalogs", () => {
  it("translate every English key, with the same arguments", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
    expect(catalogProblems({ en: rulesEn, fr: rulesFr })).toEqual([]);
  });

  it("say each idea in one word (founder, 10 Dec 2026)", () => {
    // The glossary's words: "Everywhere", never "Whole pod".
    expect(en["where.everywhere"]).toBe("Everywhere");
    expect(Object.values(en).join("\n")).not.toMatch(/Whole pod/);
    expect(Object.values(rulesEn).join("\n")).not.toMatch(/Whole pod/);
  });
});
