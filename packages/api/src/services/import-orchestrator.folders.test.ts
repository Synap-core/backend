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
  readChanged: vi.fn(),
}));

// The bodies of pod records linked by name (read only for a record with no
// stored hash): none unless a test says so.
vi.mock("./import/import-source-links.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readChangedEntities: h.readChanged,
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
import { importContentHash } from "../import/import-stable-identity.js";
import {
  assembleStructureContext,
  composeStructureContext,
  STRUCTURE_INSTRUCTIONS_BUDGET,
} from "@synap/database";
import { EXCERPT_INSTRUCTION } from "../import/extracted-records.js";

const WS = "11111111-1111-4111-8111-111111111111";
const orchestrator = () =>
  new ImportOrchestrator({ workspaceId: WS, userId: "user-1", trpcCtx: {} });

const vault = [
  { path: "Projects/TrailMate/todo.md", content: "Todo body" },
  { path: "Projects/TrailMate/TrailMate.md", content: "Hub body" },
  { path: "Projects/TrailMate/notes.md", content: "Notes body" },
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
  ).toEqual(["TrailMate", "notes", "other", "todo"]);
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
    TrailMate: "Projects/TrailMate",
    notes: "Projects/TrailMate",
    todo: "Projects/TrailMate",
    other: "Projects",
  });
  // The folder note parents the folder's other notes, and nothing else.
  const hub = refOf(ops, "TrailMate");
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
      path: "Projects/TrailMate",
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
  h.readChanged.mockReset().mockResolvedValue(new Map());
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

describe("the title counts only what approving as filed would create", () => {
  it.each(["analyze", "analyzeLarge"] as const)(
    "%s: a view filed unticked is not counted",
    async (door) => {
      // Dated notes: the calendar of them is proposed unticked.
      const answer = h.deep.getMockImplementation()!;
      h.deep.mockImplementationOnce(async (...args) => {
        const out = await answer(...args);
        for (const op of out.operations)
          op.properties = { ...op.properties, date: "2026-03-01" };
        return out;
      });
      const out = await orchestrator()[door]({
        source: "obsidian",
        items: vault,
        aiStructure: true,
        previewOnly: true,
      });
      // Both lists are still in the plan: the project's (ticked) and the
      // calendar (unticked).
      expect(out.operations.filter((o) => o.op === "create_view")).toHaveLength(
        2
      );
      expect(out.summary).toContain("1 project");
      expect(out.summary).toContain("1 view");
      expect(out.summary).not.toContain("2 views");
    }
  );
});

describe("the excerpt ask is assembled inside the IS budget", () => {
  it.each(["analyze", "analyzeLarge"] as const)(
    "%s: a stored guideline that fills the budget gives way to the ask",
    async (door) => {
      // The real composer, over one stored guideline of the whole budget.
      vi.mocked(assembleStructureContext).mockImplementationOnce(
        async (input) => ({
          ...composeStructureContext({
            guidelines: [
              {
                id: "g1",
                version: 1,
                text: "g".repeat(STRUCTURE_INSTRUCTIONS_BUDGET),
                scopeKind: "default",
                scopeRef: null,
              } as never,
            ],
            instructions: input.instructions,
          }),
          guidelineStatus: "ok",
        })
      );
      await orchestrator()[door]({
        source: "obsidian",
        items: vault,
        aiStructure: true,
        previewOnly: true,
      });
      const sent = (h.deep.mock.calls[0]![2] as { instructions?: string })
        .instructions!;
      expect(sent).toContain(EXCERPT_INSTRUCTION);
      expect(sent.length).toBeLessThanOrEqual(STRUCTURE_INSTRUCTIONS_BUDGET);
    }
  );
});

