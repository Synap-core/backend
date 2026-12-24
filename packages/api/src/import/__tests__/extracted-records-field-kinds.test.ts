/**
 * Rule 4 of the drawn-out record contract (`extracted-records.ts`), round
 * 18: a kind made of its fields needs one of its own, and an organisation
 * word about a planned one is no evidence. Records and kinds are shaped like
 * round 18 on the founder's vault (S3, proposal d9eade6c, finding 6dfcf36d).
 */
import { describe, it, expect } from "vitest";
import {
  PLANNED_WINDOW,
  buildKindShapes,
  hasFieldEvidence,
  hasOrganisationEvidence,
  isFieldKind,
  reviewExtractedRecord,
  sourceText,
  type KindShape,
  type SourceText,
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

/** The pod's kinds as round 18 read them (fields abridged). */
const TOOL_REQUEST = kind(
  "tool_request",
  "A tool you use that cannot be connected yet, one record per tool",
  [
    { slug: "tr_normalized_key", valueType: "string", required: true },
    {
      slug: "tr_status",
      valueType: "string",
      required: true,
      options: ["wanted", "installable", "connected"],
    },
    { slug: "tr_sources", valueType: "array" },
  ]
);
const CAMPAIGN = kind(
  "campaign",
  "A launch campaign with phases, channels, targets, and tracking",
  []
);
const APP = kind("app", "An app made on this pod: a site or a private app", [
  { slug: "title", valueType: "string", required: true },
  {
    slug: "appStatus",
    valueType: "string",
    options: ["draft", "live", "retired"],
  },
  {
    slug: "appType",
    valueType: "string",
    options: ["site", "private-app", "landing"],
  },
  { slug: "address", valueType: "string" },
]);
const KNOWLEDGE = kind("knowledge", "What stays true in three months", [
  {
    slug: "knowledgeForm",
    valueType: "string",
    required: true,
    options: ["fact", "caution", "convention"],
  },
  { slug: "ek_claim", valueType: "string", required: true },
  { slug: "ek_evidence", valueType: "string" },
]);
const RESEARCH = kind("research", "An investigation and its conclusion", [
  { slug: "title", valueType: "string", required: true },
  {
    slug: "researchStatus",
    valueType: "string",
    options: ["ongoing", "concluded", "abandoned"],
  },
  { slug: "description", valueType: "string" },
]);
const NORTH_STAR = kind("north_star", "The workspace's anchoring goal", [
  { slug: "title", valueType: "string", required: true },
  { slug: "statement", valueType: "string", required: true },
]);
const COMPANY = kind("company", "Organization", [
  { slug: "title", valueType: "string", required: true },
  { slug: "website", valueType: "string" },
  { slug: "location", valueType: "string" },
  { slug: "description", valueType: "string" },
]);
const NOTE = kind("note", "Freeform text capture", [
  { slug: "title", valueType: "string" },
  { slug: "content", valueType: "string" },
]);
const MARKET_PRODUCT = kind(
  "market-product",
  "A product or service of a company",
  [
    { slug: "category", valueType: "string" },
    { slug: "website", valueType: "string" },
  ],
  "Market product"
);

const KINDS = new Map(
  [
    TOOL_REQUEST,
    CAMPAIGN,
    APP,
    KNOWLEDGE,
    RESEARCH,
    NORTH_STAR,
    COMPANY,
    NOTE,
    MARKET_PRODUCT,
  ].map((k) => [k.slug, k])
);
const SLUGS = new Set(KINDS.keys());

/** The S3 note 'Back-end' (a table of backend services). */
const BACK_END = sourceText(
  [
    "## Full backend services",
    "| Name | Devices | Self-Hosted | API | Dashboard | Other |",
    "| [AppWrite](https://appwrite.io/) | mobile dev | ✅ | ✅ | ✅ | |",
    "| Firebase | | | | | |",
  ].join("\n")
);

const review = (
  slug: string,
  title: string,
  properties: Record<string, unknown>,
  extra: { description?: string; content?: string } = {},
  source = sourceText("Une note.")
) =>
  reviewExtractedRecord({ slug, title, properties, ...extra }, source, SLUGS, {
    kinds: KINDS,
  });

describe("a kind made of its fields needs one of its own (finding 6dfcf36d, round 18)", () => {
  it("a kind with no body field is made of its fields; one with a body is not", () => {
    expect(isFieldKind(TOOL_REQUEST)).toBe(true);
    expect(isFieldKind(CAMPAIGN)).toBe(true);
    expect(isFieldKind(APP)).toBe(true);
    expect(isFieldKind(KNOWLEDGE)).toBe(true);
    expect(isFieldKind(RESEARCH)).toBe(false);
    expect(isFieldKind(NOTE)).toBe(false);
  });

  it.each(["AppWrite", "Firebase", "CouchBase"])(
    "%s, a tool named in a table and typed as a request, is not made",
    (title) => {
      const v = review(
        "tool_request",
        title,
        {
          tr_status: "wanted",
          tr_sources: ["3. 2nd Brain/Info/Back-end.md"],
          tr_normalized_key: title.toLowerCase(),
        },
        {},
        BACK_END
      );
      // Its key is its title, its status a pick, its sources where it was
      // read: nothing of its own, so it is not made; its note keeps it.
      expect(v).toMatchObject({ keep: false, retypedFrom: "tool_request" });
    }
  );

  it("a real request (who asked, why) keeps its kind", () => {
    const v = review("tool_request", "Firebase", {
      tr_status: "wanted",
      tr_normalized_key: "firebase",
      tr_requested_by: "Le pôle mobile, pour les notifications",
    });
    expect(v).toMatchObject({ keep: true, slug: "tool_request" });
  });

  it.each([
    [
      "Bourse humaine: responsible secondary investment marketplace",
      "A project idea for a secondary market without bots that promotes responsible, thoughtful investing.",
    ],
    [
      "Société générale: eight interlinked collaborative societies",
      "Concept note describing an eight-part interconnected, collaborative society.",
    ],
    [
      "Vidéo content plan: system deconstruction series",
      "Content calendar table of planned videos, carousels and posts organised by pillar.",
    ],
  ])("%s, an essay idea typed as a campaign, is a note", (title, content) => {
    const v = review("campaign", title, {}, { content });
    expect(v).toMatchObject({
      keep: true,
      slug: "note",
      retypedFrom: "campaign",
      content,
    });
  });

  it.each([
    [
      "Athene debate app",
      "A structured debate app the author started building at 17. Built as a Flutter POC; never launched.",
    ],
    [
      "Genwine wine authentication platform",
      "Blockchain and NFC wine authentication platform the author built as CTO.",
    ],
  ])(
    "%s, a project of the author typed as an app made on the pod, becomes the product kind",
    (title, description) => {
      const v = review(
        "app",
        title,
        { title, appType: "private-app", appStatus: "draft" },
        { description }
      );
      expect(v).toMatchObject({
        keep: true,
        slug: "market-product",
        retypedFrom: "app",
        description,
      });
      // The app fields it was typed with do not ride on the product, and a
      // copy of its title is not a field (round 24).
      expect(v.properties).toEqual({});
    }
  );

  it("a knowledge record whose claim is its title and whose form is a pick is not made", () => {
    const title = "Smart contract dev notes link three token contract ideas";
    const v = review("knowledge", title, {
      ek_claim: title,
      knowledgeForm: "fact",
    });
    expect(v).toMatchObject({ keep: false, retypedFrom: "knowledge" });
  });

  it("a knowledge record with a claim of its own keeps its kind", () => {
    const v = review("knowledge", "Webhooks go one way", {
      ek_claim: "An API webhook carries information one direction at a time.",
      knowledgeForm: "fact",
    });
    expect(v).toMatchObject({ keep: true, slug: "knowledge" });
  });

  it("a kind with a body stands on its text: a research with a pick and a description stays", () => {
    const v = review("research", "Back-end services comparison", {
      researchStatus: "ongoing",
      description: "Comparison table of full backend services.",
    });
    expect(v).toMatchObject({ keep: true, slug: "research" });
  });

  it("a north star with its statement stays", () => {
    const v = review("north_star", "Open infrastructure vision", {
      statement: "Move from a SaaS startup to open protocol infrastructure.",
    });
    expect(v.slug).toBe("north_star");
  });

  it("the evidence check reads options, yes/no, title copies and source lists", () => {
    expect(
      hasFieldEvidence(
        {
          tr_status: "wanted",
          tr_normalized_key: "app-write",
          tr_sources: ["a.md"],
        },
        TOOL_REQUEST,
        "AppWrite"
      )
    ).toBe(false);
    expect(hasFieldEvidence({ appType: "site" }, APP, "X")).toBe(false);
    expect(hasFieldEvidence({ appType: "kiosk" }, APP, "X")).toBe(true);
    expect(hasFieldEvidence({ active: true }, APP, "X")).toBe(false);
    expect(hasFieldEvidence({ address: "https://x.example" }, APP, "X")).toBe(
      true
    );
  });
});

describe("an organisation needs evidence it exists (finding 6dfcf36d, round 18)", () => {
  /** The S3 note 'Power to the people'. */
  const POWER = sourceText(
    [
      "## Objectif:",
      "Rassemble toutes les sociétés que je veux faire pour aider a redonner pouvoir/argent aux mains des citoyens",
      "- Regain money power:",
      "\t- [[Bourse humaine]]",
      "\t- [[New Assurance]]",
      "- Regain privacy power:[[New Mixnet]]",
    ].join("\n")
  );
  /** The S3 note 'Stage writter'. */
  const STAGE = sourceText(
    "Je veux que tu me fasse un compte rendu sur mon stage de 3 mois et demi a smart chain, une entreprise de création de site web3 pour d'autres client. C'est une startup B to B ou mon role etait developpeur fullstack."
  );

  it.each([
    [
      "New Assurance",
      "Planned company project to regain money power for citizens.",
    ],
    [
      "New Mixnet",
      "Planned company project to regain privacy power for citizens.",
    ],
  ])("%s, a company the author plans, is a note", (title, description) => {
    const v = reviewExtractedRecord(
      { slug: "company", title, description },
      POWER,
      SLUGS,
      { kinds: KINDS }
    );
    expect(v).toMatchObject({
      keep: true,
      slug: "note",
      retypedFrom: "company",
      description,
    });
  });

  it("Smart Chain, the author's employer, stays a company", () => {
    const v = reviewExtractedRecord(
      {
        slug: "company",
        title: "Smart Chain",
        properties: {
          description:
            "Web3 website-creation startup building NFT marketplaces for clients (B2B).",
        },
      },
      STAGE,
      SLUGS,
      { kinds: KINDS }
    );
    expect(v).toMatchObject({ keep: true, slug: "company" });
    // Its note alone says so: an employer, a startup, not one being planned.
    expect(
      hasOrganisationEvidence("Smart Chain", "Smart Chain", {}, STAGE)
    ).toBe(true);
  });

  it.each([
    ["Grameen Bank", "Microfinance institution founded by Muhammad Yunus."],
    [
      "Greenpeace",
      "Transnational NGO cited as an actor of environmental policy.",
    ],
  ])("%s stays a company", (title, description) => {
    const v = reviewExtractedRecord(
      { slug: "company", title, properties: { description } },
      sourceText("Une note."),
      SLUGS,
      { kinds: KINDS }
    );
    expect(v.slug).toBe("company");
  });

  it(`a planned word within ${PLANNED_WINDOW} words cancels the organisation word, further away it does not`, () => {
    const none = sourceText("Une note.");
    expect(
      hasOrganisationEvidence("Acme", "Acme: une idée de startup", {}, none)
    ).toBe(false);
    expect(
      hasOrganisationEvidence("Acme", "Acme: a startup idea", {}, none)
    ).toBe(false);
    expect(
      hasOrganisationEvidence(
        "Acme",
        "Acme is a startup in Bordeaux that hired three developers; its next project is an app",
        {},
        none
      )
    ).toBe(true);
  });
});

describe("the pod's kinds carry their options", () => {
  it("from a field's declared enum", () => {
    const k = buildKindShapes([
      {
        slug: "tool_request",
        effectiveProperties: [
          {
            slug: "tr_status",
            valueType: "string",
            required: true,
            constraints: { enum: ["wanted", "installable", "connected"] },
          },
          { slug: "tr_sources", valueType: "array", constraints: {} },
        ],
      },
    ]).get("tool_request")!;
    expect(k.fields).toEqual([
      {
        slug: "tr_status",
        valueType: "string",
        required: true,
        options: ["wanted", "installable", "connected"],
      },
      { slug: "tr_sources", valueType: "array" },
    ]);
  });
});

describe("a product with a homepage is a product, not a company (finding 6dfcf36d, round 19)", () => {
  const asCompany = (title: string, website: string, source: SourceText) =>
    reviewExtractedRecord(
      { slug: "company", title, properties: { website } },
      source,
      SLUGS,
      { kinds: KINDS }
    );

  it("AppWrite, named in a table of backend services, becomes the product kind", () => {
    const v = asCompany("AppWrite", "https://appwrite.io/", BACK_END);
    expect(v).toMatchObject({
      keep: true,
      slug: "market-product",
      retypedFrom: "company",
    });
    // The product kind declares a website: the homepage rides along.
    expect(v.properties.website).toBe("https://appwrite.io/");
    expect(
      hasOrganisationEvidence(
        "AppWrite",
        "AppWrite",
        { website: "https://appwrite.io/" },
        BACK_END
      )
    ).toBe(false);
  });

  it("a table's header row alone says what its rows name", () => {
    const table = sourceText(
      [
        "| Name | Self-Hosted | API |",
        "| ---- | ----------- | --- |",
        "| [AppWrite](https://appwrite.io/) | ✅ | ✅ |",
      ].join("\n")
    );
    expect(asCompany("AppWrite", "https://appwrite.io/", table).slug).toBe(
      "market-product"
    );
  });

  it("the heading a line sits under alone says it too ('open source' is one word)", () => {
    const list = sourceText(
      [
        "## Open source alternatives",
        "- [Supabase](https://supabase.com/)",
      ].join("\n")
    );
    expect(asCompany("Supabase", "https://supabase.com/", list).slug).toBe(
      "market-product"
    );
  });

  it("a company with a homepage, named where nothing calls it a product, stays a company", () => {
    const clients = sourceText(
      ["## Clients", "- Brindlewood (https://brindlewood.example)"].join("\n")
    );
    expect(
      asCompany("Brindlewood", "https://brindlewood.example", clients)
    ).toMatchObject({ keep: true, slug: "company" });
  });

  it("a heading or header row is read only for the lines under it", () => {
    const two = sourceText(
      [
        "## Clients",
        "- Brindlewood (https://brindlewood.example)",
        "## Backend services",
        "- Firebase",
      ].join("\n")
    );
    expect(
      asCompany("Brindlewood", "https://brindlewood.example", two).slug
    ).toBe("company");
  });
});
