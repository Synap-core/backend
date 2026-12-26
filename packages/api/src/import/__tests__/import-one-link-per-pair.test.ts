/**
 * One referring link per pair of records (`oneLinkPerPair`). Real shape (round
 * 27): a note links another with a wikilink inside a heading, the pod already
 * holds that `references` link, and a record drawn from the same section, linked
 * to the other note, came back as a `mentions` beside it.
 *
 * The import is driven through `ImportOrchestrator.analyze` / `analyzeLarge`
 * with `previewOnly`; only the model and the pod reads are stubbed.
 */

import { describe, it, expect, vi } from "vitest";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";

const h = vi.hoisted(() => ({
  deep: vi.fn(),
  matchedEdges: vi.fn(),
}));

vi.mock(
  "../../services/import/import-source-links.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    readChangedEntities: async () => new Map(),
    readMatchedRecordEdges: h.matchedEdges,
  })
);
vi.mock("../../services/import/vault-structure-context.js", () => ({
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
vi.mock("../../services/import/structuring.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  lookupImportIdentityCandidates: async () => ({
    podCandidates: new Map(),
    signalHits: new Map(),
  }),
  resolveProfileHints: vi.fn(async () => ({
    availableProfiles: [],
    validSlugs: new Set(["note", "knowledge"]),
    availableWorkspaces: [],
  })),
  buildCsvTablePlan: vi.fn(async () => null),
}));
vi.mock("../import-deep.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  deepStructureImportItems: h.deep,
  makeGraphResolver: () => async () => null,
}));
vi.mock("../import-ai.js", () => ({
  aiEnrichImportItems: vi.fn(async () => ({ aiTyped: 0 })),
}));
vi.mock("../../utils/intelligence-routing.js", () => ({
  resolveIntelligenceService: async () => ({ client: {} }),
}));

import { ImportOrchestrator } from "../../services/import-orchestrator.js";
import { obsidianNoteToImportItem } from "../import-adapters.js";
import { oneLinkPerPair } from "../import-stable-identity.js";
import {
  planVaultStructure,
  type VaultStructureInput,
} from "../vault-structure.js";
import { buildCorpusMap, planFolderHandling } from "../corpus-map.js";

const WS = "11111111-1111-4111-8111-111111111111";
const MODEL = "22222222-2222-4222-8222-222222222222";
const BOSON = "33333333-3333-4333-8333-333333333333";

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

const stats = {
  entityCount: 3,
  relationCount: 2,
  duplicatesMerged: 0,
  linkedToExisting: 2,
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
  wikilinkLinksResolved: 1,
  wikilinkLinksUnresolved: 0,
  byType: { note: 2 },
  homesByWorkspace: {},
};

