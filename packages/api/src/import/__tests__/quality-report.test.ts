import { describe, it, expect } from "vitest";
import {
  buildImportQualityReport,
  measureImportIntegrity,
  podHoldsFileText,
} from "../quality-report.js";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";

describe("buildImportQualityReport", () => {
  it("a deterministic run into a named space raises neither 'all pod-wide' nor 'one kind'", () => {
    const notes = Array.from({ length: 12 }, (_, i) => ({
      op: "create_entity" as const,
      ref: `t${i}`,
      profileSlug: "note",
      title: `N${i}`,
      content: "body",
    }));
    const homes = {
      podWide: 12,
      byWorkspace: {},
      byProject: {},
      multiHome: false,
    };
    const quiet = buildImportQualityReport({
      operations: notes,
      homes,
      runWorkspaceId: "11111111-1111-4111-8111-111111111111",
      aiStructured: false,
    });
    expect(quiet.findings.map((f) => f.id)).not.toContain("all-pod-wide");
    expect(quiet.findings.map((f) => f.id)).not.toContain("low-type-diversity");
    // Without a space and with the AI on, both still speak.
    const loud = buildImportQualityReport({ operations: notes, homes });
    expect(loud.findings.map((f) => f.id)).toEqual(
      expect.arrayContaining(["all-pod-wide", "low-type-diversity"])
    );
  });

  it("says plainly when a run asked for the AI was read without it", () => {
    const q = buildImportQualityReport({
      operations: [
        { op: "create_entity", ref: "t1", profileSlug: "note", title: "A" },
      ],
      stats: {
        aiFallback: "the AI that structures notes could not be reached",
      },
    });
    const f = q.findings.find((x) => x.id === "ai-unavailable");
    expect(f?.severity).toBe("warn");
    expect(f?.message).toContain("Read without the AI");
  });

  it("names the ideas folded into their note, never silently gone", () => {
    const q = buildImportQualityReport({
      operations: [],
      stats: { drawnBeforeFolded: ["Heavier generations decay"] },
    });
    expect(q.counts.drawnBeforeFolded).toBe(1);
    const f = q.findings.find((x) => x.id === "folded-into-note");
    expect(f?.metric).toBe(1);
    expect(f?.message).toContain("Heavier generations decay");
  });

  it("says how many links the AI proposed were left out", () => {
    const q = buildImportQualityReport({
      operations: [],
      stats: { aiLinksDropped: 12 },
    });
    expect(q.findings).toContainEqual(
      expect.objectContaining({ id: "ai-links-dropped", metric: 12 })
    );
  });

  it("names the empty files it skipped", () => {
    const q = buildImportQualityReport({
      operations: [
        { op: "create_entity", ref: "src0", profileSlug: "note", title: "A" },
      ],
      stats: { itemsProcessed: 1, emptySkipped: ["Ethica/Schemas.md"] },
    });
    const f = q.findings.find((x) => x.id === "empty-files");
    expect(f?.severity).toBe("warn");
    expect(f?.message).toContain("Ethica/Schemas.md");
    expect(q.counts.filesEmpty).toBe(1);
  });

  it("names the files imported as plain notes and counts them apart from failures", () => {
    const q = buildImportQualityReport({
      operations: [
        {
          op: "create_entity",
          ref: "src0",
          profileSlug: "note",
          title: "Long",
        },
      ],
      stats: {
        itemsProcessed: 1,
        itemsFailed: 0,
        notStructured: ["Eco/Long.md"],
      },
    });
    const f = q.findings.find((x) => x.id === "not-structured");
    expect(f?.severity).toBe("warn");
    expect(f?.message).toContain("Eco/Long.md");
    expect(q.counts.filesNotStructured).toBe(1);
    expect(q.counts.filesFailed).toBe(0);
    expect(q.findings.some((x) => x.id === "structure-failures")).toBe(false);
  });

  it("scores empty graph as blocker", () => {
    const q = buildImportQualityReport({ operations: [] });
    expect(q.score).toBeLessThan(20);
    expect(q.findings.some((f) => f.id === "empty-graph")).toBe(true);
  });

  it("rewards kept folders + a folder-note hierarchy + content", () => {
    // A folder is never an entity (decision 1ca54306): the folder note
    // `TrailMate` parents the folder's other notes.
    const ops: CompositeProposalOperation[] = [
      {
        op: "create_entity",
        ref: "t1",
        profileSlug: "note",
        title: "TrailMate",
        properties: { folder: "Projects/TrailMate" },
      },
      {
        op: "create_entity",
        ref: "t2",
        profileSlug: "task",
        title: "Ship MVP",
        properties: { folder: "Projects/TrailMate" },
      },
      {
        op: "create_relation",
        type: "parent_of",
        sourceRef: "t1",
        targetRef: "t2",
      },
      {
        op: "create_entity",
        ref: "t3",
        profileSlug: "note",
        title: "Notes",
      },
    ];
    const q = buildImportQualityReport({
      operations: ops,
      homes: {
        byWorkspace: { "ws-1": 2 },
        podWide: 1,
        byProject: {},
        multiHome: true,
      },
      corpusMap: { folders: 2, folderNotes: 1, intentCounts: { area: 1 } },
      itemCount: 3,
    });
    expect(q.counts.containers).toBe(0);
    expect(q.hierarchy.parentOfEdges).toBe(1);
    expect(q.hierarchy.folderNotes).toBe(1);
    expect(q.score).toBeGreaterThanOrEqual(70);
    expect(q.nextUpgrades.length).toBeGreaterThan(0);
  });

  it("a vault kept as folders, with no container and no parent_of, is not warned about", () => {
    // Before decision 1ca54306 this read "No folder containers detected": the
    // report asked for the synthetic folder notes the import no longer makes.
    const ops: CompositeProposalOperation[] = Array.from(
      { length: 8 },
      (_, i) => ({
        op: "create_entity" as const,
        ref: `t${i + 1}`,
        profileSlug: i % 2 === 0 ? "note" : "task",
        title: `Note ${i + 1}`,
        properties: { folder: "Projects/TrailMate" },
      })
    );
    const q = buildImportQualityReport({
      operations: ops,
      corpusMap: { folders: 2, folderNotes: 0, intentCounts: {} },
      itemCount: 8,
    });
    const ids = q.findings.map((f) => f.id);
    expect(ids).not.toContain("no-containers");
    expect(ids).not.toContain("no-hierarchy-edges");
    expect(q.hierarchy.containerCount).toBe(0);
  });
});