describe("a record the pod already held is mentioned by the note, not drawn from it", () => {
  it.each(["analyze", "analyzeLarge"] as const)("%s", async (door) => {
    // The live run: "Veloce" linked to a company older than the note.
    const answer = h.deep.getMockImplementation()!;
    h.deep.mockImplementationOnce(async (...args) => {
      const out = await answer(...args);
      out.operations.push(
        {
          op: "create_entity",
          ref: "e0",
          profileSlug: "company",
          title: "Veloce",
          existingEntityId: "bf2676ea-f05e-4349-80db-c0ba344e323d",
        },
        {
          op: "create_relation",
          type: "derived_from",
          sourceRef: "e0",
          targetRef: "src0",
        }
      );
      return out;
    });
    const out = await orchestrator()[door]({
      source: "obsidian",
      items: vault,
      aiStructure: true,
      previewOnly: true,
    });
    const record = creates(out.operations).find((o) => o.title === "Veloce")!;
    const links = out.operations.filter(
      (o): o is RelationOp =>
        o.op === "create_relation" &&
        (o.sourceRef === record.ref || o.targetRef === record.ref)
    );
    expect(links.map((l) => [l.type, l.targetRef])).toEqual([
      ["mentions", record.ref],
    ]);
  });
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

  it("a folder note named like its folder, linked by NAME to the pod's record of that name, stays the folder's note", async () => {
    // Finding 8f4a7a2c (real vault, proposal de0ca41c): Lantern/Lantern.md
    // and Slow streets movement/Slow streets movement.md matched records the
    // pod already held by name; refused as folder notes, their folders lost
    // their confirmation (one was not proposed, one folded into its parent).
    const older = {
      id: "22222222-2222-4222-8222-222222222222",
      type: "note",
      title: "TrailMate",
      properties: {},
    };
    h.identityCandidates.mockResolvedValue({
      podCandidates: new Map([
        [`note|${normalizeLinkTargetName("TrailMate")}`, [older]],
      ]),
      signalHits: new Map(),
    });
    for (const out of [
      await orchestrator().analyze({
        source: "obsidian",
        items: vault,
        previewOnly: true,
      }),
      await orchestrator().analyzeLarge(
        {
          source: "obsidian",
          items: vault,
          aiStructure: true,
          previewOnly: true,
        },
        { analyzeChunkSize: 2 }
      ),
    ]) {
      const hub = creates(out.operations).find((o) => o.title === "TrailMate");
      expect(hub?.existingEntityId).toBe(older.id);
      expect(
        parentOf(out.operations)
          .map((r) => [r.sourceRef, r.targetRef])
          .sort()
      ).toEqual(
        [
          [hub!.ref, refOf(out.operations, "notes")],
          [hub!.ref, refOf(out.operations, "todo")],
        ].sort()
      );
      expect(
        corpusMapOf(out.stats).folderHandling.find(
          (f) => f.path === "Projects/TrailMate"
        )
      ).toEqual({
        path: "Projects/TrailMate",
        items: 3,
        handling: "folder-note",
        folderNoteRef: hub!.ref,
      });
    }
  });

  const indexVault = [
    { path: "Projects/TrailMate/index.md", content: "Hub body" },
    { path: "Projects/TrailMate/notes.md", content: "Notes body" },
    { path: "Projects/TrailMate/todo.md", content: "Todo body" },
  ];
  const olderIndex = (properties: Record<string, unknown>) => ({
    id: "33333333-3333-4333-8333-333333333333",
    type: "note",
    title: "index",
    properties,
  });

  it("an index note linked by NAME alone to an older pod note parents nothing", async () => {
    // Another folder's "index" in the pod is unrelated: this folder's notes
    // would hang under it. The folder stays `tag`.
    h.identityCandidates.mockResolvedValue({
      podCandidates: new Map([
        [`note|${normalizeLinkTargetName("index")}`, [olderIndex({})]],
      ]),
      signalHits: new Map(),
    });
    const out = await orchestrator().analyze({
      source: "obsidian",
      items: indexVault,
      previewOnly: true,
    });
    const hub = creates(out.operations).find((o) => o.title === "index");
    expect(hub?.existingEntityId).toBe(olderIndex({}).id);
    expect(parentOf(out.operations)).toEqual([]);
    expect(corpusMapOf(out.stats).folderNotes).toBe(0);
  });

  it("an index note linked to the pod record of the SAME file stays the folder's note", async () => {
    // A vault moved or copied elsewhere: the pod record was imported from
    // this very file (its `sourcePath`).
    h.identityCandidates.mockResolvedValue({
      podCandidates: new Map([
        [
          `note|${normalizeLinkTargetName("index")}`,
          [olderIndex({ sourcePath: "Projects/TrailMate/index.md" })],
        ],
      ]),
      signalHits: new Map(),
    });
    const out = await orchestrator().analyze({
      source: "obsidian",
      items: indexVault,
      previewOnly: true,
    });
    const hub = creates(out.operations).find((o) => o.title === "index");
    expect(hub?.existingEntityId).toBe(olderIndex({}).id);
    expect(parentOf(out.operations)).toHaveLength(2);
    expect(corpusMapOf(out.stats).folderNotes).toBe(1);
  });
});

