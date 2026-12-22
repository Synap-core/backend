/**
 * Data › Documents as drawn: each state says what it is (a FAILED read is
 * the error with Try again, never "No documents yet"; a failed refresh or Load
 * more keeps the rows; a change of filters draws no old rows), each row is
 * one door to the document's page, the page asks `documents.list` with the
 * filters of its address as an infinite list with no placeholder, and the
 * default state holds ONE filled act, "New document". The Pages preset of
 * the same component asks for html alone, draws no Type chip and no act to
 * make a blank page (nothing can edit one), and invites the person to ask
 * their AI when it is empty.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SPACE = "aaaaaaaa-0000-4000-8000-000000000001";
const DOC_A = "11111111-0000-4000-8000-000000000001";
const DOC_B = "22222222-0000-4000-8000-000000000002";
const VIEWED = "bbbbbbbb-0000-4000-8000-000000000002";

type Read = {
  isLoading: boolean;
  isError: boolean;
  isFetchNextPageError?: boolean;
  hasNextPage?: boolean;
  error: unknown;
  data: unknown;
};

const h = vi.hoisted(() => ({
  search: "",
  list: null as unknown as Read,
  spaces: null as unknown as Read,
  asked: [] as unknown[],
  options: [] as Record<string, unknown>[],
  modes: undefined as unknown,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/documents",
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      preferences: {
        getViewModes: { setData: vi.fn(), invalidate: vi.fn() },
      },
    }),
    preferences: {
      getViewModes: { useQuery: () => ({ data: h.modes }) },
      updateViewMode: { useMutation: () => ({ mutate: vi.fn() }) },
    },
    documents: {
      list: {
        useInfiniteQuery: (
          input: unknown,
          options: Record<string, unknown>
        ) => {
          h.asked.push(input);
          h.options.push(options);
          return {
            isFetchNextPageError: false,
            hasNextPage: false,
            isFetchingNextPage: false,
            ...h.list,
            refetch: () => {},
            fetchNextPage: () => {},
          };
        },
      },
      create: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
    },
    workspaces: {
      list: { useQuery: () => ({ ...h.spaces, refetch: () => {} }) },
    },
  },
}));

import { en as displayEn } from "../../display/_lib/copy";
import { en, fr as frCatalog } from "./copy";
import { en as hubEn } from "../../components/section-hub-copy";
import { GALLERY_GRID } from "../../components/gallery-card";
import { DocumentsPage } from "./documents-page";

const ROWS = [
  {
    id: DOC_A,
    title: "Launch brief",
    type: "markdown",
    workspaceId: SPACE,
    updatedAt: new Date("2026-12-16T10:00:00Z"),
  },
  {
    id: DOC_B,
    title: "Launch deck",
    type: "pdf",
    workspaceId: null,
    updatedAt: new Date("2026-12-15T10:00:00Z"),
  },
];
const page = (rows: unknown[], total = rows.length) => ({
  documents: rows,
  total: rows.length,
  pagination: { hasMore: false, limit: 25, offset: 0, total },
});
const answered = (rows: unknown[]): Read => ({
  isLoading: false,
  isError: false,
  error: null,
  data: { pages: [page(rows)], pageParams: [null] },
});
const failedFirst: Read = {
  isLoading: false,
  isError: true,
  // An opaque failure: no reason a person could read.
  error: new Error("ECONNRESET"),
  data: undefined,
};
const draw = () => renderToStaticMarkup(<DocumentsPage />);
const drawPages = () => renderToStaticMarkup(<DocumentsPage preset="pages" />);
const count = (html: string, text: string) => html.split(text).length - 1;

beforeEach(() => {
  // The person's saved choice: the list, so the rows below are the rows.
  h.modes = { display: "list" };
  h.search = "";
  h.asked = [];
  h.options = [];
  h.list = answered(ROWS);
  h.spaces = {
    isLoading: false,
    isError: false,
    error: null,
    data: [
      { id: SPACE, name: "Sales", role: "editor" },
      { id: VIEWED, name: "Board", role: "viewer" },
    ],
  };
});

describe("DocumentsPage", () => {
  it("draws a failed read as the error with Try again, never as an empty list", () => {
    h.list = failedFirst;
    const html = draw();
    expect(html).toContain(en["list.failed"]);
    expect(html).toContain('role="alert"');
    expect(html).toContain(">Try again<");
    expect(html).not.toContain(en["list.empty"]);
    expect(html).not.toContain(en["list.noMatch"]);
  });

  it("keeps no old rows across a change of filters: the list has no placeholder", () => {
    draw();
    for (const options of h.options) {
      expect(options).not.toHaveProperty("placeholderData");
    }
    // A failed read after a filter change is this list's first answer:
    // FAILED with Try again, never the previous filter's rows as "partial".
    h.search = "type=file";
    h.list = failedFirst;
    const html = draw();
    expect(html).toContain(en["list.failed"]);
    expect(html).not.toContain(en["list.partial"]);
    expect(html).not.toContain("Launch brief");
  });

  it("draws the loading shape, no state word, while this list is on its way", () => {
    h.list = { isLoading: true, isError: false, error: null, data: undefined };
    const html = draw();
    for (const k of ["list.failed", "list.empty", "list.noMatch"] as const) {
      expect(html).not.toContain(en[k]);
    }
    expect(html).not.toContain("Launch brief");
    expect(html).toContain("shimmer-pulse");
  });

  it("keeps the rows read last time when a refresh fails, and says so", () => {
    h.list = { ...answered(ROWS), isError: true, error: new Error("x") };
    const html = draw();
    expect(html).toContain("Launch brief");
    expect(html).toContain(en["list.partial"]);
    expect(html).not.toContain(en["list.failed"]);
  });

  it("keeps the rows when Load more fails, and offers to try again", () => {
    h.list = {
      ...answered(ROWS),
      isError: true,
      isFetchNextPageError: true,
      error: new Error("x"),
    };
    const html = draw();
    expect(html).toContain("Launch brief");
    expect(html).toContain(en["list.moreFailed"]);
    expect(html).toContain(">Try again<");
  });

  it("offers Load more while there is a next page", () => {
    h.list = { ...answered(ROWS), hasNextPage: true };
    expect(draw()).toContain(">Load more<");
  });

  it("invites to write the first document when there is none", () => {
    h.list = answered([]);
    const html = draw();
    expect(html).toContain(en["list.empty"]);
    expect(html).toContain(`>${en["list.emptyAct"]}<`);
    expect(html).not.toContain(en["list.clear"]);
  });

  it("offers Clear filters when the filters match nothing", () => {
    h.search = "type=file";
    h.list = answered([]);
    const html = draw();
    expect(html).toContain(en["list.noMatch"]);
    expect(html).toContain(`>${en["list.clear"]}<`);
    expect(html).not.toContain(en["list.empty"]);
  });

  it("makes each row one door to its document's page, with its space, format and change", () => {
    const html = draw();
    expect(count(html, `href="/open/document/${DOC_A}"`)).toBe(1);
    expect(count(html, `href="/open/document/${DOC_B}"`)).toBe(1);
    expect(html).toContain("Sales");
    // A document outside every space is its owner's: never "pod-wide".
    expect(html).toContain(">Not in a space<");
    expect(html).not.toContain("Pod-wide");
    // The vocabulary's words for the formats.
    expect(html).toContain(">Text<");
    expect(html).toContain(">PDF<");
    // HTML pages are the Pages list's, never named here.
    expect(html).not.toContain(">HTML artifact<");
    expect(html).toContain(hubEn["page.documents"]);
  });

  it("says a space's name could not be read, never a raw id", () => {
    h.spaces = {
      isLoading: false,
      isError: true,
      error: new Error("x"),
      data: undefined,
    };
    const html = draw();
    expect(html).toContain(en["row.spaceFailed"]);
    expect(html).not.toContain(`>${SPACE}<`);
  });

  it("asks the list with its count and the filters of its address", () => {
    h.search = `space=${SPACE}&type=file`;
    draw();
    expect(h.asked.at(-1)).toEqual({
      limit: 25,
      withTotal: true,
      workspaceId: SPACE,
      types: ["code", "pdf", "docx"],
    });
  });

  it("asks for everything but html when no type is chosen", () => {
    draw();
    expect(h.asked.at(-1)).toEqual({
      limit: 25,
      withTotal: true,
      types: ["markdown", "text", "code", "pdf", "docx"],
    });
  });

  it("offers Text and File on the Type chip, and no html option", () => {
    const html = draw();
    expect(html).toContain(
      `aria-label="${en["filter.type"]}: ${en["filter.type.all"]}"`
    );
    expect(html).not.toContain(">HTML artifact<");
  });

  it("holds one filled act, New document, in every state", () => {
    for (const list of [answered(ROWS), answered([]), failedFirst]) {
      h.list = list;
      const html = draw();
      expect(count(html, `>${en["new.label"]}<`)).toBe(1);
      expect(count(html, "bg-primary")).toBeLessThanOrEqual(1);
    }
  });

  it("draws each row once, even when two pages answer the same one", () => {
    h.list = {
      isLoading: false,
      isError: false,
      error: null,
      data: { pages: [page(ROWS), page([ROWS[1]])], pageParams: [null, "x"] },
    };
    expect(count(draw(), `href="/open/document/${DOC_B}"`)).toBe(1);
  });

  it("draws no New document in a space the person only views", () => {
    h.search = `space=${VIEWED}`;
    h.list = answered([]);
    const html = draw();
    expect(html).not.toContain(`>${en["new.label"]}<`);
    expect(html).not.toContain(`>${en["list.emptyAct"]}<`);
    // In a space they edit, it is there.
    h.search = `space=${SPACE}`;
    expect(draw()).toContain(`>${en["new.label"]}<`);
  });

  it("says why a read failed when the pod said, never that it did not answer", () => {
    h.list = {
      ...failedFirst,
      error: new Error("You cannot read documents in this space"),
    };
    const html = draw();
    expect(html).toContain(
      "Couldn’t read your documents (You cannot read documents in this space). Nothing was changed."
    );
    expect(html).not.toContain("did not answer");
  });

  it("says the spaces could not be read, with Try again, never an empty Space chip", () => {
    h.spaces = {
      isLoading: false,
      isError: true,
      error: new Error("x"),
      data: undefined,
    };
    const html = draw();
    expect(html).toContain(
      `${en["filter.space.failed"]} · ${en["filter.space.retry"]}`
    );
    expect(html).not.toContain(
      `${en["filter.space"]}: ${en["filter.space.all"]}`
    );
  });
});

describe("DocumentsPage as a grid or a list", () => {
  const GRID = GALLERY_GRID;
  const pressed = (html: string, label: string) =>
    new RegExp(
      `<button[^>]*aria-label="${label}"[^>]*aria-pressed="true"`
    ).test(html) ||
    new RegExp(
      `<button[^>]*aria-pressed="true"[^>]*aria-label="${label}"`
    ).test(html);

  it("draws a grid of cards until the person chose, from the Display preference", () => {
    h.modes = undefined;
    const html = draw();
    expect(html).toContain(GRID);
    expect(pressed(html, displayEn["layout.gallery"])).toBe(true);
    // A card: title, the type's word, the space as its own door, when it changed.
    expect(html).toContain("Launch brief");
    expect(html).toContain(">Text<");
    expect(html).toContain(">PDF<");
    // HTML pages are the Pages list's, never named here.
    expect(html).not.toContain(">HTML artifact<");
    expect(count(html, `href="/open/workspace/${SPACE}"`)).toBe(1);
    expect(count(html, `href="/open/document/${DOC_A}"`)).toBe(1);
    expect(count(html, `href="/open/document/${DOC_B}"`)).toBe(1);
    expect(html).not.toContain(en["col.title"]);
  });

  it("draws the list, with its columns, when the person chose the list", () => {
    h.modes = { display: "list" };
    const html = draw();
    expect(html).not.toContain(GRID);
    expect(pressed(html, displayEn["layout.list"])).toBe(true);
    expect(html).toContain(en["col.title"]);
    expect(count(html, `href="/open/document/${DOC_A}"`)).toBe(1);
  });

  it("holds the one switch in the one toolbar row (not a sticky band), before the one filled act", () => {
    for (const modes of [undefined, { display: "list" }]) {
      h.modes = modes;
      const html = draw();
      expect(count(html, `aria-label="${displayEn["layout.label"]}"`)).toBe(1);
      const at = (needle: string) => html.indexOf(needle);
      expect(html).not.toContain("sticky");
      expect(at(displayEn["layout.label"])).toBeLessThan(
        at(`>${en["new.label"]}<`)
      );
      expect(count(html, `>${en["new.label"]}<`)).toBe(1);
      expect(count(html, "bg-primary")).toBeLessThanOrEqual(1);
    }
  });

  it("keeps every state of the page in the grid: failed, empty, loading, Load more", () => {
    h.modes = undefined;
    h.list = failedFirst;
    let html = draw();
    expect(html).toContain(en["list.failed"]);
    expect(html).not.toContain(en["list.empty"]);
    h.list = answered([]);
    html = draw();
    expect(html).toContain(en["list.empty"]);
    expect(html).not.toContain(en["list.failed"]);
    h.list = { isLoading: true, isError: false, error: null, data: undefined };
    expect(draw()).toContain("shimmer-pulse");
    h.list = { ...answered(ROWS), hasNextPage: true };
    html = draw();
    expect(html).toContain(">Load more<");
    expect(html).toContain("Launch brief");
  });

  it("names a space it cannot read as a word, never a dead link, on a card", () => {
    h.modes = undefined;
    h.spaces = {
      isLoading: false,
      isError: true,
      error: new Error("x"),
      data: undefined,
    };
    const html = draw();
    expect(html).toContain(en["row.spaceFailed"]);
    expect(html).not.toContain(`href="/open/workspace/${SPACE}"`);
  });
});

describe("Pages: the same list with the html preset", () => {
  it("asks for html alone, with the address's space, and draws its own title and line", () => {
    h.search = `space=${SPACE}&type=file`;
    const html = drawPages();
    expect(h.asked.at(-1)).toEqual({
      limit: 25,
      withTotal: true,
      workspaceId: SPACE,
      type: "html",
    });
    expect(html).toContain(">Pages<");
    expect(html).toContain(en["pages.description"]);
    expect(html).toContain(en["pages.search.label"]);
  });

  it("draws no Type chip and no act to make a blank page", () => {
    for (const list of [answered(ROWS), answered([]), failedFirst]) {
      h.list = list;
      const html = drawPages();
      // No Type chip ("Type: All types") and no Type column: every row is a
      // page.
      expect(html).not.toContain(`>${en["col.type"]}<`);
      expect(html).not.toContain(
        `aria-label="${en["filter.type"]}: ${en["filter.type.all"]}"`
      );
      expect(html).not.toContain(`>${en["new.label"]}<`);
      expect(html).not.toContain(`>${en["list.emptyAct"]}<`);
      expect(html).not.toContain("bg-primary");
    }
  });

  it("invites the person to ask their AI when empty, in its own words", () => {
    h.list = answered([]);
    const html = drawPages();
    expect(html).toContain(en["pages.list.empty"]);
    expect(html).not.toContain(en["list.empty"]);
  });

  it("says a failed read is the Pages' words with Try again, never an empty list", () => {
    h.list = failedFirst;
    const html = drawPages();
    expect(html).toContain(en["pages.list.failed"]);
    expect(html).toContain('role="alert"');
    expect(html).not.toContain(en["pages.list.empty"]);
  });

  it("opens each row on the document's page, the same door as Documents", () => {
    h.list = answered([{ ...ROWS[1], type: "html" }]);
    const html = drawPages();
    expect(count(html, `href="/open/document/${DOC_B}"`)).toBe(1);
    // The product word is Page: "HTML artifact" is jargon, drawn nowhere.
    expect(html).not.toContain("HTML artifact");
  });

  it("wears its own page glyph, not the text document's, in the list and the grid", () => {
    h.list = answered([{ ...ROWS[1], type: "html" }]);
    for (const modes of [{ display: "list" }, undefined]) {
      h.modes = modes;
      const html = drawPages();
      expect(html).toContain("lucide-presentation");
      expect(html).not.toContain("lucide-file-text");
      // Gallery: no type chip either.
      expect(html).not.toContain(">HTML artifact<");
    }
    h.list = answered(ROWS);
    h.modes = { display: "list" };
    expect(draw()).toContain("lucide-file-text");
  });

  it("has a French word for every Pages key", () => {
    for (const key of Object.keys(en).filter((k) => k.startsWith("pages."))) {
      expect(frCatalog[key as keyof typeof frCatalog], key).toBeTruthy();
    }
  });
});

describe("one frame for the collection pages (founder's pod, 20 Dec 2026)", () => {
  it("Documents and Pages share the wide column, a flat list and no repeated heading", () => {
    for (const html of [draw(), drawPages()]) {
      expect(html).toContain("max-w-[1480px]");
      expect(html).not.toContain("max-w-[1100px]");
      // The H1 names the list: no second heading ("Documents 99+") under it.
      expect(html).not.toContain("<h3");
      expect(html).not.toContain("sticky");
      // A flat section (a plain <section>), not a card inside the page.
      expect(html).toMatch(/<section aria-label="(Documents|Pages)"/);
    }
  });
});
