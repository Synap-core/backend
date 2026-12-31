/**
 * The contract a record drawn out of an imported note meets
 * (`extracted-records.ts`). Cases are the founder's vault, as the S3 audit
 * read it (document 9b1fb0bb, 15 Dec 2026).
 */
import { describe, it, expect } from "vitest";
import {
  copiedShare,
  copiesSource,
  drawnBeforeMatch,
  isOrganisationName,
  isPersonalName,
  reviewExtractedRecord,
  sourceText,
  urlRecordKey,
} from "../extracted-records.js";
import { variantTitleKey as titleKey } from "../import-deep.js";

const SLUGS = new Set([
  "note",
  "person",
  "company",
  "bookmark",
  "website",
  "task",
  "thought",
]);

describe("kind: a person is named like a person", () => {
  it.each([
    "Paul Ricœur",
    "Montesquieu",
    "Primavera De Filippi",
    "Boaventura de Sousa Santos",
    "Claude Lévi-Strauss",
    "Étienne Balibar",
    "Yan Moulier-Boutang",
  ])("%s is a personal name", (name) => {
    expect(isPersonalName(name)).toBe(true);
    // The same name in NFD (a macOS file name) too.
    expect(isPersonalName(name.normalize("NFD"))).toBe(true);
  });

  it.each([
    "Responsible of the baking properties of flours",
    "capitalisme",
    "Web 3.0",
  ])("%s is not", (name) => {
    expect(isPersonalName(name)).toBe(false);
  });
});

describe("kind: a company is named like an organisation", () => {
  it.each(["TrailMate", "Bright Loop", "Lantern", "New Tandem", "eBay", "3M"])(
    "%s is an organisation name",
    (name) => expect(isOrganisationName(name)).toBe(true)
  );
  it.each([
    "The new CLUB",
    "Troc humain",
    "Incubateur de quartier",
    "Fond d'entraide Communal",
    "Pôle sport et culture",
  ])("%s is not", (name) => expect(isOrganisationName(name)).toBe(false));
});

describe("one key per link", () => {
  it("YouTube's long and short forms, a timestamp, are one video", () => {
    expect(urlRecordKey("https://www.youtube.com/watch?v=n9Ej5E47TNI")).toBe(
      "youtube:n9Ej5E47TNI"
    );
    expect(urlRecordKey("https://youtu.be/n9Ej5E47TNI?t=130")).toBe(
      "youtube:n9Ej5E47TNI"
    );
  });
  it("host case, www, a trailing slash and a fragment do not make another link", () => {
    expect(urlRecordKey("https://WWW.Lexica.art/#top")).toBe(
      urlRecordKey("https://lexica.art")
    );
  });
  it("not a link → no key", () => {
    expect(urlRecordKey("lexica")).toBeUndefined();
    expect(urlRecordKey(undefined)).toBeUndefined();
  });
});

describe("own content: a copy of the source note is not the record's", () => {
  const source = sourceText(
    [
      "# Cuisine",
      "## The stiff dough",
      "- Holds the dough ball together, stronger than fermentation.",
      "- Carried by bigas between grains.",
      "## Notes",
      "Something else entirely.",
    ].join("\n")
  );

  it("a section copied word for word (markers and spacing aside) is a copy", () => {
    expect(
      copiesSource(
        "Holds the dough ball together, stronger than fermentation.\nCarried by bigas between grains.",
        source
      )
    ).toBe(true);
  });
  it("its own words are not", () => {
    expect(
      copiesSource(
        "Bigas bind grains; the residual dough binds loaves.",
        source
      )
    ).toBe(false);
  });

  it("an extracted note copying a section is not made (its links go to the source)", () => {
    const v = reviewExtractedRecord(
      {
        slug: "note",
        title: "The stiff dough",
        content:
          "- Holds the dough ball together, stronger than fermentation.\n- Carried by bigas between grains.",
      },
      source,
      SLUGS
    );
    expect(v.keep).toBe(false);
    expect(v.dropReason).toBe("section-copy");
  });

  it("a note with nothing but a title is not made", () => {
    const v = reviewExtractedRecord(
      { slug: "note", title: "Notes" },
      source,
      SLUGS
    );
    expect(v.keep).toBe(false);
    expect(v.dropReason).toBe("no-own-content");
  });

  it("a status field alone is bookkeeping, not content", () => {
    const v = reviewExtractedRecord(
      {
        slug: "note",
        title: "Idea",
        properties: { "thought-status": "brute" },
      },
      source,
      SLUGS
    );
    expect(v.keep).toBe(false);
  });

  it("a typed record keeps its own fields, without the copied body", () => {
    const v = reviewExtractedRecord(
      {
        slug: "thought",
        title: "Bigas hold the dough ball",
        content: "Holds the dough ball together, stronger than fermentation.",
        properties: { "thought-format": "Texte" },
      },
      source,
      SLUGS
    );
    expect(v.keep).toBe(true);
    expect(v.content).toBeUndefined();
    expect(v.copiedSection).toBe(true);
  });

  it("a person is a record by name alone (a node other notes link to)", () => {
    const v = reviewExtractedRecord(
      { slug: "person", title: "Karl Marx" },
      source,
      SLUGS
    );
    expect(v).toMatchObject({ keep: true, slug: "person" });
  });
});

