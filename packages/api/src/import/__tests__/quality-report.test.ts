import { describe, it, expect } from "vitest";
import { buildImportQualityReport } from "../quality-report.js";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";

describe("buildImportQualityReport", () => {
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
    // `WineSafe` parents the folder's other notes.
    const ops: CompositeProposalOperation[] = [
      {
        op: "create_entity",
        ref: "t1",
        profileSlug: "note",
        title: "WineSafe",
        properties: { folder: "Projects/WineSafe" },
      },
      {
        op: "create_entity",
        ref: "t2",
        profileSlug: "task",
        title: "Ship MVP",
        properties: { folder: "Projects/WineSafe" },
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
        properties: { folder: "Projects/WineSafe" },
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
