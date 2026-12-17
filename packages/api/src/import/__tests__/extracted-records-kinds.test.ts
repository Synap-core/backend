/**
 * Rules 4 and 5 of the drawn-out record contract (`extracted-records.ts`):
 * a kind needs evidence of itself, and a note gives records of their own, a
 * bounded number. Cases are round 14 of the import dogfood on the founder's
 * vault (S3, 249 files, findings 6dfcf36d and 122ebfc3); the kinds are shaped
 * like that pod's declarations.
 */
import { describe, it, expect } from "vitest";
import {
  MIN_DRAWN_RECORDS_PER_NOTE,
  buildKindShapes,
  drawnRecordCap,
  hasOrganisationEvidence,
  ownContentWeight,
  productKindOf,
  recordsOverCap,
  reviewExtractedRecord,
  sourceText,
  structureFields,
  type KindShape,
} from "../extracted-records.js";

const kind = (
  slug: string,
  description: string,
  fields: KindShape["fields"],
  displayName?: string
): KindShape => ({
  slug,
  description,
  fields,
  ...(displayName ? { displayName } : {}),
});

/** The pod's kinds, as round 14's pod declared them (fields abridged). */
const COMPANY = kind("company", "Organization", [
  { slug: "title", valueType: "string", required: true },
  { slug: "website", valueType: "string" },
  { slug: "industry", valueType: "string" },
  { slug: "location", valueType: "string" },
  { slug: "description", valueType: "string" },
]);
const NOTE = kind("note", "Freeform text capture", [
  { slug: "title", valueType: "string" },
  { slug: "content", valueType: "string" },
  { slug: "tags", valueType: "array" },
  { slug: "provenance", valueType: "string" },
]);
const MARKET_PRODUCT = kind(
  "market-product",
  "A product or service of a company (a competitor or not), compared to ours",
  [
    { slug: "category", valueType: "string" },
    { slug: "website", valueType: "string" },
    { slug: "limits", valueType: "string" },
  ],
  "Market product"
);
const LAUNCH_PLAYBOOK = kind(
  "launch-playbook",
  "A reusable launch sequence with stages, gates, tasks, and criteria",
  [
    { slug: "description", valueType: "string" },
    { slug: "estimatedduration", valueType: "string" },
    { slug: "gates", valueType: "array" },
    { slug: "isactive", valueType: "boolean" },
    { slug: "metadata", valueType: "object" },
    { slug: "name", valueType: "string", required: true },
    { slug: "stages", valueType: "array" },
    {
      slug: "successcriteria",
      valueType: "object",
      displayName: "Success Criteria",
    },
    { slug: "tasks", valueType: "array" },
    { slug: "team", valueType: "array", displayName: "Team Roles" },
    { slug: "type", valueType: "string", required: true },
  ]
);
/** Another kind made of lists: the rule is the declaration, not the slug. */
const RECIPE = kind("recipe", "A dish with its ingredients and steps", [
  { slug: "ingredients", valueType: "array" },
  { slug: "steps", valueType: "array" },
  { slug: "servings", valueType: "number" },
]);
/** One list named in its description is a detail, not what it is made of. */
const EVENING = kind("soiree", "A public evening event with its genres", [
  { slug: "date", valueType: "date", required: true },
  { slug: "genres", valueType: "array" },
]);
const THOUGHT = kind("thought", "A raw thought, spoken or written, dated", [
  { slug: "thought-date", valueType: "date" },
  { slug: "thought-format", valueType: "string" },
]);
const QUESTION = kind("question", "A question being investigated", [
  { slug: "title", valueType: "string", required: true },
]);
const PERSON = kind("person", "A human being", [
  { slug: "title", valueType: "string", required: true },
]);

const KINDS = new Map(
  [
    COMPANY,
    NOTE,
    MARKET_PRODUCT,
    LAUNCH_PLAYBOOK,
    RECIPE,
    EVENING,
    THOUGHT,
    QUESTION,
    PERSON,
  ].map((k) => [k.slug, k])
);
const SLUGS = new Set(KINDS.keys());
const NO_PRODUCT_KIND = new Set(
  [...SLUGS].filter((s) => s !== "market-product")
);

