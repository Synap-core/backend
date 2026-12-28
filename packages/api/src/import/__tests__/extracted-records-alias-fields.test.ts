/**
 * A drawn record carries no alias field and no form the note does not give it
 * for that passage. The record and note are shaped like round 25's
 * (c0_e0: the form was let through by "+ FACT" elsewhere in the note).
 */
import { describe, it, expect } from "vitest";
import {
  reviewExtractedRecord,
  sourceText,
  type KindShape,
} from "../extracted-records.js";

const KNOWLEDGE: KindShape = {
  slug: "knowledge",
  fields: [
    {
      slug: "knowledgeForm",
      valueType: "string",
      required: true,
      options: ["fact", "caution", "convention"],
    },
    { slug: "ek_claim", valueType: "string", required: true },
    { slug: "ek_evidence", valueType: "string" },
  ],
};

const PASSAGE = `3 services:

- clients normaux: actuel pour du stockage simple

- pro: avec contract différent sans owner mais autre système (oppenzeplin a un truc de hiérarchie) + adresse de paiement (permet validation entre autre)

- partage: contrat nft pour du partage paye ou non. Fichier avec nombre d’itérations max ou connue`;

const NOTE_BODY = `#Started_project

${PASSAGE}

---

## R&D:

How to store the files:

+ FACT

1. Mapping for relation between users and files
`;

const TITLE = "Hashguard plans three service tiers for file storage";
const CLAIM =
  "Hashguard offers three services: standard client storage, a pro tier with a different contract and a payment address, and a shared tier using NFT contracts for paid or free file sharing.";

const review = (properties: Record<string, unknown>, excerpt = PASSAGE) =>
  reviewExtractedRecord(
    { slug: "knowledge", title: TITLE, excerpt, properties },
    sourceText(NOTE_BODY),
    new Set(["note", "knowledge"]),
    { kinds: new Map([[KNOWLEDGE.slug, KNOWLEDGE]]) }
  );

describe("a drawn record carries no alias or unstated form field", () => {
  it("drops the repeated claim and the form, and says so", () => {
    const v = review({
      ek_claim: CLAIM,
      statement: CLAIM,
      knowledgeForm: "fact",
    });
    expect(v.keep).toBe(true);
    expect(v.properties).toEqual({ ek_claim: CLAIM });
    expect(v.inventedFields).toEqual(["knowledgeForm"]);
    expect(v.repeatedFields).toEqual(["statement"]);
  });

  it("drops a field that only repeats the title", () => {
    const v = review({ ek_claim: CLAIM, headline: `${TITLE}.` });
    expect(v.properties).toEqual({ ek_claim: CLAIM });
    expect(v.repeatedFields).toEqual(["headline"]);
  });

  it("keeps a declared claim equal to the title, and a field of its own", () => {
    const properties = { ek_claim: TITLE, audience: "pro clients" };
    expect(review(properties).properties).toEqual(properties);
  });

  it("keeps the form the record's own passage states", () => {
    const v = review(
      { ek_claim: CLAIM, knowledgeForm: "fact" },
      `${PASSAGE}\n\n---\n\n## R&D:\n\nHow to store the files:\n\n+ FACT`
    );
    expect(v.properties).toEqual({ ek_claim: CLAIM, knowledgeForm: "fact" });
  });
});
