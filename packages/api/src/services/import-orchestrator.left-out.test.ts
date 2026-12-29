/**
 * A passage an import left out is filed as an item of its proposal that starts
 * out dropped (founder, 29 Dec 2026): a note holding the passage, linked to
 * the note of its file, filed off as `not_confirmed`. Nothing the run says
 * about itself counts it.
 *
 * Driven through `ImportOrchestrator.analyze` / `analyzeLarge` to the data
 * handed to the proposal door; the model, the pod reads and the door are
 * stubbed. Invented text only.
 */

import { describe, it, expect, vi } from "vitest";
import {
  countRejectedDispositions,
  type CompositeProposalOperation,
} from "@synap-core/types/proposals";

const h = vi.hoisted(() => ({
  deep: vi.fn(),
  propose: vi.fn(),
}));

vi.mock("./import/import-source-links.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readChangedEntities: async () => new Map(),
  readMatchedRecordEdges: async () => ({ edges: [], drawnBefore: new Map() }),
}));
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
  findPriorImportGraphProposal: vi.fn(async () => null),
}));
vi.mock("./import/session.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveImportSession: vi.fn(async () => ({
    sessionId: "33333333-3333-4333-8333-333333333333",
    sessionSource: "provided",
    requestedSessionIgnored: false,
  })),
}));
vi.mock("./import/run-stage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  moveImportRunStage: vi.fn(async () => {}),
}));
vi.mock("./intake/record-import-intake.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordImportIntake: vi.fn(async () => ({
    sourceDocumentIds: ["doc-rye"],
    sourceDocumentIdByPath: { "Baking/Rye.md": "doc-rye" },
  })),
}));
vi.mock("../utils/event-backed-proposal.js", () => ({
  createEventBackedProposal: h.propose,
}));
vi.mock("../import/import-deep.js", async (importOriginal) => ({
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
import { accountImportItems } from "./import/run-commit.js";

const WS = "11111111-1111-4111-8111-111111111111";
const FILE = "Baking/Rye.md";
/** Longer than the review shows: the note must hold all of it. */
const PASSAGE = `Thanks to the neighbours for the flour. ${"See you at the oven. ".repeat(40)}`;
const NOTE_TEXT = `# Rye\nThe rye dough rests overnight.\n\n${PASSAGE}`;

type CreateOp = Extract<CompositeProposalOperation, { op: "create_entity" }>;

const graph = (): CompositeProposalOperation[] => [
  { op: "create_entity", ref: "src0", profileSlug: "note", title: "Rye" },
  {
    op: "create_entity",
    ref: "e0",
    profileSlug: "note",
    title: "The dough rests",
    content: "The rye dough rests overnight.",
  },
  {
    op: "create_relation",
    type: "derived_from",
    sourceRef: "e0",
    targetRef: "src0",
  },
];

const stats = (withText: boolean) => ({
  entityCount: 2,
  relationCount: 1,
  duplicatesMerged: 0,
  linkedToExisting: 0,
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
  extractedFolded: [
    {
      title: "Thanks to the neighbours",
      file: FILE,
      reason: "skipped",
      skipReason: "a greeting",
      unit: 2,
      ...(withText ? { text: PASSAGE } : {}),
    },
  ],
  extractedDrawn: 2,
  units: { units: 2, skipped: 1, joined: 0 },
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
  byType: { note: 2 },
  homesByWorkspace: {},
});

type Filed = {
  summary: string;
  data: {
    operations: CompositeProposalOperation[];
    dispositions?: Record<string, { status: string; reasonCode?: string }>;
    quality: {
      counts: Record<string, unknown>;
      foldedRecords: Array<{ ref?: string }>;
    };
  };
};

async function filed(
  door: "analyze" | "analyzeLarge",
  withText = true
): Promise<Filed> {
  h.deep.mockReset().mockImplementation(async () => ({
    operations: graph(),
    stats: stats(withText),
    structureMeta: null,
    recordSourceFileByRef: new Map([["e0", FILE]]),
    drawnRecordRefs: new Set(["e0"]),
  }));
  h.propose.mockReset().mockResolvedValue({
    proposal: { id: "55555555-5555-4555-8555-555555555555" },
  });
  await new ImportOrchestrator({
    workspaceId: WS,
    userId: "user-1",
    trpcCtx: {},
  })[door]({
    source: "obsidian",
    items: [{ path: FILE, content: NOTE_TEXT }],
    aiStructure: true,
    engine: "units",
  });
  expect(h.propose).toHaveBeenCalledTimes(1);
  return h.propose.mock.calls[0]![0] as Filed;
}

const leftOutOps = (f: Filed) =>
  f.data.operations.filter(
    (o): o is CreateOp =>
      o.op === "create_entity" && !!o.ref?.startsWith("left-")
  );

describe.each(["analyze", "analyzeLarge"] as const)(
  "a left-out passage is filed dropped (%s)",
  (door) => {
    it("is a note holding its whole text, linked to its note", async () => {
      const out = await filed(door);
      const [item, ...others] = leftOutOps(out);
      expect(others).toEqual([]);
      expect(item).toMatchObject({
        profileSlug: "note",
        title: "Thanks to the neighbours",
        content: PASSAGE,
        bodyAsDocument: true,
      });
      expect(JSON.stringify(item!.properties)).toContain("doc-rye");
      const ref = item!.ref!;
      expect(out.data.dispositions?.[ref]).toMatchObject({
        status: "reject",
        reasonCode: "not_confirmed",
      });
      expect(out.data.quality.foldedRecords[0]!.ref).toBe(ref);
      const link = out.data.operations.find(
        (o) => o.op === "create_relation" && o.sourceRef === ref
      );
      expect(link).toMatchObject({ type: "derived_from" });
      // The note of its file, under whatever ref the run gave it.
      expect(
        out.data.operations.some(
          (o) =>
            o.op === "create_entity" &&
            o.title === "Rye" &&
            link?.op === "create_relation" &&
            o.ref === link.targetRef
        )
      ).toBe(true);
    });

    it("changes no count, title or denial", async () => {
      const without = await filed(door, false);
      const out = await filed(door);
      expect(out.summary).toBe(without.summary);
      expect(out.data.quality.counts).toEqual(without.data.quality.counts);
      expect(countRejectedDispositions(out.data)).toBe(0);
      const account = (f: Filed) =>
        accountImportItems({
          operations: f.data.operations,
          materialized: null,
          dispositions: f.data.dispositions,
          quality: f.data.quality,
        });
      expect(account(out)).toEqual(account(without));
      // Filed off for another reason (an unticked vault item): still an item,
      // skipped in review, as before.
      expect(
        accountImportItems({
          operations: out.data.operations,
          materialized: null,
          dispositions: out.data.dispositions,
        }).skipped
      ).toBe(account(out).skipped + 1);
    });

    it("without its text, the passage is only listed", async () => {
      const out = await filed(door, false);
      expect(leftOutOps(out)).toEqual([]);
      expect(out.data.quality.foldedRecords[0]!.ref).toBeUndefined();
    });
  }
);

it("the same passage gets the same ref, run after run", async () => {
  const first = leftOutOps(await filed("analyze"))[0]!.ref;
  expect(first).toBeDefined();
  expect(leftOutOps(await filed("analyzeLarge"))[0]!.ref).toBe(first);
});
