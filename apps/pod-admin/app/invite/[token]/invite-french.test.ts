/**
 * The invite page speaks the client's language: a French client invited by an
 * English-writing admin reads French from the title to the expiry line, not
 * only on the Done screen. Each row rules out one way it fell back to English:
 * a hard-coded sentence in `invite-outcome.ts` / `AcceptForm.tsx`, a catalog
 * key with no French, a French noun with the wrong article, an expiry line
 * built from English words around a French date.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  catalogProblems,
  setAmbientCatalogLocale,
} from "@synap-core/types/i18n";
import { resolveSignInWayLabel } from "@synap-core/types/vocabulary";
import { en, fr } from "./copy";
import {
  acceptInviteRefusal,
  acceptLabel,
  createAccountRefusal,
  inviteExpiryParts,
  inviteLine,
  inviteSpacesLine,
  inviteTitle,
  joinedHeadline,
} from "./invite-outcome";

afterEach(() => setAmbientCatalogLocale("en"));

const SPACE = {
  type: "workspace" as const,
  inviterName: "Alice",
  role: "editor",
  workspaceName: "Studio",
};
const POD = { type: "pod" as const, inviterName: "Alice", role: "viewer" };
const DAY = 24 * 3600 * 1000;

describe("the invite's catalogs", () => {
  it("translate every English key, with the same arguments", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});

describe("the invite page in French", () => {
  it("title, line, spaces and button are French, with the right article", () => {
    setAmbientCatalogLocale("fr");
    expect(inviteTitle(SPACE)).toBe("Rejoindre Studio");
    expect(inviteTitle(POD)).toBe("Rejoindre ce pod");
    expect(inviteLine(SPACE)).toBe(
      "Alice vous invite dans l’espace Studio avec le rôle éditeur."
    );
    expect(inviteLine(POD)).toBe(
      "Alice vous invite sur ce pod avec le rôle lecteur."
    );
    expect(inviteSpacesLine({ ...POD, spaceNames: ["Studio"] })).toBe(
      "Vous aurez accès à : Studio."
    );
    const mixed = {
      ...POD,
      spaces: [
        { name: "Studio", role: "editor" },
        { name: "Argent", role: "viewer" },
      ],
    };
    expect(inviteLine(mixed)).toBe("Alice vous invite sur ce pod.");
    expect(inviteSpacesLine(mixed)).toBe(
      "Vous aurez accès à : Studio, Argent (lecture seule)."
    );
    expect(joinedHeadline(SPACE, undefined)).toBe(
      "Vous avez rejoint Studio sur ce pod"
    );
    expect(acceptLabel(SPACE)).toBe("Accepter et rejoindre");
    expect(resolveSignInWayLabel("password", "action")).toBe(
      "Créer un mot de passe"
    );
  });

  it("what failed is said in French too, and English stays English", () => {
    setAmbientCatalogLocale("fr");
    expect(acceptInviteRefusal({})).toEqual({
      kind: "retry",
      message:
        "Nous n’avons pas pu joindre ce pod. Vérifiez votre connexion et réessayez.",
    });
    expect(createAccountRefusal(500, null)).toMatchObject({
      message: expect.stringMatching(/^Nous n’avons pas pu créer/),
    });
    setAmbientCatalogLocale("en");
    expect(acceptInviteRefusal({})).toMatchObject({
      message:
        "We could not reach this pod. Check your connection and try again.",
    });
  });

  it("the expiry line is French around a French relative time and date", () => {
    setAmbientCatalogLocale("fr");
    // 5 days: Intl reads 1 and 2 days as words ("demain", "après-demain").
    const parts = inviteExpiryParts(new Date(Date.now() + 5 * DAY + 3600_000));
    expect(parts).not.toBeNull();
    expect(parts!.expired).toBe(false);
    expect(parts!.before).toBe("Expire ");
    expect(parts!.when).toMatch(/^dans 5\s?j/);
    expect(parts!.after).toMatch(/^ · \S/);
    expect(`${parts!.before}${parts!.when}${parts!.after}`).not.toMatch(
      /Expires|\bin 5d\b/
    );
  });

  it("a deadline just crossed reads in the past tense, and under a minute is said in words", () => {
    setAmbientCatalogLocale("fr");
    const past = inviteExpiryParts(new Date(Date.now() - 3 * DAY));
    expect(past!.expired).toBe(true);
    expect(past!.before).toBe("Expirée ");
    const soon = inviteExpiryParts(new Date(Date.now() + 30_000));
    expect(soon!.when).toBe("dans moins d’une minute");
  });

  it("English keeps its line, and a date that does not parse says nothing", () => {
    const parts = inviteExpiryParts(new Date(Date.now() + 2 * DAY + 3600_000));
    expect(parts!.before).toBe("Expires ");
    expect(parts!.when).toBe("in 2d");
    expect(inviteExpiryParts("not a date")).toBeNull();
  });
});
