/**
 * One review row per pod record. Several records drawn out of a note can turn
 * out to be the SAME record the pod holds (`settleAgainstPod`): the plan listed
 * it once per drawn record, and the title and quality counts counted it as
 * often. Real shape (round 25): three records of one physics note, all linked
 * to the one older record of that note.
 *
 * Driven through `ImportOrchestrator.analyze` / `analyzeLarge` with
 * `previewOnly`; only the model and the pod reads are stubbed.
 */

import { describe, it, expect, vi } from "vitest";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";

const h = vi.hoisted(() => ({
  deep: vi.fn(),
  matchedEdges: vi.fn(),
}));

vi.mock("./import/import-source-links.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readChangedEntities: async () => new Map(),
  readMatchedRecordEdges: h.matchedEdges,
}));

// The vault import's pod reads (projects, held view keys): none here.
vi.mock("./import/vault-structure-context.js", () => ({
  readProjectsForModel: async () => [],
  readVaultStructureContext: async () => ({
    existingProjects: [],
    heldViewKeys: new Set<string>(),
    withheld: { projects: null, views: null },
  }),
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assembleStructureContext: vi.fn(async () => ({
    instructions: "",
    guidelines: [],
    guidelineStatus: "ok",
  })),
}));
vi.mock("./import/structuring.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  lookupImportIdentityCandidates: async () => ({
    podCandidates: new Map(),
    signalHits: new Map(),
  }),
  resolveProfileHints: vi.fn(async () => ({
    availableProfiles: [],
    validSlugs: new Set(["note"]),
    availableWorkspaces: [],
  })),
  buildCsvTablePlan: vi.fn(async () => null),
}));
vi.mock("../import/import-deep.js", async (importOriginal) => ({
  // The chunked path's SharedGraphResolver reads the real `normTitle`.
  ...(await importOriginal<Record<string, unknown>>()),
  deepStructureImportItems: h.deep,
  makeGraphResolver: () => async () => null,
}));
vi.mock("../import/import-ai.js", () => ({
  aiEnrichImportItems: vi.fn(async () => ({ aiTyped: 0 })),
}));
vi.mock("../utils/intelligence-routing.js", () => ({
  resolveIntelligenceService: async () => ({ client: {} }),
}));

import { ImportOrchestrator } from "./import-orchestrator.js";

const WS = "11111111-1111-4111-8111-111111111111";
/** The pod's note of the first file, and of the second. */
const NOTE = "22222222-2222-4222-8222-222222222222";
const HIGGS = "33333333-3333-4333-8333-333333333333";
/** The older record drawn out of the first note. */
const OLD = "bd52b94f-9458-4aa7-9137-091bc85599df";
const OLD_TITLE = "Standard Model particles: fermions and bosons overview";

type CreateOp = Extract<CompositeProposalOperation, { op: "create_entity" }>;
type RelationOp = Extract<
  CompositeProposalOperation,
  { op: "create_relation" }
>;

const create = (
  ref: string,
  title: string,
  extra: Partial<CreateOp> = {}
): CreateOp => ({
  op: "create_entity",
  ref,
  profileSlug: "note",
  title,
  ...extra,
});
const relation = (
  type: string,
  sourceRef: string,
  targetRef: string
): RelationOp => ({ op: "create_relation", type, sourceRef, targetRef });

/** What `deepStructureImportItems` gives for the two files. */
const graph = (): CompositeProposalOperation[] => [
  create("src0", "The standard model", { existingEntityId: NOTE }),
  create("e0", "Fermions and bosons of the Standard Model", {
    content: "Fermions are the matter particles.",
  }),
  create("e1", "Standard Model fermions particles overview", {
    content: "Each force has its own boson.",
  }),
  create("e2", "Bosons and fermions particles overview", {
    content: "The other two generations are unstable.",
  }),
  // A record linked to the second file's own note, drawn before that note.
  create("e3", "Higgs particle", { existingEntityId: HIGGS }),
  create("src1", "The higgs boson", { existingEntityId: HIGGS }),
  relation("derived_from", "e0", "src0"),
  relation("derived_from", "e1", "src0"),
  relation("derived_from", "e2", "src0"),
  relation("references", "src1", "e0"),
  relation("references", "src1", "e1"),
  relation("references", "src1", "e3"),
];

const stats = {
  entityCount: 6,
  relationCount: 6,
  duplicatesMerged: 0,
  linkedToExisting: 3,
  documentCount: 0,
  degradedToNote: 0,
  degradedByProfile: {},
  extractedDropped: { "section-copy": 0, "no-own-content": 0 },
  sectionCopiesRemoved: 0,
  kindCorrected: {},
  sourceDocCount: 2,
  itemsProcessed: 2,
  itemsFailed: 0,
  notStructured: [],
  emptySkipped: [],
  wikilinkLinksResolved: 0,
  wikilinkLinksUnresolved: 0,
  byType: { note: 6 },
  homesByWorkspace: {},
};

describe("drawn records that are one pod record make one row", () => {
  it.each(["analyze", "analyzeLarge"] as const)("%s", async (door) => {
    h.deep.mockReset().mockImplementation(async () => ({
      operations: graph(),
      stats: structuredClone(stats),
      structureMeta: null,
      recordSourceFileByRef: new Map(),
    }));
    h.matchedEdges.mockReset().mockResolvedValue({
      edges: [],
      drawnBefore: new Map([
        [NOTE, [{ id: OLD, kind: "note", title: OLD_TITLE, properties: {} }]],
      ]),
    });
    const out = await new ImportOrchestrator({
      workspaceId: WS,
      userId: "user-1",
      trpcCtx: {},
    })[door]({
      source: "obsidian",
      items: [
        { path: "Physic/The standard model.md", content: "Model body" },
        { path: "Physic/The higgs boson.md", content: "Higgs body" },
      ],
      aiStructure: true,
      previewOnly: true,
    });
    const rows = out.operations.filter(
      (o): o is CreateOp => o.op === "create_entity"
    );
    // One row per record, the file's note kept over a record linked to it.
    // By title: the chunked path renames refs.
    expect(rows.map((o) => [o.title, o.existingEntityId])).toEqual([
      ["The standard model", NOTE],
      [OLD_TITLE, OLD],
      ["The higgs boson", HIGGS],
    ]);
    // Every link points at the kept row, none twice, none onto itself.
    const titleOf = new Map(rows.map((o) => [o.ref, o.title]));
    expect(
      out.operations
        .filter((o): o is RelationOp => o.op === "create_relation")
        .map((o) => [
          o.type,
          titleOf.get(o.sourceRef),
          titleOf.get(o.targetRef),
        ])
    ).toEqual([["references", "The higgs boson", OLD_TITLE]]);
    expect(out.summary).toContain("linking 3 already in your pod");
    expect(out.quality?.counts.linkedExisting).toBe(3);
    expect(out.quality?.counts.byProfile.note).toBe(3);
    expect(
      (out.stats as { drawnBeforeLinked?: number }).drawnBeforeLinked
    ).toBe(1);
  });
});
