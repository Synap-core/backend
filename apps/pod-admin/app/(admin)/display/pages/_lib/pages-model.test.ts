import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import {
  SOURCE_CANDIDATES_MAX,
  openLinkIds,
  sourceCandidates,
  sourceDocumentOf,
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

describe("a page's source document (reports/markdown-first: linked both ways)", () => {
  const PAGE = "aaaaaaaa-0000-4000-8000-000000000001";
  const MD = "bbbbbbbb-0000-4000-8000-000000000002";
  const SESSION = "cccccccc-0000-4000-8000-000000000003";
  const html = [
    `<a href="https://pod.example.live/open/${SESSION}">Wave session</a>`,
    `<a href="/open/document/${MD.toUpperCase()}">Source</a>`,
    `<a href="/open/${PAGE}">this page</a>`,
    `<a href="/open/${MD}">again</a>`,
  ].join("");

  it("reads the documents a page links, in order, once each, never itself", () => {
    expect(openLinkIds(html)).toEqual([SESSION, MD, PAGE]);
    expect(sourceCandidates(html, PAGE)).toEqual({
      ids: [SESSION, MD],
      more: false,
    });
    const many = Array.from(
      { length: SOURCE_CANDIDATES_MAX + 3 },
      (_, i) =>
        `/open/${String(i).padStart(8, "0")}-0000-4000-8000-000000000000`
    ).join(" ");
    const capped = sourceCandidates(many, PAGE);
    expect(capped.ids).toHaveLength(SOURCE_CANDIDATES_MAX);
    expect(capped.more).toBe(true);
    expect(sourceCandidates("<p>no links</p>", PAGE)).toEqual({
      ids: [],
      more: false,
    });
  });

  it("finds the linked document that links the page back", () => {
    expect(
      sourceDocumentOf(
        [
          { id: SESSION, state: "absent" },
          {
            id: MD,
            state: "ok",
            title: "Brief",
            content: `# Brief\n\nHTML view: /open/${PAGE}`,
          },
        ],
        PAGE
      )
    ).toEqual({ state: "found", id: MD, title: "Brief" });
  });

  it("never calls a one-way link a source", () => {
    expect(
      sourceDocumentOf(
        [{ id: MD, state: "ok", title: "Brief", content: "# Brief" }],
        PAGE
      )
    ).toEqual({ state: "none" });
    expect(sourceDocumentOf([], PAGE)).toEqual({ state: "none" });
  });

  it("waits on a read in flight and says a failed read failed, never none", () => {
    expect(
      sourceDocumentOf(
        [
          { id: SESSION, state: "loading" },
          { id: MD, state: "ok", title: null, content: "" },
        ],
        PAGE
      )
    ).toEqual({ state: "loading" });
    expect(
      sourceDocumentOf(
        [
          { id: SESSION, state: "failed" },
          { id: MD, state: "absent" },
        ],
        PAGE
      )
    ).toEqual({ state: "failed" });
  });

  it("never says none when it could not check every link", () => {
    const oneWay = { id: MD, state: "ok" as const, title: null, content: "" };
    // More links than were read: unknown, not none.
    expect(sourceDocumentOf([oneWay], PAGE, { more: true })).toEqual({
      state: "unknown",
      why: "more",
    });
    // A linked document the viewer may not read may be the source.
    expect(
      sourceDocumentOf([oneWay, { id: SESSION, state: "hidden" }], PAGE)
    ).toEqual({ state: "unknown", why: "hidden" });
    // Every link read, none links back: none.
    expect(sourceDocumentOf([oneWay], PAGE, { more: false })).toEqual({
      state: "none",
    });
  });
});
