/**
 * A record kept for its section that only repeats an older copy of its note
 * is folded into the note (`settleAgainstPod`), after the section pick
 * (`recordsPastSectionLimit`) folded its siblings (round 28: "The standard
 * model.md" kept no record). The next record of the section, as the pick
 * ranks them, takes its place, unless it folds too. Through
 * `deepStructureImportItems`, the model stubbed, then `settleAgainstPod` with
 * the note linked to its pod record, as the identity plan links it.
 */
import { describe, it, expect, vi } from "vitest";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import {
  deepStructureImportItems,
  takePromotedFolds,
  variantTitleKey,
  type SectionRunnerUp,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";
import {
  settleAgainstPod,
  type DrawnBeforeEntity,
} from "../import-stable-identity.js";

const NOTE = "00000000-0000-4000-8000-00000000000a";

const FORCES = [
  "The stiff dough holds the crust of every loaf together.",
  "The slack dough changes the shape of a bubble inside a crumb.",
  "Hydration has no formula that works in the cold room at all.",
];
const FILLER = "Another line of the same note, on the same subject. ".repeat(
  12
);
// One section, past ATOMIC_NOTE_MAX_CHARS: it keeps one record of three.
const BODY = [...FORCES, FILLER].join("\n");

const item: ImportItem = {
  title: "Forces",
  path: [],
  metadata: {},
  body: BODY,
  links: [],
  labels: [],
  sourceFile: "Forces.md",
};

/** A record the model drew out, quoting `excerpt` from the note. */
const record = (title: string, excerpt: string) => ({
  tempId: title,
  profileSlug: "knowledge",
  title,
  excerpt,
  confidence: 0.9,
});

/** An earlier import's record: the whole note under one record's name. */
const olderCopy = (id: string, title: string): DrawnBeforeEntity => ({
  id,
  kind: "note",
  title,
  properties: {},
  body: { content: BODY },
});

const structure = async () => {
  const out = await deepStructureImportItems(
    [item],
    {
      structure: vi.fn(async () => ({
        entities: [
          record("Stiff", FORCES[0]!),
          record("Slack and hydration", `${FORCES[1]}\n${FORCES[2]}`),
          record("Hydration", FORCES[2]!),
        ],
        relations: [],
      })),
    } as unknown as StructureCapableClient,
    { validSlugs: new Set(["note", "knowledge"]) },
    { logger: { warn: () => {} } }
  );
  // The note is the pod's record of it, as the identity plan links it.
  const operations = out.operations.map((op): CompositeProposalOperation =>
    op.op === "create_entity" && op.ref === "src0"
      ? { ...op, existingEntityId: NOTE }
      : op
  );
  return { out, operations };
};

const settle = async (copies: DrawnBeforeEntity[]) => {
  const { out, operations } = await structure();
  const settled = settleAgainstPod(
    operations,
    { drawnBefore: new Map([[NOTE, copies]]), edges: [] },
    variantTitleKey,
    out.sectionRunnersUp ?? new Map<string, SectionRunnerUp[]>()
  );
  const made = settled.operations.flatMap((op) =>
    op.op === "create_entity" && !op.existingEntityId ? [op] : []
  );
  return { out, settled, made };
};

const foldedTitles = (folded: Array<{ title: string; reason: string }>) =>
  folded.filter((f) => f.reason === "section-limit").map((f) => f.title);

describe("a record folded as an older copy of its note hands its section on", () => {
  it("the section keeps its runner-up when the kept record folds", async () => {
    const { out, settled, made } = await settle([
      olderCopy("00000000-0000-4000-8000-00000000000b", "Slack and hydration"),
    ]);
    expect([...settled.folded.values()]).toEqual(["Slack and hydration"]);
    // Ranked as the pick ranks: no signal, so the one covering more.
    expect(made.map((op) => op.title)).toEqual(["Hydration"]);
    const ref = made[0]!.ref!;
    expect(settled.operations).toContainEqual({
      op: "create_relation",
      type: "derived_from",
      sourceRef: ref,
      targetRef: "src0",
    });
    // Made, so no longer counted folded; the other sibling still is.
    expect(foldedTitles(out.stats.extractedFolded)).toEqual([
      "Stiff",
      "Hydration",
    ]);
    takePromotedFolds(settled.promoted, out.stats, settled.linkedRefs);
    expect(foldedTitles(out.stats.extractedFolded)).toEqual(["Stiff"]);
    expect(out.stats.extractedDropped["section-limit"]).toBe(1);
  });

  it("a runner-up that also repeats an older copy hands it to the next", async () => {
    const { out, settled, made } = await settle([
      olderCopy("00000000-0000-4000-8000-00000000000b", "Slack and hydration"),
      olderCopy("00000000-0000-4000-8000-00000000000c", "Hydration"),
    ]);
    expect(made.map((op) => op.title)).toEqual(["Stiff"]);
    // The folded runner-up was never made: it is not counted again.
    expect([...settled.folded.values()]).toEqual(["Slack and hydration"]);
    takePromotedFolds(settled.promoted, out.stats, settled.linkedRefs);
    expect(foldedTitles(out.stats.extractedFolded)).toEqual(["Hydration"]);
    expect(out.stats.extractedDropped["section-limit"]).toBe(1);
  });

  it("a section ends empty only when every candidate folds", async () => {
    const { settled, made } = await settle([
      olderCopy("00000000-0000-4000-8000-00000000000b", "Slack and hydration"),
      olderCopy("00000000-0000-4000-8000-00000000000c", "Hydration"),
      olderCopy("00000000-0000-4000-8000-00000000000d", "Stiff"),
    ]);
    expect(made).toEqual([]);
    expect(settled.promoted).toEqual([]);
  });

  it("a kept record that does not fold leaves its runners-up aside", async () => {
    const { out, operations } = await structure();
    const settled = settleAgainstPod(
      operations,
      { drawnBefore: new Map([[NOTE, []]]), edges: [] },
      variantTitleKey,
      out.sectionRunnersUp ?? new Map<string, SectionRunnerUp[]>()
    );
    expect(settled.operations).toEqual(operations);
    expect(settled.promoted).toEqual([]);
    // Held aside, uncounted: the run is the one-record section it was.
    expect(out.stats.entityCount).toBe(2);
    expect(out.stats.byType).toEqual({ knowledge: 1 });
  });
});
