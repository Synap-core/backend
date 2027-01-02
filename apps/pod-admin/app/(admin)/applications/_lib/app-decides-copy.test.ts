import { afterEach, describe, expect, it } from "vitest";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { applicationsT, en, fr } from "./copy";

afterEach(() => setAmbientCatalogLocale("en"));

const keys = Object.keys(en).filter((k) => k.startsWith("decides."));

describe("the app setting's words", () => {
  it("every English word has a French twin and the same placeholders", () => {
    const slots = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    for (const k of keys) {
      const f = (fr as Record<string, string>)[k];
      expect(f, k).toBeTruthy();
      expect(slots(f!), k).toEqual(slots((en as Record<string, string>)[k]!));
    }
  });

  it("says the approved French", () => {
    setAmbientCatalogLocale("fr");
    const t = applicationsT();
    expect(t("decides.title")).toBe("Ce qui se valide dans l’appli");
    expect(
      (["none", "daily"] as const).map((l) => t(`decides.level.${l}`))
    ).toEqual(["Rien", "Le quotidien"]);
    expect(t("decides.rest")).toBe("Le reste s’ouvre dans le pod.");
    expect(t("decides.all")).toBe("Tout s’ouvre dans le pod.");
    expect(t("decides.pod")).toBe("Envois, suppressions, accès");
    expect(t("decides.pod.hint")).toBe("Et outils, connexions, clés");
    expect(t("decides.pod.always")).toBe("Toujours dans le pod");
  });
});
