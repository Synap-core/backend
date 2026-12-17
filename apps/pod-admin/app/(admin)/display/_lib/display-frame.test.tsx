/**
 * The Display frame as a console (founder-validated design, 6 Dec 2026): a
 * slim sidebar with the search, ONE row of filters (the Space chip on the
 * three sections, then the place's own chip in the row's slot), the three
 * sections Looks, Cells and Pages with their counts, then the places that
 * keep their own pages; "Needs attention" stays ONE slim row that opens the
 * place fixing its most urgent item. An item (a look, a cell, a page) is its
 * own full page: no header, no sidebar (founder, 7 Dec 2026).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem } from "./attention";
import type { CountRead } from "./display-counts";

const { SPACE_A, SPACE_B, PROJECT } = vi.hoisted(() => ({
  SPACE_A: "aaaaaaaa-0000-4000-8000-000000000001",
  SPACE_B: "bbbbbbbb-0000-4000-8000-000000000002",
  PROJECT: "dddddddd-0000-4000-8000-000000000004",
}));

const h = vi.hoisted(() => ({
  pathname: "/display/blocks/renderers",
  search: "",
  attention: [] as AttentionItem[],
  projectSpaces: undefined as string[] | undefined,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => h.pathname,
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
      getViewModes: { useQuery: () => ({ data: undefined }) },
      updateViewMode: { useMutation: () => ({ mutate: vi.fn() }) },
    },
    workspaces: {
      adminListAll: {
        useQuery: () => ({
          data: [
            { id: "ws-1", name: "Sales" },
            { id: SPACE_B, name: "Ops" },
          ],
        }),
      },
    },
    views: {
      // A project's census names its spaces (`projectSpaceIds`).
      adminList: {
        useQuery: () => ({
          data: h.projectSpaces
            ? { projectSpaceIds: h.projectSpaces }
            : undefined,
          isError: false,
          refetch: () => {},
        }),
      },
    },
  },
}));
vi.mock("./use-display-attention", () => ({
  useDisplayAttention: () => h.attention,
}));
vi.mock("./use-display-counts", () => ({
  useDisplayCounts: (): Record<string, CountRead> => ({
    views: { state: "counted", n: 12 },
    pages: { state: "counted", n: 0 },
    looks: { state: "failed" },
    blocks: { state: "loading" },
  }),
}));
import { en } from "./copy";
import {
  AttentionRow,
  DisplayFrame,
  DisplaySideNav,
  DisplayToolbar,
} from "./display-frame";
import { DisplayFilters } from "./display-shell";
import {
  CONSOLE_SECTIONS,
  OTHER_PLACES,
  displayTabHref,
  type DisplayTabKey,
} from "./display-tabs";

beforeEach(() => {
  h.pathname = "/display/blocks/renderers";
  h.search = "";
  h.attention = [];
  h.projectSpaces = undefined;
});

const COUNTS: Record<DisplayTabKey, CountRead> = {
  views: { state: "counted", n: 12 },
  pages: { state: "counted", n: 0 },
  looks: { state: "failed" },
  blocks: { state: "loading" },
};

function link(markup: string, href: string): string {
  const html = href.replace(/&/g, "&amp;");
  const a = markup.match(
    new RegExp(`<a[^>]*href="${html.replace(/[?]/g, "\\?")}"[^>]*>.*?</a>`)
  )?.[0];
  expect(a, href).toBeTruthy();
  return a!;
}

describe("DisplaySideNav", () => {
  it("lists Looks, Cells and Pages, then the places with their own page", () => {
    const out = renderToStaticMarkup(
      <DisplaySideNav place="renderers" counts={COUNTS} />
    );
    expect(CONSOLE_SECTIONS.map((s) => s.key)).toEqual([
      "looks",
      "cells",
      "pages",
    ]);
    for (const section of CONSOLE_SECTIONS) {
      expect(link(out, displayTabHref(section.place))).toContain(
        en[section.label]
      );
    }
    for (const other of OTHER_PLACES) {
      expect(link(out, displayTabHref(other.place))).toContain(en[other.label]);
    }
    // Renderers is the current place: the one link marked.
    expect(out.match(/aria-current="page"/g)).toHaveLength(1);
    expect(link(out, displayTabHref("renderers"))).toContain(
      'aria-current="page"'
    );
  });

  it("marks the current section, with no tree under it (items list in the gallery)", () => {
    const out = renderToStaticMarkup(
      <DisplaySideNav place="cells" counts={COUNTS} />
    );
    expect(link(out, displayTabHref("cells"))).toContain('aria-current="page"');
    expect(out.match(/aria-current="page"/g)).toHaveLength(1);
    // Two lists (the sections, the other places), each a list of doors only.
    expect(out.match(/<ul\b/g)).toHaveLength(2);
    expect(out.match(/<a\b/g)).toHaveLength(
      CONSOLE_SECTIONS.length + OTHER_PLACES.length
    );
  });

  it("keeps the Space filter on a link to another section, nothing else", () => {
    h.search = "space=ws-1&origin=custom&open=generated%3Ax";
    const out = renderToStaticMarkup(
      <DisplaySideNav place="cells" counts={COUNTS} />
    );
    link(out, displayTabHref("kinds", { space: "ws-1" }));
    link(out, displayTabHref("pages", { space: "ws-1" }));
    expect(out).not.toContain("origin=custom");
  });

  it("inside a space, every link keeps the scope; Renderers is the pod's and says so", () => {
    h.search = `scope=workspace:${SPACE_A}&space=${SPACE_A}&origin=custom`;
    const out = renderToStaticMarkup(
      <DisplaySideNav place="cells" counts={COUNTS} />
    );
    const kept = { space: SPACE_A, scope: `workspace:${SPACE_A}` };
    for (const section of CONSOLE_SECTIONS)
      link(out, displayTabHref(section.place, kept));
    link(out, displayTabHref("views", kept));
    link(out, displayTabHref("surfaces", kept));
    expect(link(out, displayTabHref("renderers"))).toContain(
      en["part.renderers.pod"]
    );
    expect(out).not.toContain("origin=custom");
  });

  it("inside a project, every link keeps the project", () => {
    h.search = `scope=project:${PROJECT}`;
    const out = renderToStaticMarkup(
      <DisplaySideNav place="views" counts={COUNTS} />
    );
    const kept = { scope: `project:${PROJECT}` };
    for (const section of CONSOLE_SECTIONS)
      link(out, displayTabHref(section.place, kept));
    link(out, displayTabHref("views", kept));
    link(out, displayTabHref("surfaces", kept));
    link(out, displayTabHref("renderers"));
  });

  it("on the whole pod, Renderers keeps its own name", () => {
    const out = renderToStaticMarkup(
      <DisplaySideNav place="views" counts={COUNTS} />
    );
    expect(link(out, displayTabHref("renderers"))).not.toContain(
      en["part.renderers.pod"]
    );
  });

  it("shows each count, 0 as 0, a failed one as such, nothing while loading", () => {
    const out = renderToStaticMarkup(
      <DisplaySideNav place="views" counts={COUNTS} />
    );
    expect(link(out, displayTabHref("views"))).toMatch(/>12</);
    expect(link(out, displayTabHref("pages"))).toMatch(/>0</);
    const looks = link(out, displayTabHref("kinds"));
    expect(looks).toContain(en["count.failed"]);
    expect(looks).not.toMatch(/>0</);
    const cells = link(out, displayTabHref("cells"));
    expect(cells).not.toContain(en["count.failed"]);
    expect(cells).not.toMatch(/>\d+</);
  });
});

const HELD: AttentionItem = {
  key: "renderers.held",
  tab: "renderers",
  tone: "stale",
  text: "Version 2 is held",
  mark: "Held",
};
const UNDRAWN: AttentionItem = {
  key: "views.undrawn",
  tab: "views",
  query: { drawn: "no" },
  tone: "unknown",
  text: "3 views only open in an app",
  mark: "In an app",
};

describe("AttentionRow", () => {
  it("is one slim row: the first item, its mark, opening its place", () => {
    const out = renderToStaticMarkup(<AttentionRow items={[HELD]} />);
    expect(out).toContain(`aria-label="${en["attention.title"]}"`);
    expect(link(out, displayTabHref("renderers"))).toContain(
      "Version 2 is held"
    );
    expect(out).toContain("Held");
    expect(out).toContain("h-9");
    expect(out).not.toContain(en["attention.more"].replace("{n}", "0"));
  });

  it("puts the other items behind one N more door, never a second row", () => {
    const out = renderToStaticMarkup(<AttentionRow items={[HELD, UNDRAWN]} />);
    expect(link(out, displayTabHref("renderers"))).toContain(
      "Version 2 is held"
    );
    expect(out).toContain(en["attention.more"].replace("{n}", "1"));
    expect(out).not.toContain(UNDRAWN.text);
  });

  it("draws nothing with no item", () => {
    expect(renderToStaticMarkup(<AttentionRow items={[]} />)).toBe("");
  });

  it("inside a scope, opens the place in that scope (Renderers stays the pod's)", () => {
    h.search = `scope=project:${PROJECT}`;
    const out = renderToStaticMarkup(<AttentionRow items={[UNDRAWN]} />);
    expect(
      link(
        out,
        displayTabHref("views", { scope: `project:${PROJECT}`, drawn: "no" })
      )
    ).toContain(UNDRAWN.text);
    const held = renderToStaticMarkup(<AttentionRow items={[HELD]} />);
    link(held, displayTabHref("renderers"));
  });
});

function inputs(markup: string): string[] {
  return markup.match(/<input[^>]*>/g) ?? [];
}

describe("the sidebar's search and filter row", () => {
  it("has the place's search and the shared Space chip on a section", () => {
    h.pathname = "/display/blocks/cells";
    const out = renderToStaticMarkup(
      <DisplayToolbar
        place="cells"
        search="card"
        onSearch={() => {}}
        onSlot={() => {}}
      />
    );
    const boxes = inputs(out);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toContain(`aria-label="${en["search.cells"]}"`);
    expect(boxes[0]).toContain('value="card"');
    expect(out).toContain(en["filter.space.all"]);
  });

  it("has the shared Space chip on every place whose items live in spaces, none on Renderers", () => {
    for (const place of ["views", "surfaces"] as const) {
      const out = renderToStaticMarkup(
        <DisplayToolbar
          place={place}
          search=""
          onSearch={() => {}}
          onSlot={() => {}}
        />
      );
      expect(out, place).toContain(en["filter.space.all"]);
    }
    const out = renderToStaticMarkup(
      <DisplayToolbar
        place="renderers"
        search=""
        onSearch={() => {}}
        onSlot={() => {}}
      />
    );
    expect(out).not.toContain(en["filter.space.all"]);
  });

  it("draws no Space chip inside a space (the scope is the space); inside a project it is the project's", () => {
    h.search = `scope=workspace:${SPACE_A}&space=${SPACE_A}`;
    const inSpace = renderToStaticMarkup(
      <DisplayToolbar
        place="cells"
        search=""
        onSearch={() => {}}
        onSlot={() => {}}
      />
    );
    expect(inSpace).not.toContain(en["filter.space"]);
    h.search = `scope=project:${PROJECT}`;
    h.projectSpaces = [SPACE_B];
    const inProject = renderToStaticMarkup(
      <DisplayToolbar
        place="cells"
        search=""
        onSearch={() => {}}
        onSlot={() => {}}
      />
    );
    expect(inProject).toContain(en["filter.space.project"]);
    expect(inProject).not.toContain(en["filter.space.all"]);
  });

  it("has no search where the place has nothing to search", () => {
    for (const place of ["surfaces", "renderers"] as const) {
      const out = renderToStaticMarkup(
        <DisplayToolbar
          place={place}
          search="board"
          onSearch={() => {}}
          onSlot={() => {}}
        />
      );
      expect(inputs(out), place).toHaveLength(0);
    }
  });

  it("is drawn once by the frame, in the sidebar, before the place", () => {
    h.pathname = "/display/views";
    h.attention = [UNDRAWN, HELD];
    function Place() {
      return (
        <>
          <DisplayFilters>
            <span>chip</span>
          </DisplayFilters>
          <p>rows</p>
        </>
      );
    }
    const out = renderToStaticMarkup(
      <DisplayFrame>
        <Place />
      </DisplayFrame>
    );
    expect(inputs(out)).toHaveLength(1);
    expect(inputs(out)[0]).toContain(`aria-label="${en["search.views"]}"`);
    expect(out.match(/<nav[^>]*aria-label="[^"]*"/g)).toEqual([
      `<nav aria-label="${en["tabs.label"]}"`,
    ]);
    expect(out.indexOf("<nav")).toBeLessThan(out.indexOf("rows"));
    // The chips wait for the row's slot (a portal, after mount).
    expect(out).not.toContain("chip</span>");
    expect(out.indexOf(HELD.text)).toBeGreaterThan(-1);
    expect(out).not.toContain(UNDRAWN.text);
  });

  it("lets a place drawn on its own keep its chips where they stand", () => {
    const out = renderToStaticMarkup(
      <DisplayFilters>
        <span>chip</span>
      </DisplayFilters>
    );
    expect(out).toBe("<span>chip</span>");
  });
});

describe("an item's own page", () => {
  it("draws only the page column: no Display header, no sidebar, no attention row", () => {
    h.pathname = "/display/blocks/cells/cell%3Acrm%3Adeal-board";
    h.attention = [HELD];
    const out = renderToStaticMarkup(
      <DisplayFrame>
        <p>item</p>
      </DisplayFrame>
    );
    expect(out).toContain("<p>item</p>");
    expect(out).not.toContain("<nav");
    expect(out).not.toContain("<h1");
    expect(out).not.toContain(HELD.text);
    expect(inputs(out)).toHaveLength(0);
  });

  it("keeps the browse frame on a section's list", () => {
    h.pathname = "/display/blocks/cells";
    const out = renderToStaticMarkup(
      <DisplayFrame>
        <p>rows</p>
      </DisplayFrame>
    );
    expect(out).toContain(`<nav aria-label="${en["tabs.label"]}"`);
  });
});
