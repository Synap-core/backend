/**
 * `permissionLabel` in French: every capability intent and activity family
 * has its words (one the French does not name keeps the English sentence,
 * never a humanized slug), a name a person gave applies only to a kind with
 * no vocabulary noun, and a hostile permission never throws.
 */
import { afterEach, describe, expect, it } from "vitest";
import { setAmbientCatalogLocale } from "../i18n/index.js";
import {
  CAPABILITY_INTENTS,
  intentRunLabel,
} from "../capability-intents/index.js";
import { hasIntentLabel } from "../vocabulary/index.js";
import { permissionLabel, permissionLabelNamed } from "./permission-label.js";

afterEach(() => setAmbientCatalogLocale("en"));

describe("capability intents", () => {
  it("every intent reads as French, with no English slug words", () => {
    setAmbientCatalogLocale("fr");
    for (const intent of CAPABILITY_INTENTS) {
      const said = permissionLabel(`capability.${intent}.run`);
      if (!hasIntentLabel(intent)) {
        expect(said, intent).toBe(intentRunLabel(intent as never));
        continue;
      }
      expect(said, intent).not.toMatch(/\bwith your\b/);
      expect(said, intent).not.toContain(intent.replace(/_/g, " "));
      expect(said.length, intent).toBeGreaterThan(8);
    }
    expect(permissionLabel("capability.send_message.run")).toBe(
      "Envoyer un message avec vos outils"
    );
  });

  it("an intent the vocabulary does not name keeps the English sentence", () => {
    setAmbientCatalogLocale("fr");
    expect(permissionLabel("capability.brand_new_thing.run")).toBe(
      "Run your tools to brand new thing"
    );
  });
});

describe("activity families", () => {
  it("name the family in French", () => {
    setAmbientCatalogLocale("fr");
    expect(permissionLabel("event.ci.create")).toBe(
      "Créer des événements d’intégration continue (CI)"
    );
    expect(permissionLabel("event.dev.read")).toBe(
      "Lire les événements de développement"
    );
  });

  it("a family French does not name keeps the English sentence", () => {
    setAmbientCatalogLocale("fr");
    const said = permissionLabel("event.deploy.create");
    expect(said).toMatch(/^Create .*events$/i);
    expect(said).not.toMatch(/Créer|événements/);
  });
});

describe("kind names", () => {
  it("a system kind reads as the vocabulary says it, whatever a name says", () => {
    const names = { person: "Hacked", estimate: "Hacked" };
    expect(permissionLabelNamed("entity.person.read", names)).toBe(
      permissionLabel("entity.person.read")
    );
    setAmbientCatalogLocale("fr");
    expect(permissionLabelNamed("entity.person.read", names)).toBe(
      "Lire les personnes"
    );
    expect(permissionLabelNamed("entity.estimate.read", names)).toBe(
      "Lire les devis"
    );
    expect(permissionLabelNamed("entity.invoice.create", names)).toBe(
      "Créer des factures"
    );
  });

  it("a kind with no noun takes the name a person gave, quoted and cleaned", () => {
    const names = { widget: "Gad\u0007gets\n  rares" };
    expect(permissionLabelNamed("entity.widget.read", names)).toBe(
      "Read “Gad gets rares”"
    );
    setAmbientCatalogLocale("fr");
    expect(permissionLabelNamed("entity.widget.read", names)).toBe(
      "Lire les « Gad gets rares »"
    );
    expect(
      permissionLabelNamed("entity.widget.read", { widget: "x".repeat(200) })
    ).toContain("x".repeat(60) + " »");
  });

  it("a hostile permission or name table never throws", () => {
    for (const locale of ["en", "fr"] as const) {
      setAmbientCatalogLocale(locale);
      expect(() => permissionLabel("entity.constructor.read")).not.toThrow();
      expect(() =>
        permissionLabelNamed("entity.constructor.read", {})
      ).not.toThrow();
      expect(() => permissionLabel("entity.person.constructor")).not.toThrow();
      expect(() =>
        permissionLabelNamed("entity.__proto__.read", { a: "b" })
      ).not.toThrow();
    }
  });
});
