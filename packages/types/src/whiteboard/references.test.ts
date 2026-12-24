import { describe, expect, it } from "vitest";
import {
  boardBodyReferences,
  boardContentReferences,
  boardRecordReference,
  boardReferences,
  boardWrittenText,
} from "./references.js";

const PAGE = "11111111-1111-4111-8111-111111111111";
const at = { typeName: "shape", x: 1, y: 2, parentId: "page:p", meta: {} };
const BOARD = {
  "page:p": { typeName: "page", id: "page:p", name: "Page 1" },
  "shape:card": {
    ...at,
    id: "shape:card",
    type: "entityCard",
    props: {
      w: 240,
      h: 160,
      entityId: "e1",
      entityType: "person",
      profileId: "p1",
      brandColor: "#123456",
      title: "COPY name",
      properties: { salary: "COPY field" },
      status: "COPY status",
      updatedAt: "COPY date",
      brandMeta: { voice: "COPY voice" },
    },
  },
  "shape:view": {
    ...at,
    id: "shape:view",
    type: "view",
    props: { w: 6, h: 4, viewId: "v1", viewType: "COPY", title: "COPY view" },
  },
  "shape:board": {
    ...at,
    id: "shape:board",
    type: "boardCard",
    props: { w: 280, h: 120, viewId: "v2", title: "COPY board" },
  },
  "shape:page": {
    ...at,
    id: "shape:page",
    type: "cell",
    props: {
      cellInstanceId: "c1",
      cellKey: "html-embed",
      cellProps: JSON.stringify({ sourceDocumentId: PAGE, url: "COPY url" }),
      title: "COPY page",
    },
  },
  "shape:inline": {
    ...at,
    id: "shape:inline",
    type: "cell",
    props: { cellKey: "stat-card", cellProps: '{"metric":"m"}', title: "COPY" },
  },
  "shape:slide": {
    ...at,
    id: "shape:slide",
    type: "artboard",
    props: { presetId: "slide-16-9", pageIndex: 3, title: "COPY slide" },
  },
  "shape:slide-page": {
    ...at,
    id: "shape:slide-page",
    parentId: "shape:slide",
    type: "cell",
    props: { cellInstanceId: "c2", cellKey: "html-embed", title: "COPY slide" },
  },
};
const WRITTEN = {
  "shape:sticky": {
    ...at,
    type: "sticky",
    props: { content: "Call Bob", color: "yellow" },
  },
  "shape:text": { ...at, type: "text", props: { text: "A title" } },
  "shape:section": { ...at, type: "frame", props: { name: "Next week" } },
  "shape:typed": {
    ...at,
    type: "artboard",
    props: { presetId: "slide-16-9", pageIndex: 1, title: "My own title" },
  },
  "shape:draft": {
    ...at,
    type: "entityCard",
    props: { entityId: "pending-1", entityType: "note", title: "Being typed" },
  },
};

describe("a board as references", () => {
  it("keeps what each thing is and where, and no copy of it", () => {
    const out = boardReferences(BOARD) as typeof BOARD;
    expect(JSON.stringify(out)).not.toContain("COPY");
    expect(out["shape:card"]).toEqual({
      ...at,
      id: "shape:card",
      type: "entityCard",
      props: {
        w: 240,
        h: 160,
        entityId: "e1",
        entityType: "person",
        profileId: "p1",
        brandColor: "#123456",
      },
    });
    expect(out["shape:view"].props).toEqual({ w: 6, h: 4, viewId: "v1" });
    expect(out["shape:page"].props.cellProps).toBe(
      JSON.stringify({ sourceDocumentId: PAGE })
    );
    // No instance to read them from: the settings are the board's own.
    expect(out["shape:inline"].props.cellProps).toBe('{"metric":"m"}');
    expect(out["shape:slide"].props.title).toBe("Slide 3");
  });

  it.each([
    ["a web page, http(s)", "iframe-embed", "https://example.com/a", true],
    [
      "a web page, any other address",
      "iframe-embed",
      "data:text/html,x",
      false,
    ],
    [
      "another cell's setting of that name",
      "chart-line",
      "https://example.com/a",
      false,
    ],
  ])("keeps an address: %s", (_what, cellKey, url, kept) => {
    const props = {
      cellInstanceId: "c1",
      cellKey,
      cellProps: JSON.stringify({ url, title: "COPY" }),
    };
    const out = boardRecordReference({ ...at, type: "cell", props });
    expect(JSON.parse(out.props.cellProps)).toEqual(kept ? { url } : {});
  });

  it("leaves everything a person wrote, record for record", () => {
    expect(boardReferences(WRITTEN)).toEqual(WRITTEN);
  });

  it("changes nothing it was given, and is the same twice", () => {
    const before = JSON.stringify(BOARD);
    const once = boardReferences(BOARD);
    expect(JSON.stringify(BOARD)).toBe(before);
    expect(boardReferences(once)).toEqual(once);
  });

  it("reads every shape a stored body takes", () => {
    for (const content of [
      { store: BOARD },
      { version: 2, category: "canvas", store: BOARD, elements: [] },
      { store: { store: BOARD, schema: { v: 1 } } },
      BOARD,
    ]) {
      const out = JSON.stringify(boardContentReferences(content));
      expect(out).not.toContain("COPY");
      expect(out).toContain('"entityId":"e1"');
    }
    expect(boardContentReferences(null)).toEqual({});
    expect(boardRecordReference(null)).toBeNull();
  });

  it("a body it cannot read is never handed on as it is", () => {
    expect(boardBodyReferences("yjs:AAAA COPY")).toBe("{}");
    expect(boardBodyReferences("not json COPY")).toBe("{}");
  });

  it("the text for search is what people wrote", () => {
    const body = JSON.stringify({ store: { ...BOARD, ...WRITTEN } });
    const text = boardWrittenText(body);
    for (const own of ["Call Bob", "A title", "Next week", "My own title"])
      expect(text).toContain(own);
    expect(text).not.toMatch(/COPY|Being typed/);
    expect(boardWrittenText("yjs:AAAA")).toBe("");
  });
});
