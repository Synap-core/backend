/**
 * The Look picker's pure rules (`model.ts`): the looks come from the header
 * switch's own source and the current one from the ONE resolution; the write
 * is one door per choice; a refusal and a failure are told apart.
 */
import { describe, expect, it } from "vitest";
import { failedWriteState } from "../picker/write";
import {
  READ_KEY,
  isCurrentChoice,
  lookKey,
  lookPickerRead,
  lookWrite,
} from "./model";

const DOC = "77777777-7777-4777-8777-777777777777";
const EDITOR = "cell:synap-renderers:document";
const REPORT = "cell:mine:report";
const ok = (data: unknown) => ({ isLoading: false, error: null, data });
const subject = {
  kind: "document" as const,
  documentId: DOC,
  documentType: "markdown",
};
const frame = (key: string) => ({
  key,
  runtime: "frame",
  contentKind: "document",
  viewTypes: [],
});
const status = (installed: unknown[], withEditor = true) =>
  ok({
    bundle: {
      slug: "synap-renderers",
      version: "1",
      setSha256: "abc",
      reactVersion: "19",
    },
    defaults: withEditor ? { document: "document" } : {},
    installed,
  });
const looks = (detail: unknown) =>
  ok({ attached: { "entity-detail": detail, "entity-card": null } });
const saved = (cellKey: string) => ({
  surface: { type: "cell_instance", id: "ci-1" },
  body: "cell",
  cellKey,
  props: {},
});
const names = new Map([[REPORT, "Report"]]);

describe("lookPickerRead", () => {
  it("Read is the editor; the other document cells follow; nothing saved: Read is current", () => {
    const read = lookPickerRead({
      subject,
      status: status([frame(EDITOR), frame(REPORT)]),
      effective: looks(null),
      names,
    });
    expect(read.state).toBe("ready");
    if (read.state !== "ready") return;
    expect(read.looks).toEqual([
      { key: READ_KEY, cellKey: EDITOR, name: null },
      { key: lookKey(REPORT), cellKey: REPORT, name: "Report" },
    ]);
    expect(read.currentKey).toBe(READ_KEY);
    expect(read.saved).toBeNull();
  });

  it("a saved, installed cell is current, and its surface is what Read takes off", () => {
    const read = lookPickerRead({
      subject,
      status: status([frame(EDITOR), frame(REPORT)]),
      effective: looks(saved(REPORT)),
      names,
    });
    if (read.state !== "ready") throw new Error(read.state);
    expect(read.currentKey).toBe(lookKey(REPORT));
    expect(read.saved).toEqual({ type: "cell_instance", id: "ci-1" });
  });

  it("a saved cell that was uninstalled is not current: the document reads in Read", () => {
    const read = lookPickerRead({
      subject,
      status: status([frame(EDITOR)]),
      effective: looks(saved(REPORT)),
      names,
    });
    if (read.state !== "ready") throw new Error(read.state);
    expect(read.currentKey).toBe(READ_KEY);
    expect(read.looks.map((l) => l.key)).toEqual([READ_KEY]);
  });

  it("no editor installed: Read is the page's own reader (no cell)", () => {
    const read = lookPickerRead({
      subject,
      status: status([frame(REPORT)], false),
      effective: looks(null),
      names,
    });
    if (read.state !== "ready") throw new Error(read.state);
    expect(read.looks[0]).toEqual({ key: READ_KEY, cellKey: null, name: null });
  });

  it("either read failing is FAILED, loading is LOADING (never an empty list)", () => {
    const failed = { isLoading: false, error: new Error("x"), data: undefined };
    const loading = { isLoading: true, error: null, data: undefined };
    const st = status([frame(EDITOR)]);
    expect(
      lookPickerRead({ subject, status: failed, effective: looks(null), names })
        .state
    ).toBe("failed");
    expect(
      lookPickerRead({ subject, status: st, effective: failed, names }).state
    ).toBe("failed");
    expect(
      lookPickerRead({ subject, status: st, effective: loading, names }).state
    ).toBe("loading");
    expect(
      lookPickerRead({ subject, status: ok({}), effective: looks(null), names })
        .state
    ).toBe("failed");
  });
});

describe("lookWrite: one door per choice", () => {
  const report = { key: lookKey(REPORT), cellKey: REPORT, name: "Report" };
  const read = { key: READ_KEY, cellKey: EDITOR, name: null };
  it("a cell: surfaces.create on the document anchor, slot detail, made in its space", () => {
    expect(
      lookWrite({
        documentId: DOC,
        choice: report,
        saved: null,
        workspaceId: "ws",
      })
    ).toEqual({
      door: "create",
      input: {
        anchor: { kind: "document", id: DOC },
        body: "cell",
        title: "Report",
        slot: "detail",
        spec: { cellKey: REPORT, workspaceId: "ws" },
      },
    });
  });
  it("Read with a saved look: detach it; with none: nothing to write", () => {
    const surface = { type: "cell_instance" as const, id: "ci-1" };
    expect(
      lookWrite({
        documentId: DOC,
        choice: read,
        saved: surface,
        workspaceId: null,
      })
    ).toEqual({
      door: "detach",
      input: { anchor: { kind: "document", id: DOC }, surface },
    });
    expect(
      lookWrite({
        documentId: DOC,
        choice: read,
        saved: null,
        workspaceId: null,
      })
    ).toBeNull();
  });
});

describe("isCurrentChoice: what would change nothing", () => {
  const st = (installed: unknown[]) => status(installed);
  it("the current look changes nothing; another look does", () => {
    const read = lookPickerRead({
      subject,
      status: st([frame(EDITOR), frame(REPORT)]),
      effective: looks(saved(REPORT)),
      names,
    });
    if (read.state !== "ready") throw new Error(read.state);
    expect(isCurrentChoice(read, lookKey(REPORT))).toBe(true);
    expect(isCurrentChoice(read, READ_KEY)).toBe(false);
  });
  it("Read with nothing saved changes nothing", () => {
    const read = lookPickerRead({
      subject,
      status: st([frame(EDITOR)]),
      effective: looks(null),
      names,
    });
    if (read.state !== "ready") throw new Error(read.state);
    expect(isCurrentChoice(read, READ_KEY)).toBe(true);
  });
  it("a saved look whose cell was uninstalled: Read draws, yet Read still takes it off", () => {
    const read = lookPickerRead({
      subject,
      status: st([frame(EDITOR)]),
      effective: looks(saved(REPORT)),
      names,
    });
    if (read.state !== "ready") throw new Error(read.state);
    expect(read.currentKey).toBe(READ_KEY);
    expect(isCurrentChoice(read, READ_KEY)).toBe(false);
  });
});

describe("failedWriteState: the pod's no is a refusal, anything else a failure", () => {
  it("FORBIDDEN, NOT_FOUND, BAD_REQUEST refuse; a network error fails", () => {
    for (const code of ["FORBIDDEN", "NOT_FOUND", "BAD_REQUEST"]) {
      expect(failedWriteState({ message: "no", data: { code } })).toMatchObject(
        { kind: "failed", refused: true }
      );
    }
    expect(failedWriteState(new Error("fetch failed"))).toEqual({
      kind: "failed",
      detail: "fetch failed",
    });
  });
});
