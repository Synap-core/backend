/**
 * What a folder becomes on import (decision 1ca54306).
 *
 * Before: every folder with a recognised name ("Projects", "Daily", …) was
 * proposed as a synthetic `note` (`isContainer`, "Imported container (…)"),
 * and on the default path it was an empty shell with no edge to its notes.
 * After: a folder is never an entity. Each note carries its folder path
 * (`folder`); a folder note (`<folder>.md`, `index.md`, the read-me file)
 * is the parent (`parent_of`) of the folder's other notes; the proposal data
 * lists every folder with its default handling for a later review screen.
 *
 * Driven through `ImportOrchestrator.analyze` / `analyzeLarge` with
 * `previewOnly` (no session, no proposal) on both paths: the deterministic
 * default and the AI path (its model seam stubbed to one note per item, the
 * shape `deepStructureImportItems` gives each item: `src<i>`).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import type { CorpusMapSummary } from "../import/corpus-map.js";

const h = vi.hoisted(() => ({
  deep: vi.fn(),
  resolveIS: vi.fn(),
  identityCandidates: vi.fn(),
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
  lookupImportIdentityCandidates: h.identityCandidates,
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
  resolveIntelligenceService: h.resolveIS,
}));

import { ImportOrchestrator } from "./import-orchestrator.js";
import { normalizeLinkTargetName } from "../import/import-items.js";

const WS = "11111111-1111-4111-8111-111111111111";
const orchestrator = () =>
  new ImportOrchestrator({ workspaceId: WS, userId: "user-1", trpcCtx: {} });

const vault = [
  { path: "Projects/WineSafe/todo.md", content: "Todo body" },
  { path: "Projects/WineSafe/WineSafe.md", content: "Hub body" },
  { path: "Projects/WineSafe/notes.md", content: "Notes body" },
  { path: "Projects/other.md", content: "Other body" },
];

type CreateOp = Extract<CompositeProposalOperation, { op: "create_entity" }>;
type RelationOp = Extract<
  CompositeProposalOperation,
  { op: "create_relation" }
>;

function creates(ops: CompositeProposalOperation[]): CreateOp[] {
  return ops.filter((o): o is CreateOp => o.op === "create_entity");
}
function parentOf(ops: CompositeProposalOperation[]): RelationOp[] {
  return ops.filter(
    (o): o is RelationOp => o.op === "create_relation" && o.type === "parent_of"
  );
}
function refOf(ops: CompositeProposalOperation[], title: string): string {
  const op = creates(ops).find((o) => o.title === title);
  if (!op?.ref) throw new Error(`no create op titled ${title}`);
  return op.ref;
}
function corpusMapOf(stats: unknown): CorpusMapSummary {
  return (stats as { corpusMap: CorpusMapSummary }).corpusMap;
}

/** The graph every folder import must propose, whatever the path. */
function expectFolderGraph(
  ops: CompositeProposalOperation[],
  corpusMap: CorpusMapSummary
) {
  // No entity for a folder: only the four notes, no container marker.
  expect(
    creates(ops)
      .map((o) => o.title)
      .sort()
  ).toEqual(["WineSafe", "notes", "other", "todo"]);
  for (const op of creates(ops)) {
    expect(op.properties?.isContainer).toBeUndefined();
    expect(op.properties?.corpusIntent).toBeUndefined();
  }
  // Every note carries its folder path.
  expect(
    Object.fromEntries(
      creates(ops).map((o) => [o.title ?? "", o.properties?.folder])
    )
  ).toEqual({
    WineSafe: "Projects/WineSafe",
    notes: "Projects/WineSafe",
    todo: "Projects/WineSafe",
    other: "Projects",
  });
  // The folder note parents the folder's other notes, and nothing else.
  const hub = refOf(ops, "WineSafe");
  expect(
    parentOf(ops)
      .map((r) => [r.sourceRef, r.targetRef])
      .sort()
  ).toEqual(
    [
      [hub, refOf(ops, "notes")],
      [hub, refOf(ops, "todo")],
    ].sort()
  );
  // Every folder with its default handling, for the review screen.
  expect(corpusMap.folderHandling).toEqual([
    { path: "Projects", items: 1, handling: "tag" },
    {
      path: "Projects/WineSafe",
      items: 3,
      handling: "folder-note",
      folderNoteRef: hub,
    },
  ]);
  expect(corpusMap.folders).toBe(2);
  expect(corpusMap.folderNotes).toBe(1);
}