describe("own content: a passage re-pasted with small changes is still a copy (finding 122ebfc3)", () => {
  // The shape S3 measured: 66% of the drawn-out bodies were 80%+ their
  // note's text in order, yet passed the word-for-word check above.
  const note = [
    "# La Ville Marchable",
    "## Le signal",
    "Le cycliste **signale** directement chaque obstacle depuis son téléphone, avec une position vérifiée par le club.",
    "Les [[capitaines]] deviennent des rapporteurs qui rédigent les parcours et les expliquent.",
    "## Les limites",
    "La fracture numérique exclut encore une partie des cyclistes âgés.",
  ].join("\n");
  const source = sourceText(note);
  // Emphasis and wikilink brackets dropped, the two lines joined, one word
  // changed ("chaque" → "toute"): no line and no whole text is found as is.
  const rePasted =
    "Le cycliste signale directement tout obstacle depuis son téléphone, avec une position vérifiée par le club. Les capitaines deviennent des rapporteurs qui rédigent les parcours et les expliquent.";
  const ownWords =
    "Un essai qui imagine un club piloté par téléphone, où les capitaines ne font plus que préparer et expliquer les sorties.";

  it("most of its four-word runs are the note's: it is a copy", () => {
    expect(copiedShare(rePasted, source)).toBeGreaterThanOrEqual(0.5);
    expect(copiesSource(rePasted, source)).toBe(true);
  });

  it("a description in its own words shares few runs: it is not", () => {
    expect(copiedShare(ownWords, source)).toBeLessThan(0.5);
    expect(copiesSource(ownWords, source)).toBe(false);
  });

  it("a text too short to judge is left alone", () => {
    expect(copiedShare("Vote direct par téléphone", source)).toBeUndefined();
  });

  it("a drawn-out note whose body is the re-pasted passage is not made", () => {
    const v = reviewExtractedRecord(
      { slug: "note", title: "Le vote direct", content: rePasted },
      source,
      SLUGS
    );
    expect(v.keep).toBe(false);
    expect(v.dropReason).toBe("section-copy");
  });

  it("a record keeps its own description and loses the re-pasted body", () => {
    const v = reviewExtractedRecord(
      {
        slug: "note",
        title: "Le vote direct",
        content: rePasted,
        description: ownWords,
      },
      source,
      SLUGS
    );
    expect(v).toMatchObject({
      keep: true,
      description: ownWords,
      copiedSection: true,
    });
    expect(v.content).toBeUndefined();
  });
});

describe("kind correction", () => {
  const source = sourceText("A note about chemistry.");

  it("a concept typed person becomes a note (and, with nothing of its own, is not made)", () => {
    const v = reviewExtractedRecord(
      {
        slug: "person",
        title: "Responsible of the baking properties of flours",
      },
      source,
      SLUGS
    );
    expect(v.retypedFrom).toBe("person");
    expect(v.slug).toBe("note");
    expect(v.keep).toBe(false);
  });

  it("a project idea typed company becomes a note that keeps its description", () => {
    const v = reviewExtractedRecord(
      {
        slug: "company",
        title: "Troc humain",
        description: "Une bourse où l'on investit dans des personnes.",
      },
      source,
      SLUGS
    );
    expect(v).toMatchObject({
      keep: true,
      slug: "note",
      retypedFrom: "company",
    });
  });

  it("a link-only record is a bookmark, whatever the model called it", () => {
    for (const slug of ["website", "item", "bookmark"]) {
      const v = reviewExtractedRecord(
        {
          slug,
          title: "Europe's climate in 2050",
          properties: { url: "https://youtu.be/n9Ej5E47TNI?t=130" },
        },
        source,
        SLUGS
      );
      expect(v).toMatchObject({
        keep: true,
        slug: "bookmark",
        urlKey: "youtube:n9Ej5E47TNI",
      });
    }
  });

  it("a record with a body of its own is not reduced to a bookmark", () => {
    const v = reviewExtractedRecord(
      {
        slug: "website",
        title: "Lexica",
        content:
          "A search engine for generated images, with prompts and seeds.",
        properties: { url: "https://lexica.art" },
      },
      source,
      SLUGS
    );
    expect(v.slug).toBe("website");
  });
});

