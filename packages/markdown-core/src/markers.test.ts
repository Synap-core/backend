import { describe, it, expect } from "vitest";
import {
  flattenInlineMarkers,
  splitInlineMarkers,
  sanitizeMarkerLabel,
  formatMarker,
  matchInlinePatterns,
  parseInlinePatterns,
  resolvePatternMarkers,
  isMarkerHref,
} from "./markers.js";
import { markdownToPlainText } from "./plain-text.js";

describe("splitInlineMarkers", () => {
  it("interleaves prose and a reference marker, in order", () => {
    const segs = splitInlineMarkers(
      "Oldest is [[entity:e9|Migrate billing]] today."
    );
    expect(segs.map((s) => s.type)).toEqual(["text", "marker", "text"]);
    const marker = segs[1] as Extract<
      (typeof segs)[number],
      { type: "marker" }
    >;
    expect(marker.pattern).toEqual({
      kind: "entity",
      id: "e9",
      label: "Migrate billing",
    });
  });

  it("a marker naming no known kind keeps a null pattern (so it stays raw)", () => {
    const [seg] = splitInlineMarkers("[[bogus:x|Y]]");
    expect(seg).toMatchObject({
      type: "marker",
      raw: "[[bogus:x|Y]]",
      pattern: null,
    });
  });

  it("plain text is one text segment; empty is none", () => {
    expect(splitInlineMarkers("no markers")).toEqual([
      { type: "text", value: "no markers" },
    ]);
    expect(splitInlineMarkers("")).toEqual([]);
  });
});

describe("flattenInlineMarkers", () => {
  it("references read as their label, unknown markers stay raw", () => {
    expect(
      flattenInlineMarkers(
        "See [[entity:e9|Migrate billing]] and [[bogus:x|Y]]."
      )
    ).toBe("See Migrate billing and [[bogus:x|Y]].");
  });
});

describe("the ONE escape rule", () => {
  it("strips both brackets, keeps pipes, collapses whitespace", () => {
    expect(sanitizeMarkerLabel("[DRAFT] Q3\n plan | v2")).toBe(
      "DRAFT Q3 plan | v2"
    );
    expect(sanitizeMarkerLabel("  [[]]  ")).toBe("");
  });

  it("formatMarker round-trips any label through the grammar, and cannot be injected", () => {
    const label = "Weird [label] with | pipe and [[entity:x|y]]";
    const marker = formatMarker("automation", "a-1", label);
    const parsed = parseInlinePatterns(`see ${marker} now`).patterns;
    expect(parsed).toEqual([
      { kind: "automation", id: "a-1", label: sanitizeMarkerLabel(label) },
    ]);
    // The link text the renderer builds is balanced.
    expect(resolvePatternMarkers(marker)).toBe(
      `[${sanitizeMarkerLabel(label)}](automation://a-1)`
    );
  });

  it("the id cannot carry a delimiter", () => {
    expect(formatMarker("entity", "a|b]c:d", "L")).toBe("[[entity:abcd|L]]");
  });
});

// W5f F3: `[[view:ID]]` is TAUGHT (synap_create_document's description, the
// inline-patterns skill) yet the grammar required a label, so it rendered raw,
// uuid included. The label is optional; an unlabeled reference never reads as
// its id — the renderer resolves the name, plain text reads the kind's noun.
// The word is Cell (founder, 23 Nov 2026): `[[cell:<key>]]` is the marker,
// `[[widget:<key>]]` still reads, and both are the same reference.
describe("cell markers", () => {
  it("[[cell:…]] and [[widget:…]] parse to the same reference", () => {
    const cell = parseInlinePatterns(`[[cell:stat-card|Open deals]]`).patterns;
    expect(cell).toEqual([
      { kind: "widget", cellKey: "stat-card", label: "Open deals" },
    ]);
    expect(
      parseInlinePatterns(`[[widget:stat-card|Open deals]]`).patterns
    ).toEqual(cell);
  });

  it("a cell marker segments as a reference, never as raw text", () => {
    const [segment] = splitInlineMarkers(`see [[cell:stat-card]] here`).filter(
      (s) => s.type === "marker"
    );
    expect(segment?.type === "marker" && segment.pattern).toEqual({
      kind: "widget",
      cellKey: "stat-card",
      label: "",
    });
  });
});

