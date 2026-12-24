/**
 * Data › Documents' rules: a failed read is never an empty list, a failed
 * refresh or "Load more" keeps the rows, a link opens the list on a real
 * space or type only, the one read asks the count with the filters set,
 * and the next page starts where the last one ended.
 */
import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import {
  DOCUMENTS_LIMIT,
  canCreateDocumentIn,
  distinctById,
  documentSpaceWord,
  documentsFiltersFrom,
  documentsPageQuery,
  documentsListState,
  hasDocumentsFilters,
  nextDocumentsCursor,
  presetTypes,
} from "./documents-model";

const SPACE = "aaaaaaaa-0000-4000-8000-000000000001";
const NONE = { search: "", space: null, type: null } as const;

describe("documentsListState", () => {
  const base = {
    isError: false,
    hasData: true,
    nextPageFailed: false,
    rowCount: 3,
    filtered: false,
  };

  it("says a failed read of a list never answered is a failure, never an empty list", () => {
    for (const filtered of [false, true]) {
      expect(
        documentsListState({
          ...base,
          hasData: false,
          rowCount: 0,
          isError: true,
          filtered,
        })
      ).toBe("failed");
    }
  });

  it("waits while this list was not answered yet", () => {
    expect(documentsListState({ ...base, hasData: false, rowCount: 0 })).toBe(
      "loading"
    );
  });

  it("keeps the rows when a refresh fails (partial), or Load more fails", () => {
    expect(documentsListState({ ...base, isError: true })).toBe("partial");
    expect(
      documentsListState({ ...base, isError: true, nextPageFailed: true })
    ).toBe("moreFailed");
  });

  it("tells no match from no documents at all", () => {
    expect(documentsListState({ ...base, rowCount: 0, filtered: true })).toBe(
      "noMatch"
    );
    expect(documentsListState({ ...base, rowCount: 0 })).toBe("empty");
    expect(documentsListState(base)).toBe("rows");
  });
});

describe("documentsFiltersFrom", () => {
  it("opens on a space id and a type the read takes (Text or File)", () => {
    expect(
      documentsFiltersFrom(new URLSearchParams(`space=${SPACE}&type=file`))
    ).toEqual({ space: SPACE, type: "file" });
    expect(documentsFiltersFrom(new URLSearchParams("type=text"))).toEqual({
      space: null,
      type: "text",
    });
    // An old link said `markdown` for Text.
    expect(documentsFiltersFrom(new URLSearchParams("type=markdown"))).toEqual({
      space: null,
      type: "text",
    });
  });

  it("does not open Documents on html: that is the Pages list's", () => {
    expect(documentsFiltersFrom(new URLSearchParams("type=html"))).toEqual({
      space: null,
      type: null,
    });
  });

  it("ignores anything else", () => {
    expect(
      documentsFiltersFrom(new URLSearchParams("space=../x&type=exe"))
    ).toEqual({ space: null, type: null });
    expect(documentsFiltersFrom(null)).toEqual({ space: null, type: null });
  });
});

