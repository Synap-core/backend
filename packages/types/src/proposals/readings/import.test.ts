import { describe, expect, it } from "vitest";
import { proposalHeading } from "./title.js";
import { importFileCount, isImportGraph } from "./import.js";

/** The envelope the import door files (S3 run 6121331d, proposal f656542e). */
const importData = {
  source: "markdown",
  sourceId: "f67a20b8-f85b-46c9-9cb3-e64e79827632",
  sourceDocumentIds: ["d1", "d2"],
  quality: { counts: { filesProcessed: 235, filesEmpty: 4 } },
  reimport: { files: 239, unchanged: 0 },
  operations: [],
  summary:
    "Import 278 notes, 203 knowledge, 103 bookmarks, 335 other items and 1,531 links from 239 files",
};

const row = (data: unknown) => ({
  targetType: "entity",
  targetName: null,
  proposalType: "capture.graph",
  data,
  request: { data, summary: (data as { summary?: string }).summary ?? null },
});

describe("an import's title", () => {
  it("says how many files it brings in, never the capture's word (S3 run 6121331d)", () => {
    const read = proposalHeading(row(importData), importData);
    expect(read.heading).toBe("Import 239 files");
    expect(read.title).toBe("Import 239 files");
    expect(read.generic).toBe(false);
    expect(read.heading).not.toContain("Capture");
  });

  it("counts the files it read when the source count is absent, else its staged items", () => {
    expect(
      importFileCount({
        quality: { counts: { filesProcessed: 10, filesEmpty: 2 } },
      })
    ).toBe(12);
    expect(importFileCount({ sourceDocumentIds: ["a", "b", "c"] })).toBe(3);
    const bare = { source: "markdown", corpusMap: { folders: 2 } };
    expect(proposalHeading(row(bare), bare).heading).toBe("Import");
  });

  it("is not a capture nor an app's import, which say who filed them", () => {
    const capture = { ...importData, graphSource: "capture" };
    const app = { ...importData, graphSource: "playbook_app" };
    expect(
      isImportGraph({ proposalType: "capture.graph", data: capture })
    ).toBe(false);
    expect(isImportGraph({ proposalType: "capture.graph", data: app })).toBe(
      false
    );
    expect(
      isImportGraph({ proposalType: "capture.graph", data: importData })
    ).toBe(true);
    // A pre-unification import row still reads as one.
    expect(
      isImportGraph({ proposalType: "import.graph", data: importData })
    ).toBe(true);
    // Another type carrying the same keys is not an import.
    expect(isImportGraph({ proposalType: "update", data: importData })).toBe(
      false
    );
  });
});
