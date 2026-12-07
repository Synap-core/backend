import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import {
  pageSecondary,
  pageSpaceWord,
  pageTitle,
  pagesFilterInput,
  type AdminPageRow,
} from "./pages-model";

const WORDS = {
  html: "HTML artifact",
  document: "Document",
  podWide: "Pod-wide",
  attachedTo: (n: number) => `attached to ${n} objects`,
  notAttached: "not attached",
  changed: (when: string) => `changed ${when}`,
};

const row = (over: Partial<AdminPageRow>): AdminPageRow => ({
  id: "d1",
  title: "Launch page",
  type: "html",
  workspaceId: "w1",
  workspaceName: "Sales",
  updatedAt: null,
  attachedCount: 0,
  ...over,
});

describe("pageSecondary", () => {
  it("says its type, space, attachment and age", () => {
    expect(pageSecondary(row({ attachedCount: 2 }), "2h ago", WORDS)).toBe(
      "HTML artifact · Sales · attached to 2 objects · changed 2h ago"
    );
    expect(
      pageSecondary(
        row({ type: "markdown", workspaceId: null, workspaceName: null }),
        "today",
        WORDS
      )
    ).toBe("Document · Pod-wide · not attached · changed today");
  });
});

describe("pageTitle", () => {
  it("never draws an empty title", () => {
    expect(pageTitle(row({ title: "  " }), "Untitled page")).toBe(
      "Untitled page"
    );
  });
});

describe("pagesFilterInput", () => {
  it("maps the chips onto the door's fields, nothing when unset", () => {
    expect(pagesFilterInput({ type: null, attached: null })).toEqual({});
    expect(pagesFilterInput({ type: "html", attached: "no" })).toEqual({
      type: "html",
      attached: false,
    });
    expect(pagesFilterInput({ type: "document", attached: "yes" })).toEqual({
      type: "document",
      attached: true,
    });
  });
});

describe("catalogs", () => {
  it("French has every English key, with the same placeholders", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});

describe("a page's space, in words (code review U5)", () => {
  const W = { podWide: "Pod-wide", failed: "Failed", unknown: "Unknown" };
  const spaces = (
    over: Partial<{
      data: { id: string; name: string }[];
      isLoading: boolean;
      isError: boolean;
    }> = {}
  ) => ({
    data: undefined,
    isLoading: false,
    isError: false,
    ...over,
  });

  it("says pod-wide only for a page that lives in no space", () => {
    expect(pageSpaceWord(null, { row: null, spaces: spaces() }, W)).toBe(
      "Pod-wide"
    );
  });

  it("never says pod-wide for a page in a space whose name is not read", () => {
    expect(
      pageSpaceWord(
        "ws-1",
        { row: null, spaces: spaces({ isLoading: true }) },
        W
      )
    ).toBe("…");
    expect(
      pageSpaceWord("ws-1", { row: null, spaces: spaces({ isError: true }) }, W)
    ).toBe("Failed");
    expect(
      pageSpaceWord("ws-1", { row: null, spaces: spaces({ data: [] }) }, W)
    ).toBe("Unknown");
  });

  it("names the space from the list row, else from the spaces list", () => {
    expect(
      pageSpaceWord(
        "ws-1",
        {
          row: { workspaceId: "ws-1", workspaceName: "Sales" },
          spaces: spaces({ isError: true }),
        },
        W
      )
    ).toBe("Sales");
    expect(
      pageSpaceWord(
        "ws-1",
        { row: null, spaces: spaces({ data: [{ id: "ws-1", name: "Ops" }] }) },
        W
      )
    ).toBe("Ops");
  });
});