describe("what a run loses or blurs is counted, so a high score cannot hide it", () => {
  const files = [
    { title: "Hub", body: "See [[Atlas]].", sourceFile: "Hub.md" },
    { title: "Atlas", body: "The real body.", sourceFile: "Atlas.md" },
    { title: "IA", body: "Info IA.", sourceFile: "Info/IA.md" },
    { title: "Vide", body: "  ", sourceFile: "Vide.md" },
  ];

  it("measures folded files, bodies that would not land, and paths in two Unicode forms", () => {
    const nfc = "Économie/Cours.md";
    const integrity = measureImportIntegrity({
      items: files,
      refOfItem: (i) => `src${i}`,
      foldedInto: new Map([["src1", "e0"]]),
      linkedByName: new Set(["src2"]),
      // One run in NFD against keys stored in NFC is matched: no twin.
      rawPaths: [nfc.normalize("NFD"), "Hub.md"],
      // An earlier run stored the same file twice, once per form: a twin.
      knownPaths: [nfc, nfc.normalize("NFD"), "Hub.md"],
    });
    expect(integrity).toEqual({
      foldedFiles: ["Atlas.md"],
      lostBodies: ["Atlas.md", "Info/IA.md"],
      pathTwins: [nfc],
      proposedUpdates: [],
    });
    const matched = measureImportIntegrity({
      items: [],
      refOfItem: () => undefined,
      rawPaths: [nfc.normalize("NFD")],
      knownPaths: [nfc],
    });
    expect(matched.pathTwins).toEqual([]);
  });

  it("a row linked by name to a pod record holding the same text loses nothing", () => {
    const integrity = measureImportIntegrity({
      items: files,
      refOfItem: (i) => `src${i}`,
      linkedByName: new Set(["src1", "src2"]),
      linkedSameText: new Set(["src2"]),
      rawPaths: [],
    });
    expect(integrity.lostBodies).toEqual(["Atlas.md"]);
  });

  it("a row whose file's text is proposed as an update of its name-matched record is not lost (finding 58fee15d)", () => {
    const integrity = measureImportIntegrity({
      items: files,
      refOfItem: (i) => `src${i}`,
      linkedByName: new Set(["src1", "src2"]),
      proposedUpdates: new Set(["src2"]),
      rawPaths: [],
    });
    expect(integrity.lostBodies).toEqual(["Atlas.md"]);
    expect(integrity.proposedUpdates).toEqual(["Info/IA.md"]);
    const q = buildImportQualityReport({
      operations: [
        {
          op: "create_entity",
          ref: "src0",
          profileSlug: "note",
          title: "Hub",
        },
      ],
      integrity: { ...integrity, lostBodies: [] },
    });
    // Counted as a proposed update: no blocker, no loss in the score.
    expect(q.counts).toMatchObject({ lostBodies: 0, proposedUpdates: 1 });
    expect(q.findings.find((f) => f.id === "lost-bodies")).toBeUndefined();
    expect(q.findings.find((f) => f.id === "proposed-updates")).toMatchObject({
      severity: "info",
      metric: 1,
    });
    const without = buildImportQualityReport({
      operations: [
        {
          op: "create_entity",
          ref: "src0",
          profileSlug: "note",
          title: "Hub",
        },
      ],
      integrity: { lostBodies: [], foldedFiles: [], pathTwins: [] },
    });
    expect(q.score).toBe(without.score);
  });

  it("podHoldsFileText: the stored hash decides, else the body as the pod stores it", () => {
    const file = {
      contentHash: "h1",
      body: "# Atlas\n\nThe body.\r\n",
      title: "Atlas",
    };
    const pod = (
      properties: Record<string, unknown>,
      body?: string | null
    ) => ({
      title: "Atlas",
      properties,
      ...(body !== undefined ? { body } : {}),
    });
    expect(podHoldsFileText(file, pod({ contentHash: "h1" }))).toBe("same");
    expect(podHoldsFileText(file, pod({ contentHash: "h0" }))).toBe(
      "different"
    );
    // No stored hash: the body must be read first, then compared.
    expect(podHoldsFileText(file, pod({}))).toBe("unknown");
    expect(podHoldsFileText(file, pod({}, "The body."))).toBe("same");
    expect(podHoldsFileText(file, pod({}, "A summary of it."))).toBe(
      "different"
    );
    expect(podHoldsFileText(file, pod({ content: "The body." }, null))).toBe(
      "same"
    );
    expect(podHoldsFileText(file, pod({}, null))).toBe("different");
  });

  it("a run that loses bodies is a blocker and scores low; empty drawn-out records are counted", () => {
    const ops: CompositeProposalOperation[] = [
      {
        op: "create_entity",
        ref: "src0",
        profileSlug: "note",
        title: "Hub",
        content: "x",
      },
      { op: "create_entity", ref: "e0", profileSlug: "note", title: "Atlas" },
      {
        op: "create_entity",
        ref: "e1",
        profileSlug: "person",
        title: "Ada Lovelace",
      },
      {
        op: "create_entity",
        ref: "e2",
        profileSlug: "knowledge",
        title: "K",
        properties: { ek_claim: "A claim", knowledgeForm: "fact" },
      },
      {
        op: "create_relation",
        type: "references",
        sourceRef: "src0",
        targetRef: "e0",
      },
    ];
    const clean = buildImportQualityReport({
      operations: ops,
      fileRefs: new Set(["src0"]),
      integrity: { lostBodies: [], foldedFiles: [], pathTwins: [] },
    });
    const lossy = buildImportQualityReport({
      operations: ops,
      fileRefs: new Set(["src0"]),
      integrity: {
        lostBodies: ["Atlas.md", "Info/IA.md"],
        foldedFiles: ["Atlas.md"],
        pathTwins: [],
      },
    });
    expect(lossy.findings.find((f) => f.id === "lost-bodies")?.severity).toBe(
      "blocker"
    );
    expect(lossy.counts).toMatchObject({ lostBodies: 2, foldedFiles: 1 });
    expect(clean.score - lossy.score).toBe(2 * 8 + 3);
    // Of 3 drawn-out records, 3 have no body, 2 have nothing of their own.
    expect(clean.counts).toMatchObject({
      extracted: 3,
      extractedWithoutBody: 3,
      extractedEmpty: 2,
    });
    expect(clean.findings.map((f) => f.id)).toContain("empty-extracted");
  });
});
