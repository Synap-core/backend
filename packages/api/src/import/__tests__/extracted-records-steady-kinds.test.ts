/**
 * Round 31 of the import loop (two re-imports of one 13-file vault, round 30
 * proposals A and B): the same passage got a different kind in each run.
 *
 *  - A contact note listing the organisations met: A made them notes, B
 *    companies. An organisation listed among contacts or partners is one.
 *  - Drawn ideas typed "note". A drawn record with a passage of its note is
 *    knowledge (or an organisation by the identity rules), never a note.
 *  - "Strategy of keeping a public paper": a decision in A, a note in B. A
 *    passage that states the option taken promotes the record.
 *  - A "+ PROS" / "+ CONS" block drawn as research: knowledge in both runs
 *    (the round 30 rule only read a decision). It is a question.
 *  - "runtime: bun" in a stack note: folded as restating the note. A filled
 *    stack slot is a decision, an act, which restates nothing.
 *
 * Every fixture keeps the real note's shape (markers, blank lines, headings,
 * numbering restarts) in neutral words.
 */
import { describe, expect, it } from "vitest";
import {
  listedAsContact,
  reviewExtractedRecord,
  sourceText,
  statesChoice,
  steadyKind,
  type KindShape,
} from "../extracted-records.js";

const SLUGS = new Set([
  "note",
  "knowledge",
  "decision",
  "question",
  "task",
  "research",
  "company",
  "person",
]);

const review = (
  record: Parameters<typeof reviewExtractedRecord>[0],
  body: string,
  sourceTitle: string,
  kinds?: ReadonlyMap<string, KindShape>
) =>
  reviewExtractedRecord(record, sourceText(body), SLUGS, {
    ...(kinds ? { kinds } : {}),
    sourceTitle,
    noteHeader: sourceTitle,
    linkedFromRecords: 0,
    linkedToRecord: false,
  });

// A short contact note: a first line naming a partner, then one heading per
// organisation with a line or two under it, one indented.
const CONTACTS = [
  "Partenariat pour une couche de calcul partagée => Quorvex",
  "",
  "",
  "## Good 4 planet",
  "",
  "### Lumetta:",
  "Fibre wrapping => the shield answer for card wrapping ",
  "\tQuestions: ouvre la voie d'un réemploi sans fin du carton ?",
  "### Vel'Orin",
  'Glass and wool reuse => make endless reuse for theses "goods"',
  "### Brisk tannel",
  "wind",
].join("\n");

describe("an organisation listed among contacts or partners is one", () => {
  it.each([
    ["Quorvex", "Partenariat pour une couche de calcul partagée => Quorvex"],
    [
      "Lumetta",
      "Lumetta:\nFibre wrapping => the shield answer for card wrapping",
    ],
    [
      "Vel'Orin",
      'Vel\'Orin\nGlass and wool reuse => make endless reuse for theses "goods"',
    ],
    ["Brisk tannel", "Brisk tannel\nwind"],
  ])("%s, drawn as a company, stays a company", (title, excerpt) => {
    const v = review(
      { slug: "company", title, excerpt },
      CONTACTS,
      "Contacts from the fair"
    );
    expect(v).toMatchObject({ slug: "company", keep: true });
    expect(v.retypedFrom).toBeUndefined();
  });

  it("the same organisation drawn as a note is a company", () => {
    const v = review(
      {
        slug: "note",
        title: "Lumetta",
        excerpt: "Fibre wrapping => the shield answer for card wrapping",
      },
      CONTACTS,
      "Contacts from the fair"
    );
    expect(v).toMatchObject({ slug: "company", retypedFrom: "note" });
  });

  it("the partner word on the line naming it is enough, without the title", () => {
    expect(listedAsContact("Quorvex", sourceText(CONTACTS))).toBe(true);
    expect(listedAsContact("Lumetta", sourceText(CONTACTS))).toBe(false);
    expect(
      listedAsContact("Lumetta", sourceText(CONTACTS), "Contacts from the fair")
    ).toBe(true);
  });

  it("a plain list of words under a partners heading is not one of organisations", () => {
    const list = "## Partners\n\n- Lumetta\n- Quorvex\n- Brisk";
    expect(listedAsContact("Lumetta", sourceText(list), "Contacts")).toBe(
      false
    );
    expect(
      review({ slug: "company", title: "Lumetta" }, list, "Contacts").slug
    ).not.toBe("company");
  });
});