async function preview(
  door: "analyze" | "analyzeLarge",
  operations: CompositeProposalOperation[],
  edges: Array<{
    type: string;
    sourceEntityId: string;
    targetEntityId: string;
  }>
) {
  h.deep.mockReset().mockImplementation(async () => ({
    operations: structuredClone(operations),
    stats: structuredClone(stats),
    structureMeta: null,
    recordSourceFileByRef: new Map(),
  }));
  h.matchedEdges.mockReset().mockResolvedValue({
    edges,
    // The pod's `references` edge also reads as "drawn before" from the note.
    drawnBefore: new Map([
      [
        MODEL,
        [
          {
            id: BOSON,
            kind: "note",
            title: "The higgs boson",
            properties: {},
          },
        ],
      ],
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
      { path: "Physic/The higgs boson.md", content: "Boson body" },
    ],
    aiStructure: true,
    previewOnly: true,
  });
  const titleOf = new Map(
    out.operations.flatMap((o) =>
      o.op === "create_entity" ? [[o.ref, o.title] as const] : []
    )
  );
  return {
    links: out.operations
      .filter((o): o is RelationOp => o.op === "create_relation")
      .map((o) => [o.type, titleOf.get(o.sourceRef), titleOf.get(o.targetRef)]),
    skipped: (out.stats as { existingEdgesSkipped?: number })
      .existingEdgesSkipped,
  };
}

describe.each(["analyze", "analyzeLarge"] as const)(
  "one referring link per pair: %s",
  (door) => {
    it("files no mentions beside a references the pod holds", async () => {
      const out = await preview(
        door,
        [
          create("src0", "The standard model", { existingEntityId: MODEL }),
          create("src1", "The higgs boson", { existingEntityId: BOSON }),
          create("e0", "The higgs boson", {
            profileSlug: "knowledge",
            content: "It gives an element its mass.",
          }),
          relation("derived_from", "e0", "src0"),
          relation("references", "src0", "src1"),
        ],
        [{ type: "references", sourceEntityId: MODEL, targetEntityId: BOSON }]
      );
      expect(out.links).toEqual([]);
      expect(out.skipped).toBe(2);
    });

    it("keeps one of two notes that link each other", async () => {
      const out = await preview(
        door,
        [
          create("src0", "The standard model"),
          create("src1", "The higgs boson"),
          relation("references", "src0", "src1"),
          relation("references", "src1", "src0"),
        ],
        []
      );
      expect(out.links).toEqual([
        ["references", "The standard model", "The higgs boson"],
      ]);
    });
  }
);

describe("oneLinkPerPair", () => {
  const rows = [
    create("a", "A", { existingEntityId: MODEL }),
    create("b", "B", { existingEntityId: BOSON }),
    create("c", "C"),
    create("d", "D"),
  ];
  const links = (ops: CompositeProposalOperation[]) =>
    ops.filter((o): o is RelationOp => o.op === "create_relation");

  it("keeps the stronger link of the run, whichever comes first", () => {
    const out = oneLinkPerPair([
      ...rows,
      relation("mentions", "c", "d"),
      relation("references", "d", "c"),
    ]);
    expect(links(out.operations)).toEqual([relation("references", "d", "c")]);
    expect(out.existingEdgesSkipped).toBe(0);
  });

  it("files a references where the pod only mentions", () => {
    const out = oneLinkPerPair(
      [...rows, relation("references", "a", "b")],
      [{ type: "mentions", sourceEntityId: BOSON, targetEntityId: MODEL }]
    );
    expect(links(out.operations)).toEqual([relation("references", "a", "b")]);
    expect(out.existingEdgesSkipped).toBe(0);
  });

  it("neither swallows a structural link nor is swallowed by one", () => {
    const ops = [
      ...rows,
      relation("parent_of", "c", "d"),
      relation("derived_from", "d", "c"),
      relation("references", "c", "d"),
      relation("parent_of", "a", "b"),
      relation("mentions", "a", "b"),
    ];
    const out = oneLinkPerPair(ops, [
      { type: "derived_from", sourceEntityId: MODEL, targetEntityId: BOSON },
    ]);
    expect(out.operations).toEqual(ops);
  });
});

describe("a wikilink inside a heading", () => {
  it("is a wikilink of the note", () => {
    const item = obsidianNoteToImportItem(
      "Physic/The standard model.md",
      "Matter and forces.\n\n## [[The higgs boson]]\n"
    );
    expect(item.links).toEqual([{ targetName: "The higgs boson" }]);
  });
});

describe("a note titled like a project the hub already links", () => {
  it("gets no mentions back to the hub", () => {
    const notes = [
      { path: ["Projects", "WineSafe"], title: "WineSafe" },
      { path: ["Projects", "WineSafe"], title: "Pitch" },
      { path: ["Projects", "WineSafe"], title: "Pricing" },
      { path: ["Other"], title: "WineSafe" },
    ];
    const items = notes.map((n) => ({
      ...n,
      metadata: n === notes[0] ? { type: "project" } : {},
      sourceFile: [...n.path, `${n.title}.md`].join("/"),
    }));
    const corpusMap = buildCorpusMap(
      items.map((it) => ({ pathSegments: it.path, title: it.title }))
    );
    const input: VaultStructureInput = {
      items,
      refOfItem: (i) => `src${i}`,
      operations: [
        ...notes.map((n, i) =>
          create(`src${i}`, n.title, {
            properties: { folder: n.path.join("/") },
          })
        ),
        relation("references", "src0", "src3"),
      ],
      corpusMap,
      folderHandling: planFolderHandling(items, corpusMap, (i) => `src${i}`)
        .corpusMap.folderHandling,
      workspaceId: WS,
      existingProjects: [],
      heldViewKeys: new Set(),
      kindPlural: (slug) => `${slug}s`,
    };
    const plan = planVaultStructure(input);
    // The outside note did join the project: the hub link was up for filing.
    expect(
      plan.structure.projects.find((p) => p.name === "WineSafe")?.notes
    ).toBe(4);
    expect(
      plan.operations.filter((o) => o.op === "create_relation")
    ).not.toContainEqual(relation("mentions", "src3", "src0"));
  });
});
