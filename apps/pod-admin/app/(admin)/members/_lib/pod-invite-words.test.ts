import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { afterEach, describe, expect, it } from "vitest";
import { podInviteSentence } from "./pod-invite-words";

afterEach(() => setAmbientCatalogLocale("en"));

describe("what a pod invite gives, before it is sent", () => {
  it("names the open spaces and says closed ones stay closed", () => {
    expect(podInviteSentence(["Studio", "Library"])).toBe(
      "They get into the spaces open to the pod: Studio, Library. Closed spaces stay closed; invite them there one by one."
    );
  });

  it("says it in French in a French console", () => {
    setAmbientCatalogLocale("fr");
    expect(podInviteSentence(["Studio"])).toMatch(
      /^Cette personne entre dans les espaces ouverts/
    );
    expect(podInviteSentence([])).toMatch(/aucun n’est ouvert à tout le pod/);
  });

  it("says so when no space is open", () => {
    expect(podInviteSentence([])).toBe(
      "They join the pod, but get into no space yet: none is open to the pod. Invite them to each space one by one."
    );
  });
});