beforeEach(() => {
  // The pod holds nobody these notes could be, unless a test says so.
  h.identityCandidates.mockReset().mockResolvedValue({
    podCandidates: new Map(),
    signalHits: new Map(),
  });
  h.resolveIS.mockReset().mockResolvedValue({ client: {} });
  h.deep
    .mockReset()
    .mockImplementation(
      async (
        items: Array<{ title: string; body: string; path: string[] }>
      ) => ({
        // One note per item, as `deepStructureImportItems` emits it.
        operations: items.map((it, i) => ({
          op: "create_entity",
          ref: `src${i}`,
          profileSlug: "note",
          title: it.title,
          content: it.body,
          properties: { folder: it.path.join("/") },
        })),
        stats: {
          entityCount: items.length,
          relationCount: 0,
          duplicatesMerged: 0,
          linkedToExisting: 0,
          documentCount: 0,
          degradedToNote: 0,
          degradedByProfile: {},
          extractedDropped: { "section-copy": 0, "no-own-content": 0 },
          sectionCopiesRemoved: 0,
          kindCorrected: {},
          sourceDocCount: items.length,
          itemsProcessed: items.length,
          itemsFailed: 0,
          notStructured: [],
          emptySkipped: [],
          wikilinkLinksResolved: 0,
          wikilinkLinksUnresolved: 0,
          byType: { note: items.length },
          homesByWorkspace: {},
        },
        structureMeta: null,
        recordSourceFileByRef: new Map(),
      })
    );
});

describe("a folder is path data, a folder note is the parent", () => {
  it("default path: no folder entity, folder on every note, folder note parents", async () => {
    const out = await orchestrator().analyze({
      source: "obsidian",
      items: vault,
      previewOnly: true,
    });
    expect(h.deep).not.toHaveBeenCalled();
    expectFolderGraph(out.operations, corpusMapOf(out.stats));
  });

  it("AI path: same graph from the structured notes", async () => {
    const out = await orchestrator().analyze({
      source: "obsidian",
      items: vault,
      aiStructure: true,
      previewOnly: true,
    });
    expect(h.deep).toHaveBeenCalledTimes(1);
    expect(out.mode).toBe("deep");
    expectFolderGraph(out.operations, corpusMapOf(out.stats));
  });

  it("chunked AI path: the folder note parents across chunks", async () => {
    const out = await orchestrator().analyzeLarge(
      {
        source: "obsidian",
        items: vault,
        aiStructure: true,
        previewOnly: true,
      },
      { analyzeChunkSize: 2 }
    );
    expect(h.deep).toHaveBeenCalledTimes(2);
    expectFolderGraph(out.operations, corpusMapOf(out.stats));
  });

  it("default path: a folder note linked by NAME to an older pod note parents nothing", async () => {
    // An older import's "WineSafe" note: the identity step links this vault's
    // WineSafe.md to it on the name alone. Parenting the folder from it would
    // hang this folder's notes under an unrelated entity.
    const older = {
      id: "22222222-2222-4222-8222-222222222222",
      type: "note",
      title: "WineSafe",
      properties: {},
    };
    h.identityCandidates.mockResolvedValue({
      podCandidates: new Map([
        [`note|${normalizeLinkTargetName("WineSafe")}`, [older]],
      ]),
      signalHits: new Map(),
    });
    const out = await orchestrator().analyze({
      source: "obsidian",
      items: vault,
      previewOnly: true,
    });
    const hub = creates(out.operations).find((o) => o.title === "WineSafe");
    expect(hub?.existingEntityId).toBe(older.id);
    expect(parentOf(out.operations)).toEqual([]);
    expect(
      corpusMapOf(out.stats).folderHandling.find(
        (f) => f.path === "Projects/WineSafe"
      )
    ).toEqual({ path: "Projects/WineSafe", items: 3, handling: "tag" });
    expect(corpusMapOf(out.stats).folderNotes).toBe(0);
  });
});
