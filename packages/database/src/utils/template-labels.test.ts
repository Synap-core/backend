/** The one reader of a template's labels: bounds and precedence. */
import { describe, expect, it } from "vitest";
import {
  LABEL_KEYS_MAX,
  labelLayers,
  labelWords,
  readLabels,
  resolveLabel,
  sameLabels,
} from "./template-labels.js";

const VIEW = "views.Engagements";

describe("readLabels", () => {
  it("keeps labels within the contract's bounds, and nothing else", () => {
    // Mutation: drop the value checks → a blank word or an object on a view
    // key would rename an item to nothing.
    expect(
      readLabels({
        fr: {
          [VIEW]: "  Chantiers ",
          "views.Blank": "   ",
          "views.Object": { one: "Non" },
          "profiles.job": { one: "Chantier", other: "Chantiers", gender: "m" },
          "profiles.bad": { other: "No singular" },
          ["x".repeat(301)]: "too long a key",
        },
        de: "not a map",
      })
    ).toEqual({
      fr: {
        [VIEW]: "Chantiers",
        "profiles.job": { one: "Chantier", other: "Chantiers", gender: "m" },
      },
    });
    const many = Object.fromEntries(
      Array.from({ length: LABEL_KEYS_MAX + 5 }, (_, i) => [`views.V${i}`, "x"])
    );
    expect(Object.keys(readLabels({ fr: many })!.fr!)).toHaveLength(
      LABEL_KEYS_MAX
    );
    expect(readLabels({ fr: {} })).toBeUndefined();
  });
});

describe("resolveLabel: per key, what wins", () => {
  const layers = labelLayers({
    own: {
      slug: "base",
      labels: { fr: { [VIEW]: "Chantiers", home: "Accueil" } },
    },
    packs: [
      {
        slug: "labels-only",
        version: "1",
        installedAt: "",
        labelsOnly: true,
        labels: { fr: { [VIEW]: "Interventions", "profiles.job": "Tâche" } },
      },
      {
        slug: "pack",
        version: "1",
        installedAt: "",
        labels: { fr: { [VIEW]: "Missions" } },
      },
    ],
  });

  it("the most specific layer, then the base", () => {
    // Mutation: read the layers base-first → the base's "Chantiers" wins.
    expect(resolveLabel(layers, "fr", VIEW)).toMatchObject({
      word: "Missions",
      source: "pack",
    });
    expect(resolveLabel(layers, "fr", "home")?.word).toBe("Accueil");
  });

  it("a labels-only layer fills only a key no other layer labels", () => {
    // Mutation: weigh a labels-only layer like any other → in `onlyBase` it is
    // the most specific layer, and "Interventions" beats the base's word.
    expect(resolveLabel(layers, "fr", "profiles.job")?.word).toBe("Tâche");
    const onlyBase = labelLayers({
      own: { slug: "base", labels: { fr: { [VIEW]: "Chantiers" } } },
      packs: [
        {
          slug: "labels-only",
          version: "1",
          installedAt: "",
          labelsOnly: true,
          labels: { fr: { [VIEW]: "Interventions" } },
        },
      ],
    });
    expect(resolveLabel(onlyBase, "fr", VIEW)?.word).toBe("Chantiers");
  });

  it("no label in the language: the template's own word stays", () => {
    expect(resolveLabel(layers, "en", VIEW)).toBeNull();
    // Every word any layer gave counts as a name the template gave.
    expect(labelWords(layers, VIEW).sort()).toEqual([
      "Chantiers",
      "Interventions",
      "Missions",
    ]);
  });

  it("the template being applied stands for what was recorded of it", () => {
    // Mutation: ignore `applying` → an update's new word is never offered.
    const next = labelLayers({
      own: { slug: "base", labels: { fr: { [VIEW]: "Chantiers" } } },
      applying: {
        slug: "base",
        own: true,
        labels: { fr: { [VIEW]: "Chantiers ouverts" } },
      },
    });
    expect(resolveLabel(next, "fr", VIEW)?.word).toBe("Chantiers ouverts");
  });
});

describe("sameLabels", () => {
  it("ignores the order JSONB stores keys in", () => {
    expect(
      sameLabels({ fr: { b: "B", a: "A" } }, { fr: { a: "A", b: "B" } })
    ).toBe(true);
    expect(sameLabels({ fr: { a: "A" } }, { fr: { a: "B" } })).toBe(false);
  });
});
