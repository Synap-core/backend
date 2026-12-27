/**
 * Rule 6, one record per section (round 24, founder: "one note, one idea").
 * A 670-character note of one- and two-sentence sections gave five records.
 * Through `deepStructureImportItems`, the model stubbed. Every note here is
 * past ATOMIC_NOTE_MAX_CHARS, so the atomic rule folds none of them.
 */
import { describe, it, expect, vi } from "vitest";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";

const item = (body: string): ImportItem => ({
  title: "Physic",
  path: [],
  metadata: {},
  body,
  links: [],
  labels: [],
  sourceFile: "Physic.md",
});

type Op = { op: string; ref?: string; title?: string };

/** A record the model drew out, quoting `excerpt` from the note. */
const record = (title: string, excerpt: string, profileSlug = "knowledge") => ({
  tempId: title,
  profileSlug,
  title,
  excerpt,
  confidence: 0.9,
});

const run = async (body: string, entities: unknown[]) => {
  const out = await deepStructureImportItems(
    [item(body)],
    {
      structure: vi.fn(async () => ({ entities, relations: [] })),
    } as unknown as StructureCapableClient,
    { validSlugs: new Set(["note", "knowledge", "task"]) },
    { logger: { warn: () => {} } }
  );
  const made = (out.operations as unknown as Op[])
    .filter((o) => o.op === "create_entity" && o.ref !== "src0")
    .map((o) => o.title);
  return { made, folded: out.stats.extractedDropped["section-limit"] };
};

const FORCES = [
  "The strong force holds the nucleus of every atom together.",
  "The weak force changes the identity of a quark inside a proton.",
  "Gravity has no equation that works in the quantum world at all.",
];
const FILLER = "Another line of the same note, on the same subject. ".repeat(
  12
);

describe("a section of a note gives at most one record", () => {
  it("one section, three records: the one covering most of it is kept", async () => {
    const body = [...FORCES, FILLER].join("\n");
    const out = await run(body, [
      record("Strong", FORCES[0]!),
      record("Weak and gravity", `${FORCES[1]}\n${FORCES[2]}`),
      record("Gravity", FORCES[2]!),
    ]);
    expect(out).toEqual({ made: ["Weak and gravity"], folded: 2 });
  });

  it("several sections keep one record each", async () => {
    const body = ["## One", ...FORCES, "## Two", FILLER].join("\n");
    const out = await run(body, [
      record("Strong", FORCES[0]!),
      record("Weak", FORCES[1]!),
      // One sentence: a longer quote covers most of this short note.
      record("Filler", "Another line of the same note, on the same subject."),
    ]);
    expect(out).toEqual({ made: ["Weak", "Filler"], folded: 1 });
  });

  // Round 30: a section that opens with its own heading is never folded for
  // being short (an untitled fragment still is: import-titled-short-sections).
  it("a titled section of two sentences keeps its idea and its task", async () => {
    const body = [
      "## Gravitons",
      "What about gravity, and how to link it to quantum theory?",
      "- [ ] Read about the graviton this week",
      "## Rest",
      FILLER,
    ].join("\n");
    const out = await run(body, [
      record(
        "Gravity and quantum theory",
        "What about gravity, and how to link it to quantum theory"
      ),
      record("Read about it", "Read about the graviton this week", "task"),
    ]);
    expect(out).toEqual({
      made: ["Gravity and quantum theory", "Read about it"],
      folded: 0,
    });
  });

  it("a heading with no text of its own opens the section below it", async () => {
    const body = [
      "## Fermions: twelve of them",
      "### The ones that make us",
      "- Electron",
      "- Quarks: up and down",
      "- A proton is two up quarks and one down",
      "## Rest",
      FILLER,
    ].join("\n");
    const out = await run(body, [
      record("Twelve fermions", "Fermions: twelve of them"),
      record("Proton", "A proton is two up quarks and one down"),
    ]);
    expect(out).toEqual({ made: ["Proton"], folded: 1 });
  });
});
