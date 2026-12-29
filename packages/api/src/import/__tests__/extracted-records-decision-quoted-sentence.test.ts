/**
 * Round 27 of the import dogfood: a decision stated in one long French
 * sentence came out with an empty body and no rationale, because the model's
 * quote of it was not verbatim.
 */
import { describe, it, expect } from "vitest";
import { reviewExtractedRecord, sourceText } from "../extracted-records.js";

const SLUGS = new Set(["note", "decision", "knowledge"]);

const REASON =
  "afin de permettre aux membres de réserver une salle sans avoir à gérer un badge physique, tout en gardant la possibilité de retrouver facilement leur historique.";
const SENTENCE = `C'est dans cette optique que nous avons opté pour la création d'un compte partagé ${REASON}`;
const NEXT =
  "Ce compte est utilisé pour confirmer les réservations en vue d'identifier la personne.";
const NOTE = [
  "## Membres",
  "",
  `Notre lieu requiert une méthode d'accès simple. ${SENTENCE} `,
  "",
  "### Identification",
  NEXT,
].join("\n");

const review = (excerpt: string) =>
  reviewExtractedRecord(
    {
      slug: "decision",
      title: "The venue uses a shared account for bookings",
      excerpt,
      properties: { ek_why: "Members avoid handling badges." },
    },
    sourceText(NOTE),
    SLUGS
  );

describe("a decision quoted not quite verbatim keeps the note's sentence", () => {
  const cases: Array<[string, string]> = [
    ["verbatim", SENTENCE],
    ["typographic apostrophes", SENTENCE.replace(/'/g, "’")],
    [
      "cut short with a full stop added",
      "C'est dans cette optique que nous avons opté pour la création d'un compte partagé.",
    ],
    ["joined over a heading", `${SENTENCE} ${NEXT}`],
  ];

  it.each(cases)("%s", (_name, excerpt) => {
    const v = review(excerpt);
    expect(v.slug).toBe("decision");
    expect(v.content).toBe(SENTENCE);
    expect(v.excerptRejected).toBe(false);
    expect(v.properties.ek_why).toBe(REASON);
  });

  it("gives a translated quote nothing", () => {
    const v = review(
      "That is why we chose to create a shared account so that members can book a room without a badge."
    );
    expect(v.content).toBeUndefined();
    expect(v.excerptRejected).toBe(true);
  });
});