/** Lines of the S3 notes the round-14 companies were drawn from. */
const MANIFESTO = sourceText(
  [
    "## L'IA qui n'a rien compris",
    "GitHub Copilot, Cursor, et leurs cousins promettent de révolutionner le développement.",
    "Replit enferme le code dans son environnement cloud.",
    "**Partenaires :** Écosystème tech français (Station F, 42 School) pour lancer la révolution européenne.",
    "• Souveraineté numérique (Europe vs GAFAM).",
    "Les organisations non gouvernementales constituent une autre catégorie d'acteurs transnationaux. Greenpeace peut influencer les politiques environnementales mondiales. Médecins Sans Frontières intervient dans des zones de conflit.",
    "I Googled incubators and found 1kubator in France.",
  ].join("\n")
);

const company = (
  title: string,
  properties: Record<string, unknown> = {},
  context: Parameters<typeof reviewExtractedRecord>[3] = {},
  slugs: ReadonlySet<string> = SLUGS
) =>
  reviewExtractedRecord(
    { slug: "company", title, properties },
    MANIFESTO,
    slugs,
    { kinds: KINDS, ...context }
  );

describe("kind evidence: an organisation needs evidence of one (finding 6dfcf36d)", () => {
  it.each([
    [
      "Cursor",
      {
        industry: "SaaS",
        description:
          "Concurrent direct cité : IDE intégré, généraliste vs agents spécialisés.",
      },
    ],
    [
      "GitHub Copilot",
      {
        website: "https://github.com/features/copilot",
        industry: "SaaS",
        description:
          "Concurrent direct cité : adoption massive Microsoft, assistance plutôt que génération complète.",
      },
    ],
    [
      "Replit",
      {
        industry: "SaaS",
        description:
          "Concurrent direct cité : environnement cloud, vendor lock-in.",
      },
    ],
  ])(
    "%s, a product named as a company, becomes the pod's product kind",
    (title, properties) => {
      const v = company(title, properties);
      expect(v).toMatchObject({
        keep: true,
        slug: "market-product",
        retypedFrom: "company",
      });
      // It keeps what the product kind declares; its description is its own.
      expect(v.properties.industry).toBeUndefined();
      expect(v.description).toBe(properties.description);
    }
  );

  it("with no product kind in the pod, a product is a note of its own", () => {
    const v = company(
      "Cursor",
      {
        industry: "SaaS",
        description: "Concurrent direct cité : IDE intégré.",
      },
      {},
      NO_PRODUCT_KIND
    );
    expect(v).toMatchObject({
      keep: true,
      slug: "note",
      retypedFrom: "company",
    });
    expect(v.description).toBe("Concurrent direct cité : IDE intégré.");
  });

  it("a group named as a company, with nothing of its own, is not made", () => {
    const v = company("GAFAM");
    expect(v).toMatchObject({
      keep: false,
      slug: "note",
      retypedFrom: "company",
    });
  });

  it("its own text saying 'a group of companies' is not evidence of one", () => {
    const v = company("GAFAM", {
      description:
        "Les géants du numérique américains, un groupe de companies.",
    });
    expect(v).toMatchObject({ keep: true, slug: "note" });
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["Greenpeace", {}, "a line of its note names it among organisations"],
    ["Médecins Sans Frontières", {}, "the same line, plural"],
    ["42 School", {}, "its name says school"],
    [
      "Station F",
      {
        description: "Écosystème tech français cité comme partenaire potentiel",
      },
      "its text calls it a partner",
    ],
    [
      "1kubator",
      {
        location: "Bordeaux, France",
        description: "Incubator (Bordeaux pole) the author applied to.",
      },
      "its text calls it an incubator",
    ],
    [
      "Smart Chain",
      {
        industry: "SaaS",
        description:
          "Startup B2B de création de sites web3 pour d'autres clients. Lieu de stage.",
      },
      "its text calls it a startup (product words aside)",
    ],
    ["Brindlewood SAS", {}, "a legal form in its name"],
    [
      "Quillfeather",
      { website: "https://quillfeather.example" },
      "a homepage of its own",
    ],
  ])("%s stays a company: %s", (title, properties) => {
    expect(company(title, properties)).toMatchObject({
      keep: true,
      slug: "company",
    });
  });

  it("a person of the note tied to it by a typed link is evidence", () => {
    expect(company("Saltmarsh", {}, { linkedToPerson: true })).toMatchObject({
      keep: true,
      slug: "company",
    });
    expect(company("Saltmarsh")).toMatchObject({ slug: "note" });
  });

  it("the evidence check is pure over its inputs", () => {
    expect(
      hasOrganisationEvidence("Greenpeace", "Greenpeace", {}, MANIFESTO)
    ).toBe(true);
    expect(hasOrganisationEvidence("GAFAM", "GAFAM", {}, MANIFESTO)).toBe(
      false
    );
  });

  it("the product kind is read from the pod's kinds, by its head noun", () => {
    expect(productKindOf(KINDS, SLUGS)).toBe("market-product");
    expect(productKindOf(KINDS, NO_PRODUCT_KIND)).toBeUndefined();
    // A tool kind that requires more than a title cannot take a product.
    const strict = new Map([
      [
        "tool",
        kind("tool", "A tool you use", [
          { slug: "key", valueType: "string", required: true },
        ]),
      ],
    ]);
    expect(productKindOf(strict, new Set(["tool"]))).toBeUndefined();
    const tool = new Map([["tool", kind("tool", "A tool", [])]]);
    expect(productKindOf(tool, new Set(["tool"]))).toBe("tool");
  });
});

