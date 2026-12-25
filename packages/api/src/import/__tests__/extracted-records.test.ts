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
    "Responsible of the chemical properties of elements",
    "capitalisme",
    "Web 3.0",
  ])("%s is not", (name) => {
    expect(isPersonalName(name)).toBe(false);
  });
});

describe("kind: a company is named like an organisation", () => {
  it.each(["WineSafe", "Smart Chain", "Hashguard", "New Mixnet", "eBay", "3M"])(
    "%s is an organisation name",
    (name) => expect(isOrganisationName(name)).toBe(true)
  );
  it.each([
    "The new DAO",
    "Bourse humaine",
    "Incubateur de startup",
    "Fond d'investissement Etatique",
    "Pôle science et recherche",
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
      "# Physique",
      "## The strong force",
      "- Holds the nucleus together, stronger than electromagnetism.",
      "- Carried by gluons between quarks.",
      "## Notes",
      "Something else entirely.",
    ].join("\n")
  );

  it("a section copied word for word (markers and spacing aside) is a copy", () => {
    expect(
      copiesSource(
        "Holds the nucleus together, stronger than electromagnetism.\nCarried by gluons between quarks.",
        source
      )
    ).toBe(true);
  });
  it("its own words are not", () => {
    expect(
      copiesSource(
        "Gluons bind quarks; the residual force binds nucleons.",
        source
      )
    ).toBe(false);
  });

  it("an extracted note copying a section is not made (its links go to the source)", () => {
    const v = reviewExtractedRecord(
      {
        slug: "note",
        title: "The strong force",
        content:
          "- Holds the nucleus together, stronger than electromagnetism.\n- Carried by gluons between quarks.",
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
        title: "Gluons hold the nucleus",
        content: "Holds the nucleus together, stronger than electromagnetism.",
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
    "# La République Numérique",
    "## Le vote",
    "Le citoyen **vote** directement chaque loi depuis son téléphone, avec une identité vérifiée par l'État.",
    "Les [[députés]] deviennent des rapporteurs qui rédigent les textes et les expliquent.",
    "## Les limites",
    "La fracture numérique exclut encore une partie des électeurs âgés.",
  ].join("\n");
  const source = sourceText(note);
  // Emphasis and wikilink brackets dropped, the two lines joined, one word
  // changed ("chaque" → "toute"): no line and no whole text is found as is.
  const rePasted =
    "Le citoyen vote directement toute loi depuis son téléphone, avec une identité vérifiée par l'État. Les députés deviennent des rapporteurs qui rédigent les textes et les expliquent.";
  const ownWords =
    "Un essai qui imagine une démocratie directe par téléphone, où les élus ne font plus que préparer et expliquer les lois.";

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
        title: "Responsible of the chemical properties of elements",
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
        title: "Bourse humaine",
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
        title: "Mixnet with a common pot for gas fees",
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
    "## [[The standard model]]",
    "It is the model that can make everything works, every studies conclued. But not for a long time, no ?",
    "There is pattern on matter that just wait to be descovered",
    "The theory of one big force that tied all the forces. It helped find a link to eletric force and magnetism force, now [[Electromagnetism]]",
    "Yes, it is the only force that as no similar equation working on the quantum world.",
    "So the standard model is really missing 95% of the universe's energy.",
  ].join("\n");
  const question = {
    title: "Can the standard model explain gravity and dark matter?",
    properties: {
      content:
        "Gravity has no quantum equation like the other forces, and the standard model misses about 95% of the universe's energy.",
    },
  };
  // Its body is the whole note: it says everything, so it tells no record apart.
  const wholeNote = {
    title: "The standard model and the limits of physics",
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
      "Gravity has no quantum equation like the other forces",
      "Yes, it is the only force that as no similar equation working on the quantum world.",
    ],
    [
      "The standard model misses most of the universe's energy",
      "So the standard model is really missing 95% of the universe's energy.",
    ],
  ])("%s is the older record, whatever its kind", (title, excerpt) => {
    expect(match(title, excerpt)).toBe(question);
  });

  it.each([
    [
      "The grand unified theory links electric and magnetic forces",
      "The theory of one big force that tied all the forces. It helped find a link to eletric force and magnetism force",
    ],
    [
      "Matter has undiscovered patterns beyond the standard model",
      "There is pattern on matter that just wait to be descovered",
    ],
    [
      "The standard model explains most studies but not for long",
      "It is the model that can make everything works, every studies conclued. But not for a long time, no ?",
    ],
  ])("%s is a record of its own", (title, excerpt) => {
    expect(match(title, excerpt)).toBeUndefined();
  });

  it("the same passage of the note is the same record", () => {
    const passage =
      "The theory of one big force that tied all the forces. It helped find a link";
    const older = { title: "Unification", properties: { content: passage } };
    expect(
      drawnBeforeMatch(
        { title: "One force for everything", excerpt: passage },
        [older],
        { titleKey, noteText: note }
      )
    ).toBe(older);
  });

  describe("a passage an older body already holds in other words", () => {
    const overview = {
      title: "Standard Model particles: fermions and bosons overview",
      properties: {},
      body: {
        content: [
          "Other fermions: two other generations act like the first four: Electron < Muon < Tau. The 2nd and 3rd generations are unstable and rapidly transform to the first generation. Why the 2nd and 3rd generations exist is unknown.",
          "",
          "The Dirac equation describes them: (iγ^μ∂_μ + θg_μ - m)ψ = 0",
          "",
          "Bosons: force => 4. Each force has its own boson: Photons (electromagnetism); Gluon (strong force); W and Z bosons (weak force).",
        ].join("\n"),
      },
    };
    const older = (title: string, excerpt: string) =>
      drawnBeforeMatch({ title, excerpt }, [overview], { titleKey });

    it.each([
      [
        "Heavier generations of particles decay into the first generation",
        "But the other 2 generations of particles are unstable, and rapidly transform to the first generation. And we don't know why 2nd and 3rd generation exists.",
      ],
      [
        "Each fundamental force is carried by its own boson",
        ">Each force as is own boson",
      ],
    ])("%s is that record", (title, excerpt) => {
      expect(older(title, excerpt)).toBe(overview);
    });

    it.each([
      [
        "Fermions come in three families of four",
        "Nature made 2 other set of Fermions, acting like the other 4:",
      ],
      [
        "A relativistic wave equation covers the matter particles",
        "But there is the Dirac equation to describe it:",
      ],
    ])("%s is a record of its own", (title, excerpt) => {
      expect(older(title, excerpt)).toBeUndefined();
    });
  });

  it("a title of three words is never matched by its words", () => {
    const older = {
      title: "Physics",
      properties: { content: "Gravity quantum equation, and more." },
    };
    expect(
      drawnBeforeMatch({ title: "Gravity quantum equation" }, [older], {
        titleKey,
      })
    ).toBeUndefined();
  });
});
