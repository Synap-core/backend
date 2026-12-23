/**
 * "How it connects", in the catalog's words (P2 slice 8): every model has an
 * English and a French word, read in the ambient catalog locale.
 */
import { afterEach, describe, expect, it } from "vitest";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { APP_VIAS, viaLabel } from "./app-inventory";
import { fr } from "./copy";

afterEach(() => setAmbientCatalogLocale("en"));

describe("viaLabel", () => {
  it("names each model in English", () => {
    expect(APP_VIAS.map(viaLabel)).toEqual([
      "Key",
      "Sign in with your pod",
      "Claude/MCP",
    ]);
  });

  it("and in French", () => {
    setAmbientCatalogLocale("fr");
    expect(viaLabel("key")).toBe(fr["via.key"]);
    expect(viaLabel("sign-in")).toBe("Connexion avec votre pod");
  });
});
