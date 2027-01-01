/**
 * Renderer content types (`content-types.ts`): one list derived from a
 * pack's `defaults` shape, what a pack declares, and what a subject is
 * drawn as.
 *
 * The build floor (`_Classified`) was seen failing: adding `card?: string`
 * to `RendererBundleDefaults` stops `tsc` with "Type 'true' is not
 * assignable to type 'never'" on `const _classified` (9 Dec 2026) until `card` joins
 * `RENDERER_SINGLE_CONTENT_TYPES`. This file cannot test a compile error;
 * the runtime test below pins the list against the defaults' known keys.
 */
import { describe, expect, it } from "vitest";
import type { RendererSubject } from "../renderer-resolution/index.js";
import {
  ENGINE_PAGE_DEFAULT_SLOTS,
  RENDERER_CONTENT_TYPES,
  isRendererContentType,
  packCellForContentType,
  packContentTypes,
  subjectContentType,
  viewContentType,
  type RendererBundleDefaults,
} from "./index.js";

const DEFAULTS: RendererBundleDefaults = {
  "entity-card": "card",
  document: "editor",
  playbook: "playbook",
  views: {
    table: "collection",
    calendar: "collection",
    kanban: "board",
    map: "",
  },
};

describe("the content types", () => {
  it("are every single key of the defaults, then views.<type>", () => {
    expect([...RENDERER_CONTENT_TYPES]).toEqual([
      "document",
      "slides",
      "page",
      "entity-card",
      "entity-detail",
      ...ENGINE_PAGE_DEFAULT_SLOTS,
      "command-bar",
    ]);
    expect(viewContentType("table")).toBe("views.table");
  });

  it("recognise a content type, and nothing else", () => {
    for (const t of ["document", "entity-card", "run", "views.table"]) {
      expect(isRendererContentType(t), t).toBe(true);
    }
    for (const t of ["views.", "views", "capability", "home", "", 3, null]) {
      expect(isRendererContentType(t), String(t)).toBe(false);
    }
  });
});

describe("what a pack declares", () => {
  it("lists only the keys with a cell: singles in order, then views sorted", () => {
    expect(packContentTypes(DEFAULTS)).toEqual([
      "document",
      "entity-card",
      "playbook",
      "views.calendar",
      "views.kanban",
      "views.table",
    ]);
    expect(packContentTypes({})).toEqual([]);
  });

  it("names the cell a pack declares for a type, or undefined", () => {
    expect(packCellForContentType(DEFAULTS, "views.kanban")).toBe("board");
    expect(packCellForContentType(DEFAULTS, "document")).toBe("editor");
    expect(packCellForContentType(DEFAULTS, "views.map")).toBeUndefined();
    expect(packCellForContentType(DEFAULTS, "views.")).toBeUndefined();
    expect(packCellForContentType(DEFAULTS, "entity-detail")).toBeUndefined();
    // A key that is no content type, even one an object might carry.
    expect(packCellForContentType(DEFAULTS, "views")).toBeUndefined();
    expect(packCellForContentType(DEFAULTS, "toString")).toBeUndefined();
  });
});

describe("what a subject is drawn as", () => {
  it("a view, a document, a record slot, an engine page; never a Home or a capability", () => {
    const cases: Array<[RendererSubject, string | null]> = [
      [{ kind: "view", viewId: "v", viewType: "table" }, "views.table"],
      [
        { kind: "document", documentId: "d", documentType: "markdown" },
        "document",
      ],
      // What is edited by hand is its own content type, whatever its page's type is.
      [
        {
          kind: "document",
          documentId: "d",
          documentType: "html",
          edits: "slides",
        },
        "slides",
      ],
      [
        {
          kind: "document",
          documentId: "d",
          documentType: "html",
          edits: "page",
        },
        "page",
      ],
      [
        {
          kind: "entity",
          slot: "entity-card",
          entityId: "e",
          profileSlug: "task",
        },
        "entity-card",
      ],
      [
        {
          kind: "entity",
          slot: "entity-detail",
          entityId: "e",
          profileSlug: "task",
        },
        "entity-detail",
      ],
      [
        {
          kind: "engine",
          objectKind: "playbook",
          slot: "detail",
          objectId: "p",
        },
        "playbook",
      ],
      [
        {
          kind: "engine",
          objectKind: "capability",
          slot: "detail",
          objectId: "c",
        },
        null,
      ],
      [{ kind: "home", of: "workspace", id: "w" }, null],
      [{ kind: "host-slot", slot: "command-bar" }, "command-bar"],
    ];
    for (const [subject, type] of cases) {
      expect(subjectContentType(subject), JSON.stringify(subject)).toBe(type);
    }
  });
});