// A long note (past every short-note rule): a heading, a "===" line, more.
const ESSAY = [
  "# Stone",
  "",
  "## The limits of the stone model",
  "===There is order in stone that just waits to be found",
  "",
  "### The grand joined theory",
  ...Array.from(
    { length: 12 },
    (_, i) => `A plain line ${i} on layers, grains and the slow work of rivers.`
  ),
].join("\n");

describe("a drawn idea is never a plain note", () => {
  it("a note with a passage of its note is knowledge", () => {
    const v = review(
      {
        slug: "note",
        title: "Hidden order in stone waits to be found",
        excerpt: "===There is order in stone that just waits to be found",
      },
      ESSAY,
      "Stone"
    );
    expect(v).toMatchObject({
      slug: "knowledge",
      retypedFrom: "note",
      keep: true,
    });
  });

  it("a knowledge record rule 4 made a note, with a passage, stays knowledge", () => {
    const KNOWLEDGE: KindShape = {
      slug: "knowledge",
      fields: [
        { slug: "ek_claim", valueType: "string" },
        {
          slug: "knowledgeForm",
          valueType: "string",
          options: ["fact", "caution"],
        },
      ],
    };
    const NOTE: KindShape = {
      slug: "note",
      fields: [{ slug: "content", valueType: "string" }],
    };
    const title = "Order in stone waits to be found";
    const v = review(
      {
        slug: "knowledge",
        title,
        excerpt: "===There is order in stone that just waits to be found",
        properties: { ek_claim: title },
      },
      ESSAY,
      "Stone",
      new Map([KNOWLEDGE, NOTE].map((k) => [k.slug, k]))
    );
    expect(v.slug).toBe("knowledge");
    expect(v.retypedFrom).toBeUndefined();
  });

  it("a note with nothing of the note stays a note, and a pod without knowledge keeps notes", () => {
    expect(
      review({ slug: "note", title: "Stone layers" }, ESSAY, "Stone").slug
    ).toBe("note");
    expect(
      steadyKind({
        slug: "note",
        passage: "===There is order in stone that just waits to be found",
        source: sourceText(ESSAY),
        validSlugs: new Set(["note"]),
        quoted: true,
      })
    ).toBe("note");
  });
});

// A long meeting note of numbered points, a numbering restart, no heading.
const MEETING = [
  "Date: 06/09/2023",
  "",
  "1. Counter wheel build  ",
  "2. Fee keeper  ",
  "- Lets people join the hub and have moves bundled together  ",
  "4. Code and reuse",
  "- Project has growing depth",
  "- If inside tools are built, think about selling them",
  "5. Keeping a public paper",
  "- Strategy of keeping a public paper for inside work",
  "",
  " 1. Fast machines  ",
  "- Talk of fast machines becoming easier to reach in the future",
  ...Array.from(
    { length: 30 },
    (_, i) => `- Point ${i} of the talk on fees, wheels and the next steps.`
  ),
].join("\n");

describe("a passage that states the option taken is a decision", () => {
  it.each(["note", "knowledge"])(
    "drawn as a %s, the strategy of doing something is a decision",
    (slug) => {
      const v = review(
        {
          slug,
          title: "Keeping a public paper for inside work",
          excerpt: "Strategy of keeping a public paper for inside work",
        },
        MEETING,
        "Wheel"
      );
      expect(v).toMatchObject({ slug: "decision", keep: true });
    }
  );

  it("a point with no choice in it stays knowledge", () => {
    const v = review(
      {
        slug: "note",
        title: "Selling the inside tools",
        excerpt: "If inside tools are built, think about selling them",
      },
      MEETING,
      "Wheel"
    );
    expect(v.slug).toBe("knowledge");
  });
});

