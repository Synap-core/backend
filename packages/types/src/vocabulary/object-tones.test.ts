/**
 * One tone per kind word, shared by pod admin's cards and the palette:
 * a kind keeps its tone, every view lens has one, and an unknown word is
 * neutral, never an error.
 */
import { describe, expect, it } from "vitest";
import { DOCUMENT_FORMATS } from "./document-format-words.js";
import { VIEW_LENS_ICONS } from "./object-kinds.js";
import {
  NEUTRAL_OBJECT_TONE,
  OBJECT_TONE_KEYS,
  objectToneVars,
  resolveObjectTone,
} from "./object-tones.js";

describe("resolveObjectTone", () => {
  it("text documents are primary", () => {
    for (const k of ["document", "markdown", "text"])
      expect(resolveObjectTone(k)).toBe("primary");
  });
  it("files are text-muted", () => {
    for (const k of ["file", "code", "pdf", "docx"])
      expect(resolveObjectTone(k)).toBe("text-muted");
  });
  it("pages are success, slides warning", () => {
    expect(resolveObjectTone("page")).toBe("success");
    expect(resolveObjectTone("html")).toBe("success");
    expect(resolveObjectTone("slides")).toBe("warning");
  });
  it("every view lens is info, except the whiteboard", () => {
    for (const lens of Object.keys(VIEW_LENS_ICONS))
      expect(resolveObjectTone(lens)).toBe(
        lens === "whiteboard" ? "text-muted" : "info"
      );
    expect(resolveObjectTone("view")).toBe("info");
    expect(resolveObjectTone("kanban")).toBe("info");
  });
  it("every document format has a tone of its own door", () => {
    for (const f of DOCUMENT_FORMATS) expect(OBJECT_TONE_KEYS).toContain(f);
  });
  it("an unknown, empty or prototype word is neutral and never throws", () => {
    for (const k of [
      "person",
      "nope",
      "",
      "  ",
      null,
      undefined,
      "constructor",
      "toString",
      "__proto__",
    ])
      expect(resolveObjectTone(k)).toBe(NEUTRAL_OBJECT_TONE);
    expect(NEUTRAL_OBJECT_TONE).toBe("text-muted");
  });
});

describe("objectToneVars", () => {
  it("names the tone tokens", () => {
    expect(objectToneVars("warning")).toEqual({
      fill: "var(--synap-tone-warning-fill)",
      ink: "var(--synap-tone-warning-ink)",
    });
  });
});
