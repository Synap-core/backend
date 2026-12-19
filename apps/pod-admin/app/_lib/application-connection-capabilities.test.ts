/**
 * An app connection's capabilities, in words (P2 slice 8): catalog words in
 * en and fr, and a scope with no word is humanized, never shown raw (the old
 * fallback printed "Additional: auth:exchange-user"-style scopes).
 */
import { afterEach, describe, expect, it } from "vitest";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { applicationConnectionCapabilities } from "./application-connection-capabilities";
import { en, fr } from "./copy";

afterEach(() => setAmbientCatalogLocale("en"));

describe("applicationConnectionCapabilities", () => {
  it("says the known ones in the catalog's words", () => {
    expect(
      applicationConnectionCapabilities([
        "auth:exchange-user",
        "identity:link-user",
      ])
    ).toBe(`${en["appCap.exchangeUser"]} · ${en["appCap.linkUser"]}`);
  });

  it("never shows an unknown scope raw", () => {
    const words = applicationConnectionCapabilities(["files:read-all"]);
    expect(words).not.toContain("files:read-all");
    // No scope separator survives (the catalog's own "Also:" is copy).
    expect(words).not.toMatch(/\w:\w/);
    expect(words).toBe("Also: Files read all");
  });

  it("nothing more than signing in, said", () => {
    expect(applicationConnectionCapabilities([])).toBe(en["appCap.none"]);
  });

  it("speaks French", () => {
    setAmbientCatalogLocale("fr");
    expect(applicationConnectionCapabilities(["auth:exchange-user"])).toBe(
      fr["appCap.exchangeUser"]
    );
    expect(applicationConnectionCapabilities([])).toBe(fr["appCap.none"]);
  });
});
