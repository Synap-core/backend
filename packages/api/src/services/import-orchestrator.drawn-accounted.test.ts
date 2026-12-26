/**
 * Round 29: every record the AI drew out of a note ends made, merged into
 * another record of the run, or listed in the quality report's folded
 * records with its file and reason. A record that only repeated an older copy
 * of its note was a bare title in the "folded-into-note" finding; it is now
 * listed with its file, and the report counts drawn = made + merged + listed.
 * Real shape (round 28): a physics note read again, one of its records only
 * repeating an older copy of it.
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
/** The pod's note of the file. */
const NOTE = "22222222-2222-4222-8222-222222222222";
/** An earlier import's record: the whole note under one record's name. */
const OLD = "44444444-4444-4444-8444-444444444444";

const NOTE_TEXT = [
  "# Rings",
  "The inner ring is stable and holds most of the matter we know.",
  "The two outer rings are unstable and quickly turn into the inner one.",
].join("\n");
const OLDER_COPY = "Two outer rings are unstable";

type CreateOp = Extract<CompositeProposalOperation, { op: "create_entity" }>;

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

/** What `deepStructureImportItems` gives for the file. */
const graph = (): CompositeProposalOperation[] => [
  create("src0", "The rings", { existingEntityId: NOTE, content: NOTE_TEXT }),
  create("e0", OLDER_COPY, {
    content:
      "The two outer rings are unstable and quickly turn into the inner one.",
  }),
  create("e1", "The core holds most matter", {
    content: "The inner ring is stable and holds most of the matter we know.",
  }),
  {
    op: "create_relation",
    type: "derived_from",
    sourceRef: "e0",
    targetRef: "src0",
  },
  {
    op: "create_relation",
    type: "derived_from",
    sourceRef: "e1",
    targetRef: "src0",
  },
];

/** Three drawn: two given rows, one merged into a record of the run. */
const stats = (extractedDrawn: number) => ({
  entityCount: 3,
  relationCount: 2,
  duplicatesMerged: 1,
  linkedToExisting: 1,
  documentCount: 0,
  degradedToNote: 0,
  degradedByProfile: {},
  extractedDropped: {
    "section-copy": 0,
    "no-own-content": 0,
    "over-note-cap": 0,
    "restates-note": 0,
    "section-limit": 0,
  },
  extractedFolded: [],
  extractedDrawn,
  sectionCopiesRemoved: 0,
  kindCorrected: {},
  changedBy: {},
  sourceDocCount: 1,
  itemsProcessed: 1,
  itemsFailed: 0,
  notStructured: [],
  emptySkipped: [],
  wikilinkLinksResolved: 0,
  wikilinkLinksUnresolved: 0,
  byType: { note: 3 },
  homesByWorkspace: {},
});

const analyze = async (
  door: "analyze" | "analyzeLarge",
  extractedDrawn: number
) => {
  h.deep.mockReset().mockImplementation(async () => ({
    operations: graph(),
    stats: stats(extractedDrawn),
    structureMeta: null,
    recordSourceFileByRef: new Map(),
    drawnRecordRefs: new Set(["e0", "e1"]),
  }));
  h.matchedEdges.mockReset().mockResolvedValue({
    edges: [],
    drawnBefore: new Map([
      [
        NOTE,
        [
          {
            id: OLD,
            kind: "note",
            title: OLDER_COPY,
            properties: {},
            body: { content: NOTE_TEXT },
          },
        ],
      ],
    ]),
  });
  return new ImportOrchestrator({
    workspaceId: WS,
    userId: "user-1",
    trpcCtx: {},
  })[door]({
    source: "obsidian",
    items: [{ path: "Physic/The rings.md", content: NOTE_TEXT }],
    aiStructure: true,
    previewOnly: true,
  });
};

describe("a record folded as an older copy of its note is listed with its file", () => {
  it.each(["analyze", "analyzeLarge"] as const)("%s", async (door) => {
    const out = await analyze(door, 3);
    // Folded, not made: the other record is.
    expect(
      out.operations.flatMap((o) =>
        o.op === "create_entity" && !o.existingEntityId ? [o.title] : []
      )
    ).toEqual(["The core holds most matter"]);
    expect(out.quality?.foldedRecords).toEqual([
      {
        title: OLDER_COPY,
        file: "Physic/The rings.md",
        reason: "it only repeats an older copy of the note",
      },
    ]);
    // Drawn 3 = made 1 + merged 1 + listed 1.
    expect(out.quality?.counts).toMatchObject({
      drawn: 3,
      drawnMade: 1,
      drawnMerged: 1,
      drawnFolded: 1,
    });
    expect(out.quality?.findings.map((f) => f.id)).not.toContain(
      "drawn-unaccounted"
    );
  });
});

describe("a drawn record that ends nowhere is said", () => {
  it.each(["analyze", "analyzeLarge"] as const)("%s", async (door) => {
    // The model drew one more than the run made, merged or listed.
    const out = await analyze(door, 4);
    const finding = out.quality?.findings.find(
      (f) => f.id === "drawn-unaccounted"
    );
    expect(finding?.severity).toBe("warn");
    expect(finding?.metric).toBe(1);
  });
});
