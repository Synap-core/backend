/** The rule, on invented names and spaces of very different sizes. */
import { describe, expect, it } from "vitest";
import { placeNamesNear, spaceDoubledBy } from "./place-double.js";

const SIZES: Record<string, number> = {
  "Voile & océan": 24,
  "Poterie & couleur": 50,
  Registre: 120,
  Chantier: 3000,
  Escales: 90,
  Cordages: 70,
  Cartes: 150,
  Fanfare: 30,
};
const spaces = Object.keys(SIZES).map((name) => ({ id: name, name }));
const twin = (
  name: string,
  usedSpaceIds: string[],
  records: Record<string, number> = {}
) =>
  spaceDoubledBy({
    name,
    usedSpaceIds,
    recordsBySpace: new Map(Object.entries(records)),
    spaces,
    sizeOf: (id) => SIZES[id]!,
  })?.name ?? null;

describe("spaceDoubledBy", () => {
  it("a shared main word, in that space only", () => {
    expect(twin("Plongée & océan", ["Voile & océan"])).toBe("Voile & océan");
    expect(twin("Océan", ["Voile & océan"])).toBe("Voile & océan");
  });

  it("the same name, whatever it uses: accents, order and case aside", () => {
    expect(twin("ocean, VOILE", ["Registre", "Chantier"])).toBe(
      "Voile & océan"
    );
  });

  it("half of the space's records or more, whatever the name", () => {
    const held = { "Voile & océan": 24 };
    expect(twin("Nager loin", ["Voile & océan"], held)).toBe("Voile & océan");
    expect(twin("Nager loin", [], held)).toBe("Voile & océan");
    expect(twin("Nager loin", ["Voile & océan"], { "Voile & océan": 10 })).toBe(
      null
    );
  });

  it.each([
    ["Four / poterie", ["Poterie & couleur", "Registre"]],
    ["Phare — plan & ouverture 2031", ["Cartes", "Cordages", "Chantier"]],
    ["Marées du mois", ["Chantier"]],
    ["Boussole", ["Chantier"]],
    ["Cordages app", ["Cordages"]],
    ["Prochaines escales app", ["Escales"]],
    ["Chant un", ["Fanfare"]],
  ])("%s: said nothing", (name, used) => {
    expect(twin(name, used)).toBeNull();
  });

  it("records in a second space make it a project across spaces", () => {
    expect(
      twin("Plongée & océan", ["Voile & océan"], {
        "Voile & océan": 6,
        Registre: 4,
      })
    ).toBeNull();
    // One stray record is no second space.
    expect(
      twin("Plongée & océan", ["Voile & océan"], {
        "Voile & océan": 9,
        Registre: 1,
      })
    ).toBe("Voile & océan");
  });
});

it("two empty names are not near", () => {
  expect(placeNamesNear("&", "/")).toBe(false);
});
