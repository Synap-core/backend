/** A record gone quiet, in words: English and French, from the vocabulary door. */
import { describe, expect, it } from "vitest";
import { resolveQuietSignalWords } from "./index.js";

describe("resolveQuietSignalWords", () => {
  const p = { name: "Acme", days: 31, date: "Nov 29", never: false };

  it("says how long, and since which exchange", () => {
    expect(resolveQuietSignalWords(p, { locale: "en" })).toEqual({
      headline: "No contact recorded with Acme for 31 days",
      detail:
        "The last meeting, conversation or message on record is from Nov 29. Get in touch, or move it on.",
    });
    expect(
      resolveQuietSignalWords({ ...p, days: 1 }, { locale: "en" }).headline
    ).toBe("No contact recorded with Acme for 1 day");
  });

  it("claims no last exchange when there never was one", () => {
    const { detail } = resolveQuietSignalWords(
      { ...p, never: true },
      { locale: "en" }
    );
    expect(detail).toContain("counting from Nov 29");
    expect(detail).not.toContain("The last");
  });

  it("speaks French", () => {
    expect(resolveQuietSignalWords(p, { locale: "fr" }).headline).toBe(
      "Aucun échange enregistré avec Acme depuis 31 jours"
    );
  });
});