describe("kind evidence: a kind made of lists needs one of them (finding 6dfcf36d)", () => {
  it("a kind whose description names two or more of its list fields is made of them", () => {
    expect(structureFields(LAUNCH_PLAYBOOK).sort()).toEqual([
      "gates",
      "stages",
      "successcriteria",
      "tasks",
    ]);
    expect(structureFields(RECIPE).sort()).toEqual(["ingredients", "steps"]);
  });

  it("one named list, or none, is not", () => {
    expect(structureFields(EVENING)).toEqual([]);
    expect(structureFields(THOUGHT)).toEqual([]);
    expect(structureFields(COMPANY)).toEqual([]);
  });

  const source = sourceText("Notes sur des projets et des idées.");
  const review = (slug: string, properties: Record<string, unknown>) =>
    reviewExtractedRecord(
      { slug, title: "Bourse humaine", properties },
      source,
      SLUGS,
      { kinds: KINDS }
    );

  it("an idea typed as a launch sequence, with no stage, gate or task, is a note", () => {
    const v = review("launch-playbook", {
      name: "Bourse humaine",
      type: "brand-campaign",
      isactive: true,
      description:
        "Projet en développement : marché secondaire sans bots pour des investisseurs réfléchis.",
    });
    expect(v).toMatchObject({
      keep: true,
      slug: "note",
      retypedFrom: "launch-playbook",
      description:
        "Projet en développement : marché secondaire sans bots pour des investisseurs réfléchis.",
    });
    // The launch fields it filled to be typed so do not ride on a note.
    expect(v.properties).toEqual({});
  });

  it("with nothing but the fields it filled to be typed so, it is not made", () => {
    const v = review("launch-playbook", {
      name: "Math Professor",
      type: "content-series",
    });
    expect(v).toMatchObject({ keep: false, slug: "note" });
  });

  it("empty lists are not lists", () => {
    const v = review("launch-playbook", {
      name: "Plan",
      type: "content-series",
      tasks: [],
      stages: [],
    });
    expect(v.slug).toBe("note");
  });

  it("a real sequence keeps its kind", () => {
    const v = review("launch-playbook", {
      name: "Product build process",
      type: "product-launch",
      stages: ["Idea", "Viability", "MVP", "Market"],
      gates: ["Viable (POC)"],
    });
    expect(v).toMatchObject({ keep: true, slug: "launch-playbook" });
    expect(v.retypedFrom).toBeUndefined();
  });

  it("the rule is the kind's declaration, whatever its slug", () => {
    expect(review("recipe", { servings: 4 }).slug).toBe("note");
    expect(review("recipe", { steps: ["Mix", "Bake"] }).slug).toBe("recipe");
    // A kind with one named list keeps a record without it.
    expect(review("soiree", { date: "2026-12-01", genres: [] }).slug).toBe(
      "soiree"
    );
  });
});