describe("lost bodies: only a body the pod does not hold (finding 2a73c037)", () => {
  type Integrity = { lostBodies: string[]; proposedUpdates?: string[] };
  type UpdateOp = Extract<CompositeProposalOperation, { op: "update_entity" }>;
  // The text update of a name-matched record (`<ref>~text`), never the fill
  // of its empty fields (`<ref>-fill`) a name link always files.
  const updatesOf = (ops: CompositeProposalOperation[]): UpdateOp[] =>
    ops.filter(
      (o): o is UpdateOp => o.op === "update_entity" && o.ref.endsWith("~text")
    );
  const integrityOf = (stats: unknown): Integrity =>
    (stats as { integrity: Integrity }).integrity;
  const hub = vault[1]!;
  const linkedTo = (properties: Record<string, unknown>) => {
    const older = {
      id: "44444444-4444-4444-8444-444444444444",
      type: "note",
      title: "TrailMate",
      properties,
    };
    h.identityCandidates.mockResolvedValue({
      podCandidates: new Map([
        [`note|${normalizeLinkTargetName("TrailMate")}`, [older]],
      ]),
      signalHits: new Map(),
    });
    return older;
  };
  const run = async (large: boolean) =>
    large
      ? orchestrator().analyzeLarge(
          {
            source: "obsidian",
            items: vault,
            aiStructure: true,
            previewOnly: true,
          },
          { analyzeChunkSize: 2 }
        )
      : orchestrator().analyze({
          source: "obsidian",
          items: vault,
          previewOnly: true,
        });

  for (const large of [false, true]) {
    const path = large ? "chunked AI path" : "default path";

    it(`${path}: the pod copy of the same path and hash loses nothing`, async () => {
      // A re-import of a moved folder (proposal 3e1c8eff): same sourcePath,
      // same contentHash on the pod record.
      linkedTo({
        sourcePath: hub.path,
        contentHash: importContentHash(hub.content),
      });
      const out = await run(large);
      expect(integrityOf(out.stats).lostBodies).toEqual([]);
      // No body read: the hash decides.
      expect(h.readChanged).not.toHaveBeenCalled();
    });

    it(`${path}: a pod copy with another hash it cannot read stays a lost body`, async () => {
      linkedTo({ contentHash: importContentHash("an older text") });
      const out = await run(large);
      expect(integrityOf(out.stats).lostBodies).toEqual([hub.path]);
      expect(updatesOf(out.operations)).toEqual([]);
    });

    it(`${path}: a pod copy with other text gets the file's text as an update, unticked (finding 58fee15d)`, async () => {
      const older = linkedTo({ contentHash: importContentHash("older") });
      h.readChanged.mockResolvedValue(
        new Map([
          [
            older.id,
            {
              title: "TrailMate",
              properties: { contentHash: importContentHash("older") },
              body: { documentId: "d1", revision: 7, content: "A summary" },
            },
          ],
        ])
      );
      const out = await run(large);
      const integrity = integrityOf(out.stats);
      // Not lost: proposed, the reviewer decides.
      expect(integrity.lostBodies).toEqual([]);
      expect(integrity.proposedUpdates).toEqual([hub.path]);
      // The record's body document gets a new version, compare-and-set on
      // the revision read now; the record stays linked, never twinned.
      const [update] = updatesOf(out.operations);
      expect(update?.entityId).toBe(older.id);
      expect(update?.patch.body).toEqual({
        content: expect.stringContaining("Hub body"),
        baseRevision: 7,
      });
      expect(
        creates(out.operations).find((o) => o.title === "TrailMate")
          ?.existingEntityId
      ).toBe(older.id);
      const quality = out.quality as {
        counts: { lostBodies?: number; proposedUpdates?: number };
        findings: Array<{ id: string; severity: string }>;
      };
      expect(quality.counts.lostBodies).toBe(0);
      expect(quality.counts.proposedUpdates).toBe(1);
      expect(quality.findings.find((f) => f.id === "lost-bodies")).toBe(
        undefined
      );
    });

    it(`${path}: a pod copy with no hash is compared by its body`, async () => {
      const older = linkedTo({});
      h.readChanged.mockResolvedValue(
        new Map([
          [
            older.id,
            {
              title: "TrailMate",
              properties: {},
              body: { documentId: "d1", revision: 1, content: "Hub body\n" },
            },
          ],
        ])
      );
      expect(integrityOf((await run(large)).stats).lostBodies).toEqual([]);
      h.readChanged.mockResolvedValue(
        new Map([
          [
            older.id,
            {
              title: "TrailMate",
              properties: {},
              body: { documentId: "d1", revision: 1, content: "A summary" },
            },
          ],
        ])
      );
      const out = await run(large);
      expect(integrityOf(out.stats).lostBodies).toEqual([]);
      expect(integrityOf(out.stats).proposedUpdates).toEqual([hub.path]);
      expect(updatesOf(out.operations)).toHaveLength(1);
    });
  }
});
