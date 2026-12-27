/**
 * Links made by rule between records of one import (`namedRecordLinks`, round
 * 32; founder, 27 Dec 2026): a record whose passage of its note names another
 * record of the run `mentions` it. Links the AI proposes stay dropped
 * (decision 7bb56f4d).
 *
 * Real shape, in neutral words: a meeting note lists the organisations met,
 * one per line with what they do, then a decision whose passage names two of
 * them and a product drawn from the same note. One organisation is already a
 * pod record. Another record's passage names its own note's title, and a
 * record titled with one plain word sits in that same decision's passage.
 *
 * The pure rule first, then the import driven through
 * `ImportOrchestrator.analyze` / `analyzeLarge` with `previewOnly` (only the
 * model and the pod reads are stubbed), then the quality report.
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
    validSlugs: new Set(["note", "company", "product", "decision", "idea"]),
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
import {
  NAMED_RECORD_LINKS_MAX,
  namedRecordLinks,
} from "../extracted-records.js";
import { buildImportQualityReport } from "../quality-report.js";

const WS = "11111111-1111-4111-8111-111111111111";
/** The pod record of the organisation met before. */
const HARBOR = "44444444-4444-4444-8444-444444444444";
/** The pod's copy of the meeting note, on a re-import. */
const NOTE = "55555555-5555-4555-8555-555555555555";
/** A pod record the decision's row is linked to. */
const DECIDED = "66666666-6666-4666-8666-666666666666";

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

/** The decision's passage, as written in the note. */
const DECISION_PASSAGE =
  "Decision: Bluefield Labs pilots the Lantern Sync Engine\nwith Harbor Tools next month, once the pilot budget is signed.";

/**
 * The meeting note as written: a heading-less list of the organisations met,
 * each with what it does on the line under it, blank lines between, then a
 * heading and the decision.
 */
const MEETING_NOTE = [
  "Met at the fair",
  "",
  "Bluefield Labs",
  "  sensors for cold storage => calibrated in the field",
  "",
  "Harbor Tools",
  "  tooling for small workshops",
  "",
  "Lantern Sync Engine",
  "  their product: syncs the sensor logs",
  "",
  "## Next steps",
  "",
  DECISION_PASSAGE,
  "",
  "Pilot",
  "  questions: who pays the pilot ?",
].join("\n");

/** What the model drew out of the meeting note (`deepStructureImportItems`). */
const meetingGraph = (
  note: Partial<CreateOp> = {}
): CompositeProposalOperation[] => [
  create("src0", "Meeting at the fair", { content: MEETING_NOTE, ...note }),
  create("e0", "Bluefield Labs", {
    profileSlug: "company",
    content:
      "Bluefield Labs\n  sensors for cold storage => calibrated in the field",
  }),
  // Already a pod record: linked, no body of its own.
  create("e1", "Harbor Tools", {
    profileSlug: "company",
    existingEntityId: HARBOR,
  }),
  create("e2", "Lantern Sync Engine", {
    profileSlug: "product",
    content: "Lantern Sync Engine\n  their product: syncs the sensor logs",
  }),
  create("e3", "Bluefield Labs pilots the sync engine with Harbor Tools", {
    profileSlug: "decision",
    content: DECISION_PASSAGE,
  }),
  // One plain word: named in the decision's passage, never linked.
  create("e4", "Pilot", {
    profileSlug: "idea",
    content: "Pilot\n  questions: who pays the pilot ?",
  }),
  relation("derived_from", "e0", "src0"),
  relation("derived_from", "e1", "src0"),
  relation("derived_from", "e2", "src0"),
  relation("derived_from", "e3", "src0"),
  relation("derived_from", "e4", "src0"),
];

const titled = (
  ops: ReadonlyArray<CompositeProposalOperation>,
  links: ReadonlyArray<RelationOp>
) => {
  const titleOf = new Map(
    ops.flatMap((o) =>
      o.op === "create_entity" ? [[o.ref, o.title] as const] : []
    )
  );
  return links.map((l) => [
    l.type,
    titleOf.get(l.sourceRef),
    titleOf.get(l.targetRef),
  ]);
};

const DECISION_TITLE =
  "Bluefield Labs pilots the sync engine with Harbor Tools";
/** The three links the decision's passage makes. */
const DECISION_LINKS = [
  ["mentions", DECISION_TITLE, "Bluefield Labs"],
  ["mentions", DECISION_TITLE, "Harbor Tools"],
  ["mentions", DECISION_TITLE, "Lantern Sync Engine"],
];

