/**
 * Round 31: two thirds of a run's claims only repeated their title, no plan
 * point became a task, and a record's fields mixed two languages. The note
 * has the shape of a meeting note: numbered titles over "-" bullets, the
 * numbering restarting, no heading. Through `deepStructureImportItems`, the
 * model stubbed.
 */
import { describe, it, expect, vi } from "vitest";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";
import { EXCERPT_INSTRUCTION, sourceText } from "../extracted-records.js";
import { statesOwnAction, claimFromPassage } from "../extracted-records.js";
import type { ImportItem } from "../import-items.js";

const NOTE = [
  "Date: 01/02/2026",
  "",
  "1. Shared garden  ",
  "- Neighbours can join the garden and water the beds together",
  "- Water costs money, so a shared meter is needed",
  "2. Camera walk",
  "- Planning to spend 15 hours on a walk and take pictures",
  "3. Seed catalogue",
  "- Sharing a draft link to the catalogue   ",
  "- The seed catalogue is not finished yet",
  "- ",
  " 1. Spring fair  ",
  "- Someone was asked to prepare a poster but the speaker felt it was too early",
  "2. Compost",
  "- Previous talks about making the bins smaller to fit other yards",
  "3. Next year",
  "",
  "Filler about seeds, soil and rain, so the note is not atomic. ".repeat(12),
].join("\n");

const COSTS = "Water costs money, so a shared meter is needed";
const PLAN = "Planning to spend 15 hours on a walk and take pictures";
const UNFINISHED = "The seed catalogue is not finished yet";
const ASKED =
  "Someone was asked to prepare a poster but the speaker felt it was too early";
const TALK = "Previous talks about making the bins smaller to fit other yards";

type Op = {
  op: string;
  ref?: string;
  title?: string;
  profileSlug?: string;
  properties?: Record<string, unknown>;
};

const record = (title: string, excerpt: string) => ({
  tempId: title,
  profileSlug: "knowledge",
  title,
  excerpt,
  // As the model answers: the title again, as the claim.
  properties: { ek_claim: `${title}.` },
  confidence: 0.9,
});

const run = async () => {
  const item: ImportItem = {
    title: "Meeting",
    path: [],
    metadata: {},
    body: NOTE,
    links: [],
    labels: [],
    sourceFile: "Meeting.md",
  };
  const out = await deepStructureImportItems(
    [item],
    {
      structure: vi.fn(async () => ({
        entities: [
          record("Shared meter for water costs", COSTS),
          record("Walk and take pictures", PLAN),
          record("Build the seed catalogue", UNFINISHED),
          record("Prepare the fair poster", ASKED),
          record("Make the compost bins smaller", TALK),
        ],
        relations: [],
      })),
    } as unknown as StructureCapableClient,
    { validSlugs: new Set(["note", "knowledge", "task"]) },
    { logger: { warn: () => {} } }
  );
  return new Map(
    (out.operations as unknown as Op[])
      .filter((o) => o.op === "create_entity" && o.ref !== "src0")
      .map((o) => [o.title, o])
  );
};

describe("round 31: claims, tasks, one language", () => {
  it("the author's plan and unfinished work are tasks, the rest is not", async () => {
    const made = await run();
    expect(
      [...made.values()].map((o) => [o.title, o.profileSlug]).sort()
    ).toEqual([
      ["Build the seed catalogue", "task"],
      ["Make the compost bins smaller", "knowledge"],
      ["Prepare the fair poster", "knowledge"],
      ["Shared meter for water costs", "knowledge"],
      ["Walk and take pictures", "task"],
    ]);
  });

  it("a claim repeating its title becomes the note's own sentence", async () => {
    const made = await run();
    const claim = (title: string) => made.get(title)?.properties?.ek_claim;
    expect(claim("Shared meter for water costs")).toBe(COSTS);
    expect(claim("Prepare the fair poster")).toBe(ASKED);
  });

  it("a claim that says more, or has no passage, is left", () => {
    const source = sourceText(NOTE);
    const own = { ek_claim: "A meter splits the bill." };
    expect(claimFromPassage(own, "Water meter", COSTS, source)).toBe(own);
    const bare = { ek_claim: "Water meter" };
    expect(claimFromPassage(bare, "Water meter", undefined, source)).toBe(bare);
  });

  it("needs lists and whole sections are no action of the author", () => {
    const needs = "## Needs\n- Build a simpler sign-up";
    expect(
      statesOwnAction("Sign-up", "- Build a simpler sign-up", sourceText(needs))
    ).toBe(false);
    const section = ["Call a", "Call b", "Call c", "Call d"].join("\n");
    expect(statesOwnAction("Calls", section, sourceText(section))).toBe(false);
    const next = "## Next steps\n- The garden gate";
    expect(statesOwnAction("Gate", "- The garden gate", sourceText(next))).toBe(
      true
    );
  });

  it("a feature written as an order is a task only on a checkbox", () => {
    const spec = "## Features\n- Créer un compte\n- Send the key to the vault";
    for (const line of ["- Créer un compte", "- Send the key to the vault"])
      expect(statesOwnAction(line.slice(2), line, sourceText(spec))).toBe(
        false
      );
    const box = "- [ ] Créer un compte";
    expect(statesOwnAction("Compte", box, sourceText(box))).toBe(true);
  });

  it("asks for title and summary in the passage's language", () => {
    expect(EXCERPT_INSTRUCTION).toContain("in the language of that passage");
  });
});