describe("noise: a copied body taken out leaves nothing of its own (finding 122ebfc3)", () => {
  const source = sourceText(
    [
      "## Pourquoi la monnaie circule",
      "La monnaie circule parce que chacun accepte de la recevoir en échange de biens, en confiance que les autres l'accepteront aussi demain.",
    ].join("\n")
  );
  const copied =
    "La monnaie circule parce que chacun accepte de la recevoir en échange de biens, en confiance que les autres l'accepteront aussi demain.";
  const review = (
    slug: string,
    linkedToRecord: boolean | undefined,
    title = "Pourquoi la monnaie circule ?"
  ) =>
    reviewExtractedRecord(
      { slug, title, content: copied },
      source,
      SLUGS,
      linkedToRecord === undefined ? {} : { linkedToRecord }
    );

  it("a heading turned into a question, its body a copy, linked to nothing else: not made", () => {
    expect(review("question", false)).toMatchObject({
      keep: false,
      dropReason: "section-copy",
    });
  });

  it("linked to another record of the note, it is kept", () => {
    expect(review("question", true)).toMatchObject({ keep: true });
  });

  it("when the links are not known, it is left as before", () => {
    expect(review("question", undefined)).toMatchObject({ keep: true });
  });

  it("a person is a node by name: kept", () => {
    expect(review("person", false, "Jean Dupont")).toMatchObject({
      keep: true,
    });
  });
});

describe("noise: a note gives a bounded number of records (finding 122ebfc3)", () => {
  const words = (n: number) =>
    Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

  it("one per 400 words, at least five", () => {
    expect(drawnRecordCap("")).toBe(MIN_DRAWN_RECORDS_PER_NOTE);
    expect(drawnRecordCap(words(212))).toBe(5);
    expect(drawnRecordCap(words(1490))).toBe(5);
    expect(drawnRecordCap(words(3861))).toBe(10);
    // The S3 essay that gave 68 records.
    expect(drawnRecordCap(words(12_873))).toBe(33);
  });

  it("keeps the records with the most of their own, the model's order breaking ties", () => {
    const over = recordsOverCap(
      [
        { weight: 1, counted: true },
        { weight: 3, counted: true },
        { weight: 0, counted: false }, // a link record: never counted
        { weight: 1, counted: true },
        { weight: 2, counted: true },
      ],
      3
    );
    expect([...over]).toEqual([3]);
  });

  it("weighs fields of its own, links to other records and its body", () => {
    expect(
      ownContentWeight(
        { properties: { status: "open", category: "IDE" }, content: "Body" },
        2
      )
    ).toBe(1 + 2 + 2);
    expect(ownContentWeight({ properties: {}, description: "D" }, 0)).toBe(1);
  });
});

describe("the pod's kinds as the import reads them", () => {
  it("from the offered profiles and their effective properties", () => {
    const shapes = buildKindShapes([
      {
        slug: "launch-playbook",
        displayName: "Launch Playbook",
        uiHints: {
          description:
            "A reusable launch sequence with stages, gates, tasks, and criteria",
        },
        effectiveProperties: [
          { slug: "stages", valueType: "array", required: false },
          {
            slug: "successcriteria",
            valueType: "object",
            uiHints: { displayName: "Success Criteria" },
          },
          { slug: "name", valueType: "string", required: true },
        ],
      },
    ]);
    const k = shapes.get("launch-playbook")!;
    expect(k.description).toMatch(/stages, gates/);
    expect(k.fields).toEqual([
      { slug: "stages", valueType: "array" },
      {
        slug: "successcriteria",
        displayName: "Success Criteria",
        valueType: "object",
      },
      { slug: "name", valueType: "string", required: true },
    ]);
    expect(structureFields(k).sort()).toEqual(["stages", "successcriteria"]);
  });
});