describe("namedRecordLinks", () => {
  it("links a passage to the organisations and the product it names", () => {
    const ops = meetingGraph();
    expect(titled(ops, namedRecordLinks(ops))).toEqual(DECISION_LINKS);
  });

  it("never links a record to its own note, even when its passage names it", () => {
    const ops: CompositeProposalOperation[] = [
      create("src0", "Field trial plan", {
        content:
          "Notes\n\nThe field trial plan starts with the cold rooms,\nthen the trucks.",
      }),
      create("e0", "Start with the cold rooms", {
        content:
          "The field trial plan starts with the cold rooms,\nthen the trucks.",
      }),
      relation("derived_from", "e0", "src0"),
    ];
    expect(namedRecordLinks(ops)).toEqual([]);
  });

  it("links nothing the note does not say: a passage the model wrote itself", () => {
    const ops = meetingGraph();
    const decision = ops.find(
      (o): o is CreateOp => o.op === "create_entity" && o.ref === "e3"
    )!;
    decision.content = "Bluefield Labs and Harbor Tools agreed on a pilot.";
    expect(namedRecordLinks(ops)).toEqual([]);
  });

  it("files no second link between two records, whichever way it points", () => {
    const ops = [
      ...meetingGraph({ existingEntityId: NOTE }),
      // A link the run already makes (a wikilink) wins.
      relation("references", "e2", "e3"),
    ];
    const decision = ops.find(
      (o): o is CreateOp => o.op === "create_entity" && o.ref === "e3"
    )!;
    decision.existingEntityId = DECIDED;
    const links = namedRecordLinks(ops, [
      // One the pod already holds between the two pod records.
      { sourceEntityId: HARBOR, targetEntityId: DECIDED },
    ]);
    expect(titled(ops, links)).toEqual([DECISION_LINKS[0]]);
  });

  it("names neither of two records that share a title", () => {
    const ops = [
      ...meetingGraph(),
      create("e5", "Bluefield Labs", { profileSlug: "company" }),
    ];
    expect(titled(ops, namedRecordLinks(ops))).toEqual(DECISION_LINKS.slice(1));
  });

  it(`makes at most ${NAMED_RECORD_LINKS_MAX} links for one record`, () => {
    const names = [
      "Alder Works",
      "Birch Supply",
      "Cedar Freight",
      "Dune Metals",
      "Elm Robotics",
      "Fern Optics",
      "Gale Textiles",
    ];
    const passage = `Partners: ${names.join(", ")}.`;
    const ops: CompositeProposalOperation[] = [
      create("src0", "Partner list", { content: `List\n\n${passage}` }),
      create("e0", "Seven partners signed", {
        profileSlug: "decision",
        content: passage,
      }),
      relation("derived_from", "e0", "src0"),
      ...names.map((n, i) =>
        create(`c${i}`, n, { profileSlug: "company", content: n })
      ),
    ];
    const links = namedRecordLinks(ops);
    expect(links).toHaveLength(NAMED_RECORD_LINKS_MAX);
    expect(titled(ops, links).map((l) => l[2])).toEqual(
      names.slice(0, NAMED_RECORD_LINKS_MAX)
    );
  });
});

/**
 * A file's own note titled with one word, named in a record of another file
 * (real shape: a topic note "Xxx" named mid-sentence in a record drawn out of
 * the folder's overview note), beside a drawn record titled with one word.
 */
const SENSOR_PASSAGE =
  "The drift comes from calibration done once a year,\nnot from the sensors.";
const fileNoteGraph = (): CompositeProposalOperation[] => [
  create("src0", "Sensor notes", {
    content: `Overview\n\n${SENSOR_PASSAGE}\n\nDrift\n  seen on every sensor`,
  }),
  // The other file's note, already in the pod.
  create("src1", "Calibration", {
    existingEntityId: NOTE,
    content: "Steps\n\n- clean the probe\n- compare with the reference",
  }),
  create("e0", "Yearly calibration causes the drift", {
    profileSlug: "idea",
    content: SENSOR_PASSAGE,
  }),
  // One word, drawn out of a note: named in e0's passage, never linked.
  create("e1", "Drift", {
    profileSlug: "idea",
    content: "Drift\n  seen on every sensor",
  }),
  relation("derived_from", "e0", "src0"),
  relation("derived_from", "e1", "src0"),
];

describe("namedRecordLinks: a file's own note titled with one word", () => {
  it("is named; a drawn record of one word is not", () => {
    const ops = fileNoteGraph();
    expect(
      titled(ops, namedRecordLinks(ops, [], new Set(["src0", "src1"])))
    ).toEqual([
      ["mentions", "Yearly calibration causes the drift", "Calibration"],
    ]);
  });

  it("is not named when it is not a file's note", () => {
    const ops = fileNoteGraph();
    expect(namedRecordLinks(ops, [], new Set(["src0"]))).toEqual([]);
  });
});

