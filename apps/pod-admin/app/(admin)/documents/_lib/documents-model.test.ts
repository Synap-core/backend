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
  documentSpaceWord,
  documentsFiltersFrom,
  documentsListInput,
  documentsListState,
  hasDocumentsFilters,
  nextDocumentsCursor,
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
  it("opens on a space id and a type the read takes", () => {
    expect(
      documentsFiltersFrom(new URLSearchParams(`space=${SPACE}&type=html`))
    ).toEqual({ space: SPACE, type: "html" });
  });

  it("ignores anything else", () => {
    expect(
      documentsFiltersFrom(new URLSearchParams("space=../x&type=exe"))
    ).toEqual({ space: null, type: null });
    expect(documentsFiltersFrom(null)).toEqual({ space: null, type: null });
  });
});

describe("documentsListInput", () => {
  it("asks a page and its count, with no filter when none is set", () => {
    expect(documentsListInput(NONE)).toEqual({
      limit: DOCUMENTS_LIMIT,
      withTotal: true,
    });
    expect(hasDocumentsFilters(NONE)).toBe(false);
  });

  it("passes each filter set, as the door names it", () => {
    const filters = {
      search: "brief",
      space: SPACE,
      type: "markdown" as const,
    };
    expect(documentsListInput(filters)).toEqual({
      limit: DOCUMENTS_LIMIT,
      withTotal: true,
      search: "brief",
      workspaceId: SPACE,
      type: "markdown",
    });
    expect(hasDocumentsFilters(filters)).toBe(true);
    expect(hasDocumentsFilters({ ...NONE, search: "x" })).toBe(true);
  });
});

describe("nextDocumentsCursor", () => {
  it("starts the next page where the last ended, and stops at the end", () => {
    expect(
      nextDocumentsCursor({
        pagination: { hasMore: true, offset: 25, limit: 25 },
      })
    ).toBe(50);
    expect(
      nextDocumentsCursor({
        pagination: { hasMore: false, offset: 25, limit: 25 },
      })
    ).toBeUndefined();
  });
});

describe("a row's words", () => {
  const words = { podWide: "Pod-wide", unknown: "Unknown", failed: "Failed" };

  it("names the space, says pod-wide, and says why a name is missing", () => {
    const ready = {
      state: "ready" as const,
      names: new Map([[SPACE, "Sales"]]),
    };
    expect(documentSpaceWord(SPACE, ready, words)).toBe("Sales");
    expect(documentSpaceWord(null, ready, words)).toBe("Pod-wide");
    expect(documentSpaceWord("other", ready, words)).toBe("Unknown");
    expect(documentSpaceWord(SPACE, { state: "failed" }, words)).toBe("Failed");
    expect(documentSpaceWord(SPACE, { state: "loading" }, words)).toBeNull();
  });

  it("translates every word", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});
