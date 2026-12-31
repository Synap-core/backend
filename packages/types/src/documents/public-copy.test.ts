import { describe, expect, it } from "vitest";
import {
  isPublicCopyDrawn,
  isPublicCopyText,
  pageRunsScripts,
} from "./index.js";

describe("what a public copy page draws", () => {
  it("text and web pages are drawn; files, boards and nothing are not", () => {
    for (const type of ["markdown", "text", "html"]) {
      expect(isPublicCopyDrawn(type), type).toBe(true);
    }
    for (const type of ["pdf", "docx", "whiteboard", "code", null, undefined]) {
      expect(isPublicCopyDrawn(type), String(type)).toBe(false);
    }
  });

  it("a page runs something: a script, or a handler in a tag; not words about one", () => {
    for (const page of [
      "<script>x()</script>",
      "<SCRIPT src=a>",
      `<button class="a" onclick="x()">`,
    ]) {
      expect(pageRunsScripts(page), page).toBe(true);
    }
    for (const page of ["<p>on = off, onclick=1</p>", "<main>script</main>"]) {
      expect(pageRunsScripts(page), page).toBe(false);
    }
  });

  it("a page of unclosed tags is read in no time", () => {
    const start = performance.now();
    expect(pageRunsScripts("<a ".repeat(700_000))).toBe(false);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("the Share popover still offers a copy of text only", () => {
    expect(isPublicCopyText("markdown")).toBe(true);
    expect(isPublicCopyText("html")).toBe(false);
  });
});