describe("provenance", () => {
  it("the model's `manual` is never kept: an imported record says `import`", () => {
    const v = reviewExtractedRecord(
      {
        slug: "thought",
        title: "Tandem club with a common pot for hall fees",
        properties: { provenance: "manual", "thought-format": "Texte" },
      },
      sourceText("Body."),
      SLUGS
    );
    expect(v.properties.provenance).toBe("import");
  });
});

describe("drawn before: a note read again does not give its record twice", () => {
  const note = [
    "## [[The country loaf]]",
    "It is the loaf that can make everyone happy, every tasting conclued. But not for a long week, no ?",
    "There is pattern on bread that just wait to be descovered",
    "The method of one big dough that tied all the doughs. It helped find a link to rye dough and wheat dough, now [[Fermentation]]",
    "Yes, it is the only dough that as no similar formula working in the cold room.",
    "So the country loaf is really missing 95% of the bakery's orders.",
  ].join("\n");
  const question = {
    title: "Can the country loaf explain hydration and dark bread?",
    properties: {
      content:
        "Hydration has no cold formula like the other doughs, and the country loaf misses about 95% of the bakery's orders.",
    },
  };
  // Its body is the whole note: it says everything, so it tells no record apart.
  const wholeNote = {
    title: "The country loaf and the limits of physics",
    properties: {},
    body: { content: note.replace("===", "") },
  };
  const match = (title: string, excerpt: string) =>
    drawnBeforeMatch({ title, excerpt }, [wholeNote, question], {
      titleKey,
      noteText: note,
    });

  it.each([
    [
      "Hydration has no cold formula like the other doughs",
      "Yes, it is the only dough that as no similar formula working in the cold room.",
    ],
    [
      "The country loaf misses most of the bakery's orders",
      "So the country loaf is really missing 95% of the bakery's orders.",
    ],
  ])("%s is the older record, whatever its kind", (title, excerpt) => {
    expect(match(title, excerpt)).toBe(question);
  });

  it.each([
    [
      "The grand unified method links rye and wheat doughs",
      "The method of one big dough that tied all the doughs. It helped find a link to rye dough and wheat dough",
    ],
    [
      "Bread has undiscovered patterns beyond the country loaf",
      "There is pattern on bread that just wait to be descovered",
    ],
    [
      "The country loaf explains most studies but not for long",
      "It is the loaf that can make everyone happy, every tasting conclued. But not for a long week, no ?",
    ],
  ])("%s is a record of its own", (title, excerpt) => {
    expect(match(title, excerpt)).toBeUndefined();
  });

  it("the same passage of the note is the same record", () => {
    const passage =
      "The method of one big dough that tied all the doughs. It helped find a link";
    const older = { title: "Unification", properties: { content: passage } };
    expect(
      drawnBeforeMatch(
        { title: "One dough for everything", excerpt: passage },
        [older],
        { titleKey, noteText: note }
      )
    ).toBe(older);
  });

  describe("a passage an older body already holds in other words", () => {
    const overview = {
      title: "Country Loaf ingredients: flours and starters overview",
      properties: {},
      body: {
        content: [
          "Other flours: two other batches act like the first four: Rye < Spelt < Emmer. The 2nd and 3rd batches are unstable and rapidly transform to the first batch. Why the 2nd and 3rd batches exist is unknown.",
          "",
          "The Calvel equation describes them: (f + w + s) / f = 1.72",
          "",
          "Starters: levain => 4. Each dough has its own starter: Poolish (fermentation); Biga (stiff dough); old and new starters (slack dough).",
        ].join("\n"),
      },
    };
    const older = (title: string, excerpt: string) =>
      drawnBeforeMatch({ title, excerpt }, [overview], { titleKey });

    it.each([
      [
        "Heavier batches of ingredients decay into the first batch",
        "But the other 2 batches of ingredients are unstable, and rapidly transform to the first batch. And we don't know why 2nd and 3rd batch exists.",
      ],
      [
        "Each regular dough is raised by its own starter",
        ">Each dough as is own starter",
      ],
    ])("%s is that record", (title, excerpt) => {
      expect(older(title, excerpt)).toBe(overview);
    });

    it.each([
      [
        "Flours come in three families of four",
        "The mill makes 2 other set of Flours, acting like the other 4:",
      ],
      [
        "A baker's percentage formula covers the bread ingredients",
        "But there is the Calvel equation to describe it:",
      ],
    ])("%s is a record of its own", (title, excerpt) => {
      expect(older(title, excerpt)).toBeUndefined();
    });
  });

  it("a title of three words is never matched by its words", () => {
    const older = {
      title: "Baking",
      properties: { content: "Hydration cold formula, and more." },
    };
    expect(
      drawnBeforeMatch({ title: "Hydration cold formula" }, [older], {
        titleKey,
      })
    ).toBeUndefined();
  });
});
