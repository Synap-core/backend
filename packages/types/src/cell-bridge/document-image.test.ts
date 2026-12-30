/**
 * One image of a markdown document (`documents.image`, frame contract 71).
 * Each test names the line whose revert fails it.
 */
import { describe, expect, it } from "vitest";
import {
  DOCUMENT_IMAGE_FAILURES,
  DOCUMENT_IMAGE_SRC_MAX_CHARS,
  FILE_IMAGE_FRAME_MAX_BYTES,
  cellBridgeAnswerCap,
  documentImageT,
  isCellBridgeSynapOnlyReadOp,
  isInlineDocumentImage,
  pickBridgeParams,
} from "./index.js";

describe("documents.image on the bridge", () => {
  it("carries a signed link's whole address, and only up to its cap", () => {
    // Reverts: the `documents.image` / `src` arm of `pickBridgeParams` (200).
    const src = `https://pod.example/synap-storage/a.png?${"X".repeat(900)}`;
    expect(
      pickBridgeParams("documents.image", { src, load: true, workspaceId: "w" })
    ).toEqual({ src, load: true });
    expect(
      pickBridgeParams("documents.image", {
        src: "x".repeat(DOCUMENT_IMAGE_SRC_MAX_CHARS + 1),
      })
    ).toEqual({});
  });

  it("holds the largest image it may hand over", () => {
    // Reverts: its entry in `CELL_BRIDGE_ANSWER_MAX_CHARS_BY_OP`.
    expect(cellBridgeAnswerCap("documents.image")).toBeGreaterThan(
      Math.ceil(FILE_IMAGE_FRAME_MAX_BYTES / 3) * 4
    );
  });

  it("is read by Synap's own cells alone", () => {
    // Reverts: its entry in `CELL_BRIDGE_SYNAP_ONLY_READ_OPS`.
    expect(isCellBridgeSynapOnlyReadOp("documents.image")).toBe(true);
  });
});

describe("a picture carried in the text", () => {
  it("is a raster of an allowed type; an SVG or a page never is", () => {
    // Reverts: `FILE_IMAGE_FRAME_MIME_TYPES` in `INLINE_IMAGE`.
    expect(isInlineDocumentImage("data:image/png;base64,iVBORw0KGgo=")).toBe(
      true
    );
    for (const src of [
      "data:image/svg+xml;base64,PHN2Zz4=",
      "data:text/html;base64,PGI+",
      "data:image/png,plain",
      "https://a.example/data:image/png;base64,aaaa",
    ]) {
      expect(isInlineDocumentImage(src), src).toBe(false);
    }
  });
});

it("says why for every failure, in both languages", () => {
  // Reverts: any reason's words in the catalogs.
  for (const locale of ["en", "fr"] as const) {
    const t = documentImageT(locale);
    const words = DOCUMENT_IMAGE_FAILURES.map((reason) => t(reason));
    expect(new Set(words).size).toBe(DOCUMENT_IMAGE_FAILURES.length);
    expect(t("external", { site: "a.example" })).toContain("a.example");
  }
});
