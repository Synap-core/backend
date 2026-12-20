/**
 * The `at` grammar (versions plan b24e4f1a, Track 2 slice 2) and the revision
 * guard. The reads it drives are pinned on PGlite
 * (`read-document-at.pglite.test.ts`).
 */
import { describe, it, expect } from "vitest";
import { parseDocumentAt, servedRevision } from "./document-at.js";

describe("parseDocumentAt", () => {
  it("absent, blank and `latest` read the document as it is now", () => {
    expect(parseDocumentAt(undefined)).toEqual({ kind: "latest" });
    expect(parseDocumentAt("  ")).toEqual({ kind: "latest" });
    expect(parseDocumentAt("latest")).toEqual({ kind: "latest" });
  });

  it("`released` is the current release", () => {
    expect(parseDocumentAt(" released ")).toEqual({ kind: "released" });
  });

  it("a bare integer is a RELEASE number, never a version number", () => {
    expect(parseDocumentAt("2")).toEqual({ kind: "release", releaseNumber: 2 });
    expect(parseDocumentAt("0")).toEqual({ kind: "release", releaseNumber: 0 });
  });

  it("a uuid is a version row id", () => {
    const id = "0b9f3c1e-8a2d-4c5e-9f10-123456789abc";
    expect(parseDocumentAt(id)).toEqual({ kind: "version", versionId: id });
  });

  it("anything else is a release label", () => {
    expect(parseDocumentAt("Q3 board pack")).toEqual({
      kind: "label",
      label: "Q3 board pack",
    });
    // Not an integer: a label.
    expect(parseDocumentAt("v2")).toEqual({ kind: "label", label: "v2" });
    expect(parseDocumentAt("-1")).toEqual({ kind: "label", label: "-1" });
  });
});

describe("servedRevision", () => {
  it("only a latest read carries the edit revision", () => {
    expect(servedRevision({ isLatest: true }, 7)).toEqual({ revision: 7 });
    expect(servedRevision({ isLatest: false }, 7)).toEqual({});
    expect(servedRevision({ isLatest: false }, 7)).not.toHaveProperty(
      "revision"
    );
  });
});
