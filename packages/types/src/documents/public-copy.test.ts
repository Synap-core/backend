import { describe, expect, it } from "vitest";
import { isPublicCopyDrawn, isPublicCopyText } from "./index.js";

describe("what a public copy page draws", () => {
  it("text and web pages are drawn; files, boards and nothing are not", () => {
    for (const type of ["markdown", "text", "html"]) {
      expect(isPublicCopyDrawn(type), type).toBe(true);
    }
    for (const type of ["pdf", "docx", "whiteboard", "code", null, undefined]) {
      expect(isPublicCopyDrawn(type), String(type)).toBe(false);
    }
  });

  it("the Share popover still offers a copy of text only", () => {
    expect(isPublicCopyText("markdown")).toBe(true);
    expect(isPublicCopyText("html")).toBe(false);
  });
});