describe("label-less markers", () => {
  const ID = "05bb6692-1c2d-4e5f-8a9b-0c1d2e3f4a5b";

  it("parse as a reference with an EMPTY label, never the id", () => {
    expect(parseInlinePatterns(`see [[view:${ID}]] now`).patterns).toEqual([
      { kind: "view", id: ID, label: "" },
    ]);
    expect(parseInlinePatterns(`[[widget:stat-card]]`).patterns).toEqual([
      { kind: "widget", cellKey: "stat-card", label: "" },
    ]);
  });

  it("become an empty-text chip link the renderer names, and a labelled one is unchanged", () => {
    expect(resolvePatternMarkers(`see [[view:${ID}]].`)).toBe(
      `see [](view://${ID}).`
    );
    expect(resolvePatternMarkers(`[[entity:e1|Alice]]`)).toBe(
      `[Alice](entity://e1)`
    );
    expect(resolvePatternMarkers(`[[run:r1]]`)).toBe(`[Run](run://r1)`);
  });

  it("flatten to the caller's noun (default: the kind word), never the id", () => {
    const text = `See [[view:${ID}]] and [[entity:e1|Alice]].`;
    expect(flattenInlineMarkers(text)).toBe("See view and Alice.");
    expect(flattenInlineMarkers(text, (k) => (k === "view" ? "View" : k))).toBe(
      "See View and Alice."
    );
    expect(flattenInlineMarkers(text)).not.toContain(ID);
  });

  it("plain text threads the caller's noun", () => {
    expect(
      markdownToPlainText(`Open [[view:${ID}]].`, { nounFor: () => "View" })
    ).toBe("Open View.");
  });

  it("commands without a label are not swallowed by the reference pass", () => {
    expect(resolvePatternMarkers("[[open:side]]")).toBe("[[open:side]]");
  });
});

// A document linked to another object as `[[<id>|Name]]` (no kind word) or
// `[[session:<id>|…]]` (a word no reference kind has) rendered raw or parsed
// to nothing: the id names an object, the renderer's lookup says which.
describe("type-less markers read as an object reference", () => {
  const ID = "3f2a91c4-7b10-4e55-9c02-8ad1f6e4b2d7";

  it("[[<uuid>|Name]] and [[<uuid>]] parse as `object`, an id in capitals too", () => {
    expect(
      parseInlinePatterns(`see [[${ID}|Q3 plan]] and [[${ID}]]`).patterns
    ).toEqual([
      { kind: "object", id: ID, label: "Q3 plan" },
      { kind: "object", id: ID, label: "" },
    ]);
    const upper = ID.toUpperCase();
    expect(parseInlinePatterns(`[[${upper}|A]]`).patterns).toEqual([
      { kind: "object", id: upper, label: "A" },
    ]);
  });

  it("the positioned match names the kind `object`, never undefined", () => {
    const [m] = matchInlinePatterns(`x [[${ID}|Ana]]`);
    expect([m?.[0], m?.[1], m?.[2], m?.[3], m?.index]).toEqual([
      `[[${ID}|Ana]]`,
      "object",
      ID,
      "Ana",
      2,
    ]);
  });

  it("a word that names no kind, in front of an id, is an object; in front of anything else it stays raw", () => {
    expect(parseInlinePatterns(`[[session:${ID}|Run 4]]`).patterns).toEqual([
      { kind: "object", id: ID, label: "Run 4" },
    ]);
    expect(splitInlineMarkers("[[bogus:x|Y]]")[0]).toMatchObject({
      pattern: null,
    });
  });

  it("only an id: wiki words, a short token and the colon form stay plain text", () => {
    for (const text of [
      "[[some wiki]]",
      "[[abc|x]]",
      `[[${ID}:x]]`,
      `[[${ID}-v2|x]]`,
      `[[${ID.slice(1)}|x]]`,
    ]) {
      expect(matchInlinePatterns(text), text).toEqual([]);
      expect(resolvePatternMarkers(text), text).toBe(text);
    }
  });

  it("typed markers are read exactly as before", () => {
    expect(
      parseInlinePatterns(`[[entity:${ID}|Ana]] [[doc:${ID}]]`).patterns
    ).toEqual([
      { kind: "entity", id: ID, label: "Ana" },
      { kind: "doc", id: ID, label: "" },
    ]);
  });

  it("render as an object:// reference: the label is the words, none when unlabelled", () => {
    expect(resolvePatternMarkers(`see [[${ID}|Q3 plan]] and [[${ID}]].`)).toBe(
      `see [Q3 plan](object://${ID}) and [](object://${ID}).`
    );
  });

  it("flatten to the label, else the caller's noun for `object` — never the id", () => {
    const text = `See [[${ID}|Q3 plan]] and [[${ID}]].`;
    expect(
      flattenInlineMarkers(text, (k) => (k === "object" ? "Object" : k))
    ).toBe("See Q3 plan and Object.");
    expect(flattenInlineMarkers(text)).not.toContain(ID);
  });
});

describe("isMarkerHref", () => {
  it("keeps every href resolvePatternMarkers emits", () => {
    const text =
      "[[view:v1]] [[entity:e1|A]] [[run:r1]] [[open:side|view:v1]] [[company:c1|Acme]] [[3f2a91c4-7b10-4e55-9c02-8ad1f6e4b2d7|B]]";
    const hrefs = [
      ...resolvePatternMarkers(text).matchAll(/\]\(([^)]*)\)/g),
    ].map((m) => m[1]!);
    expect(hrefs).toHaveLength(6);
    for (const href of hrefs) expect(isMarkerHref(href), href).toBe(true);
  });

  it("refuses script-capable and ordinary URLs", () => {
    for (const url of [
      "javascript://%0aalert(1)",
      "data://x",
      "vbscript://x",
      "view://",
      "https:x",
      "/path",
    ]) {
      expect(isMarkerHref(url), url).toBe(false);
    }
  });
});