describe("documentsPageQuery", () => {
  it("asks a page and its count, every format but html when no filter is set", () => {
    expect(documentsPageQuery(NONE)).toEqual({
      limit: DOCUMENTS_LIMIT,
      withTotal: true,
      types: ["markdown", "text", "code", "pdf", "docx"],
    });
    expect(hasDocumentsFilters(NONE)).toBe(false);
  });

  it("asks the Pages preset for html alone, whatever the chip says", () => {
    expect(documentsPageQuery(NONE, "pages")).toEqual({
      limit: DOCUMENTS_LIMIT,
      withTotal: true,
      type: "html",
    });
    expect(
      documentsPageQuery({ ...NONE, type: "file" }, "pages")
    ).toMatchObject({ type: "html" });
    expect(
      documentsPageQuery({ ...NONE, type: "file" }, "pages")
    ).not.toHaveProperty("types");
  });

  it("never lets Documents read html, under any chip", () => {
    for (const type of [null, "text", "file"] as const) {
      const q = documentsPageQuery({ ...NONE, type });
      expect(q.types, String(type)).not.toContain("html");
      expect(q.type, String(type)).toBeUndefined();
    }
    expect(presetTypes("documents", "text")).toEqual({
      types: ["markdown", "text"],
    });
    expect(presetTypes("documents", "file")).toEqual({
      types: ["code", "pdf", "docx"],
    });
  });

  it("passes each filter set, as the door names it", () => {
    const filters = {
      search: "brief",
      space: SPACE,
      type: "text" as const,
    };
    expect(documentsPageQuery(filters)).toEqual({
      limit: DOCUMENTS_LIMIT,
      withTotal: true,
      search: "brief",
      workspaceId: SPACE,
      types: ["markdown", "text"],
    });
    expect(hasDocumentsFilters(filters)).toBe(true);
    expect(hasDocumentsFilters({ ...NONE, search: "x" })).toBe(true);
  });
});

describe("nextDocumentsCursor", () => {
  const last = {
    id: "dddddddd-0000-4000-8000-000000000004",
    updatedAt: new Date("2026-12-16T10:00:00.123Z"),
  };
  it("names the last row drawn (a keyset), and stops at the end", () => {
    expect(
      nextDocumentsCursor({
        pagination: { hasMore: true },
        documents: [{ id: "x", updatedAt: new Date() }, last],
      })
    ).toBe(`2026-12-16T10:00:00.123Z|${last.id}`);
    expect(
      nextDocumentsCursor({ pagination: { hasMore: false }, documents: [last] })
    ).toBeUndefined();
    expect(
      nextDocumentsCursor({ pagination: { hasMore: true }, documents: [] })
    ).toBeUndefined();
  });
});

describe("distinctById", () => {
  it("keeps each row once, in its first place", () => {
    expect(
      distinctById([{ id: "a" }, { id: "b" }, { id: "a" }]).map((r) => r.id)
    ).toEqual(["a", "b"]);
  });
});

describe("canCreateDocumentIn", () => {
  const ready = {
    state: "ready" as const,
    names: new Map<string, string>(),
    roles: new Map<string, string | null>([
      ["edit", "editor"],
      ["view", "viewer"],
      ["seen", null],
    ]),
  };
  it("writes outside every space, or where the role writes", () => {
    expect(canCreateDocumentIn(null, ready)).toBe(true);
    expect(canCreateDocumentIn("edit", ready)).toBe(true);
  });
  it("draws no button for a viewer, a space only seen, or roles not read", () => {
    expect(canCreateDocumentIn("view", ready)).toBe(false);
    expect(canCreateDocumentIn("seen", ready)).toBe(false);
    expect(canCreateDocumentIn("other", ready)).toBe(false);
    expect(canCreateDocumentIn("edit", { state: "loading" })).toBe(false);
    expect(canCreateDocumentIn("edit", { state: "failed" })).toBe(false);
  });
});

describe("a row's words", () => {
  const words = {
    noSpace: "Not in a space",
    unknown: "Unknown",
    failed: "Failed",
  };

  it("names the space, says not in a space, and says why a name is missing", () => {
    const ready = {
      state: "ready" as const,
      names: new Map([[SPACE, "Sales"]]),
      roles: new Map<string, string | null>(),
    };
    expect(documentSpaceWord(SPACE, ready, words)).toBe("Sales");
    expect(documentSpaceWord(null, ready, words)).toBe("Not in a space");
    expect(documentSpaceWord("other", ready, words)).toBe("Unknown");
    expect(documentSpaceWord(SPACE, { state: "failed" }, words)).toBe("Failed");
    expect(documentSpaceWord(SPACE, { state: "loading" }, words)).toBeNull();
  });

  it("translates every word", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});
