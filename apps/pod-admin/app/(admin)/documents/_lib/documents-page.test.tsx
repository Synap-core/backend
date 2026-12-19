/**
 * Data › Documents as drawn: each state says what it is (a FAILED read is
 * the error with Retry, never "No documents yet"; a failed refresh or Load
 * more keeps the rows; a change of filters draws no old rows), each row is
 * one door to the document's page, the page asks `documents.list` with the
 * filters of its address as an infinite list with no placeholder, and the
 * default state holds ONE filled act, "New document".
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
import { en } from "./copy";
import { en as hubEn } from "../../components/section-hub-copy";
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
    type: "html",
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
  it("draws a failed read as the error with Retry, never as an empty list", () => {
    h.list = failedFirst;
    const html = draw();
    expect(html).toContain(en["list.failed"]);
    expect(html).toContain('role="alert"');
    expect(html).toContain(">Retry<");
    expect(html).not.toContain(en["list.empty"]);
    expect(html).not.toContain(en["list.noMatch"]);
  });

  it("keeps no old rows across a change of filters: the list has no placeholder", () => {
    draw();
    for (const options of h.options) {
      expect(options).not.toHaveProperty("placeholderData");
    }
    // A failed read after a filter change is this list's first answer:
    // FAILED with Retry, never the previous filter's rows as "partial".
    h.search = "type=html";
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
    expect(html).toContain(`>${en["list.retry"]}<`);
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
    h.search = "type=html";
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
    expect(html).toContain(">HTML artifact<");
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
    h.search = `space=${SPACE}&type=html`;
    draw();
    expect(h.asked.at(-1)).toEqual({
      limit: 25,
      withTotal: true,
      workspaceId: SPACE,
      type: "html",
    });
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

  it("says the spaces could not be read, with Retry, never an empty Space chip", () => {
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
  const GRID = "grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3";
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
    expect(html).toContain(">HTML artifact<");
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

  it("holds the one switch in the sticky row, before the one filled act", () => {
    for (const modes of [undefined, { display: "list" }]) {
      h.modes = modes;
      const html = draw();
      expect(count(html, `aria-label="${displayEn["layout.label"]}"`)).toBe(1);
      const at = (needle: string) => html.indexOf(needle);
      expect(at(displayEn["layout.label"])).toBeGreaterThan(at("sticky"));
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
