/**
 * The import run model's one status rule, and its bounds, with no database.
 */
import { describe, expect, it } from "vitest";
import {
  deriveImportRun,
  importRunItemStatus,
  IMPORT_RUN_LIST_MAX,
  type ImportRunDocRow,
} from "../import-run-model.js";

const doc = (
  id: string,
  over: Partial<ImportRunDocRow> = {}
): ImportRunDocRow => ({
  id,
  title: id,
  path: null,
  degradedReason: null,
  restructuredAt: null,
  itemTitle: null,
  decision: null,
  groupKeys: [],
  createdAt: new Date(0),
  ...over,
});

describe("importRunItemStatus", () => {
  it("a degraded source fails, unless it was structured again since", () => {
    expect(
      importRunItemStatus(doc("a", { degradedReason: "spend_guard" }), null)
    ).toMatchObject({ status: "failed", reason: "not_read" });
    expect(
      importRunItemStatus(
        doc("a", { degradedReason: "pdf_missing_binary" }),
        null,
        () => "input"
      )
    ).toMatchObject({ status: "failed", reason: "file_unreadable" });
    expect(
      importRunItemStatus(
        doc("a", { degradedReason: "spend_guard", restructuredAt: "t" }),
        { id: "p", status: "pending" }
      )
    ).toMatchObject({ status: "proposed", byProposal: true });
  });

  it("takes its status from the proposal it is in", () => {
    const of = (status: string) =>
      importRunItemStatus(doc("a"), { id: "p", status });
    expect(of("pending").status).toBe("proposed");
    expect(of("approved").status).toBe("created");
    expect(of("auto_approved").status).toBe("created");
    expect(of("approval_failed")).toMatchObject({
      status: "failed",
      reason: "approval_failed",
    });
    expect(of("reverted")).toMatchObject({
      status: "skipped",
      reason: "reverted",
    });
    expect(of("rejected")).toMatchObject({
      status: "skipped",
      reason: "rejected",
    });
  });

  it("the person's exclude or later skips it, before any proposal", () => {
    expect(
      importRunItemStatus(doc("a", { decision: "later" }), {
        id: "p",
        status: "approved",
      })
    ).toMatchObject({ status: "skipped", reason: "later", byProposal: false });
    expect(importRunItemStatus(doc("a"), null).status).toBe("waiting");
  });
});

describe("deriveImportRun bounds", () => {
  it("caps the lists it carries, never the counts", () => {
    const n = IMPORT_RUN_LIST_MAX + 10;
    const view = deriveImportRun({
      sessionId: "s",
      facts: { curation: null, manifestIds: [] },
      docs: [],
      proposals: [
        {
          id: "p",
          status: "pending",
          createdAt: new Date(0),
          sourceDocumentIds: [],
          buildGroupKey: null,
          filesProcessed: null,
          filesFailed: null,
          reimportFiles: null,
          reimportUnchanged: null,
          reimportDeletedInPod: null,
          needsAHomeCount: n,
          hasNeedsAHome: true,
        },
      ],
      details: [
        {
          id: "p",
          reimport: null,
          corpusMap: null,
          needsAHome: Array.from({ length: n }, (_, i) => `x/${i}.md`),
        },
      ],
    });
    expect(view.needsAHome?.count).toBe(n);
    expect(view.needsAHome?.paths).toHaveLength(IMPORT_RUN_LIST_MAX);
    expect(view.counts.source).toBeNull();
    expect(view.counts.unaccounted).toBeNull();
    expect(view.counts.surplus).toBeNull();
  });
});