const stats = {
  entityCount: 6,
  relationCount: 5,
  duplicatesMerged: 0,
  linkedToExisting: 1,
  documentCount: 0,
  degradedToNote: 0,
  degradedByProfile: {},
  extractedDropped: { "section-copy": 0, "no-own-content": 0 },
  sectionCopiesRemoved: 0,
  kindCorrected: {},
  sourceDocCount: 1,
  itemsProcessed: 1,
  itemsFailed: 0,
  notStructured: [],
  emptySkipped: [],
  wikilinkLinksResolved: 0,
  wikilinkLinksUnresolved: 0,
  byType: { note: 1, company: 2, product: 1, decision: 1, idea: 1 },
  homesByWorkspace: {},
};

async function preview(
  door: "analyze" | "analyzeLarge",
  operations: CompositeProposalOperation[],
  edges: Array<{
    type: string;
    sourceEntityId: string;
    targetEntityId: string;
  }>,
  items = [{ path: "Other/Meeting at the fair.md", content: MEETING_NOTE }]
) {
  h.deep.mockReset().mockImplementation(async () => ({
    operations: structuredClone(operations),
    stats: structuredClone(stats),
    structureMeta: null,
    recordSourceFileByRef: new Map(),
  }));
  h.matchedEdges
    .mockReset()
    .mockResolvedValue({ edges, drawnBefore: new Map() });
  const out = await new ImportOrchestrator({
    workspaceId: WS,
    userId: "user-1",
    trpcCtx: {},
  })[door]({
    source: "obsidian",
    items,
    aiStructure: true,
    previewOnly: true,
  });
  return {
    // By title: the chunked path renames refs.
    mentions: titled(
      out.operations,
      out.operations.filter(
        (o): o is RelationOp =>
          o.op === "create_relation" && o.type === "mentions"
      )
    ),
    quality: out.quality,
  };
}

describe.each(["analyze", "analyzeLarge"] as const)(
  "the import links records by rule: %s",
  (door) => {
    it("names a file's own note titled with one word", async () => {
      const out = await preview(
        door,
        fileNoteGraph(),
        [],
        [
          { path: "Lab/Sensor notes.md", content: "Sensor body" },
          { path: "Lab/Calibration.md", content: "Calibration body" },
        ]
      );
      expect(out.mentions).toEqual([
        ["mentions", "Yearly calibration causes the drift", "Calibration"],
      ]);
      expect(out.quality?.counts.mentionsByRule).toBe(1);
    });

    it("files the links a new note's passages make, and counts them", async () => {
      const out = await preview(door, meetingGraph(), []);
      expect(out.mentions).toEqual([
        // The pod record is not drawn from the note: the note mentions it
        // (`mentionExisting`, round 27), before any link made by rule.
        ["mentions", "Meeting at the fair", "Harbor Tools"],
        ...DECISION_LINKS,
      ]);
      expect(out.quality?.counts.mentionsByRule).toBe(3);
      expect(out.quality?.findings).toContainEqual(
        expect.objectContaining({ id: "mentions-by-rule", metric: 3 })
      );
    });

    it("files them on a re-import too, once the pod is read", async () => {
      const out = await preview(
        door,
        meetingGraph({ existingEntityId: NOTE }),
        [{ type: "references", sourceEntityId: NOTE, targetEntityId: HARBOR }]
      );
      expect(h.matchedEdges).toHaveBeenCalled();
      expect(out.mentions).toEqual(DECISION_LINKS);
      expect(out.quality?.counts.mentionsByRule).toBe(3);
    });
  }
);

describe("the quality report on links made by rule", () => {
  it("counts them apart from the AI's links it left out", () => {
    const q = buildImportQualityReport({
      operations: [],
      stats: { aiLinksDropped: 4, mentionsByRule: 3 },
    });
    expect(q.counts.mentionsByRule).toBe(3);
    const byRule = q.findings.find((f) => f.id === "mentions-by-rule");
    expect(byRule?.message).toContain(
      "3 link(s) between records were made by rule"
    );
    expect(byRule?.message).toContain("None of them was proposed by the AI");
    // The AI's links are still left out, and the report says what is linked.
    const dropped = q.findings.find((f) => f.id === "ai-links-dropped");
    expect(dropped?.metric).toBe(4);
    expect(dropped?.message).toContain("the records its passage names");
  });
});