// The R&D block of a project note: a "+" topic, a numbered topic line, then
// "+ PROS" and "+ CONS" labels over "-" bullets, blank lines between.
const RND = [
  "## Build:",
  "",
  "+ Card storage:",
  "",
  "1. Making SKTs:",
  "",
  "+ PROS",
  "",
  "- It can be sent and copied very easily + very clear",
  "",
  "- Easier than NKTs for copies",
  "",
  "+ CONS",
  "",
  "- How to keep the key in it ?",
  "",
  "-",
  "",
  "+ FACT",
  "",
  "1. Table between people and cards",
  ...Array.from(
    { length: 20 },
    (_, i) => `Another line ${i} on cards, keys, tables and fees.`
  ),
].join("\n");

describe("a passage that weighs options is a question, whatever it was drawn as", () => {
  it.each([
    [
      "research",
      "+ Card storage:\n\n1. Making SKTs:\n\n+ PROS\n\n- It can be sent and copied very easily + very clear",
    ],
    [
      "knowledge",
      "Making SKTs:\n\n+ PROS\n\n- It can be sent and copied very easily + very clear",
    ],
  ])("the pros block drawn as %s is a question", (slug, excerpt) => {
    const v = review(
      { slug, title: "SKTs versus NKTs for card storage", excerpt },
      RND,
      "Card hub"
    );
    expect(v).toMatchObject({ slug: "question", keep: true });
  });

  it("reads a pros label behind another bullet mark", () => {
    const body = [
      "Paying in coins:",
      "",
      "• Pros",
      "",
      "- quick to settle for every buyer",
      "",
      "• Cons",
      "",
      "- prices move",
      ...Array.from(
        { length: 20 },
        (_, i) => `Another line ${i} on shops and coins.`
      ),
    ].join("\n");
    const v = review(
      {
        slug: "knowledge",
        title: "Paying in coins",
        excerpt: "Paying in coins:",
      },
      body,
      "Shop"
    );
    expect(v.slug).toBe("question");
  });
});

// A short stack note: a line, a heading, label lines, one left open with "??".
const STACK = [
  "",
  "With the new reading about lean tools, runtimes, packs, etc...",
  "",
  "## Web",
  "runtime: deno",
  "framework: Remix",
  "for API : ?? (try Elysia)",
  "",
  "",
  "### Batch Import Jobs:",
  "![[Pasted image 20230101000000.png]]",
  "",
].join("\n");

describe("a filled stack slot is a decision, never folded as the note", () => {
  it.each([
    ["knowledge", "Deno is the chosen web runtime", "runtime: deno"],
    ["note", "Remix is the chosen web framework", "framework: Remix"],
    [
      "decision",
      "Deno and Remix for the web",
      "runtime: deno\nframework: Remix",
    ],
  ])("drawn as %s, %s is made as a decision", (slug, title, excerpt) => {
    expect(STACK.length).toBeLessThan(600);
    const v = review({ slug, title, excerpt }, STACK, "Tech stack");
    expect(v).toMatchObject({ slug: "decision", keep: true });
  });

  it("an open slot or a slot that picks no tool is no choice", () => {
    expect(statesChoice("for API : ?? (try Elysia)")).toBe(false);
    expect(statesChoice("owner: Sam")).toBe(false);
    expect(statesChoice("## Web\nruntime: deno")).toBe(true);
    const v = review(
      { slug: "knowledge", title: "Sam owns the visit", excerpt: "owner: Sam" },
      "## Visit\nowner: Sam\nroom: Blue",
      "Visit"
    );
    expect(v.slug).not.toBe("decision");
  });
});
