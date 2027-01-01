/**
 * The frame of Views and Building blocks: ONE header, the part switch of
 * Building blocks (Cells, Renderers), ONE row of controls (the search, the
 * Space chip on the places whose items live in spaces, the place's own chip
 * in the row's slot, the gallery / list switch on a list), and "Needs
 * attention" as ONE slim row that opens the place fixing its most urgent
 * item. An item (a look, a cell) is its own full page: no header, no part
 * switch (founder, 7 Dec 2026). There is no second sidebar: the pod's own is
 * the only one (founder, 19-20 Dec 2026).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem } from "./attention";

const { SPACE_A, SPACE_B, PROJECT } = vi.hoisted(() => ({
  SPACE_A: "aaaaaaaa-0000-4000-8000-000000000001",
  SPACE_B: "bbbbbbbb-0000-4000-8000-000000000002",
  PROJECT: "dddddddd-0000-4000-8000-000000000004",
}));

const h = vi.hoisted(() => ({
  pathname: "/building-blocks/renderers",
  search: "",
  attention: [] as AttentionItem[],
  projectSpaces: undefined as string[] | undefined,
  role: "admin" as "admin" | "member",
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
    // A member's doors: their own spaces, and a project they may see.
    projects: { get: { useQuery: () => ({ data: undefined }) } },
    workspaces: {
      list: { useQuery: () => ({ data: [{ id: "ws-mine", name: "Mine" }] }) },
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
vi.mock("../../components/side-nav-role", () => ({
  useConsoleRole: () => h.role,
}));
vi.mock("./use-display-attention", () => ({
  useDisplayAttention: () => h.attention,
}));
import { en } from "./copy";
import { AttentionRow, PlaceFrame, PlaceToolbar } from "./display-frame";
import { DisplayFilters } from "./display-shell";
import { displayTabHref } from "./display-tabs";

beforeEach(() => {
  h.pathname = "/building-blocks/renderers";
  h.search = "";
  h.attention = [];
  h.projectSpaces = undefined;
  h.role = "admin";
});

function link(markup: string, href: string): string {
  const html = href.replace(/&/g, "&amp;");
  const a = markup.match(
    new RegExp(`<a[^>]*href="${html.replace(/[?]/g, "\\?")}"[^>]*>.*?</a>`)
  )?.[0];
  expect(a, href).toBeTruthy();
  return a!;
}

function frame(path: string) {
  h.pathname = path;
  return renderToStaticMarkup(
    <PlaceFrame>
      <p>rows</p>
    </PlaceFrame>
  );
}

describe("the part switch of Building blocks", () => {
  it("lists Cells, In use and Renderers, the open one marked, and nothing else", () => {
    const out = frame("/building-blocks/renderers");
    expect(link(out, displayTabHref("cells"))).toContain(en["part.cells"]);
    expect(link(out, displayTabHref("renderers"))).toContain(
      en["part.renderers"]
    );
    expect(link(out, displayTabHref("in-use"))).toContain(en["part.inUse"]);
    expect(link(out, displayTabHref("renderers"))).toContain(
      'aria-current="page"'
    );
    expect(out.match(/aria-current="page"/g)).toHaveLength(1);
  });

  it("is not drawn on Views, which has one place", () => {
    const out = frame("/views");
    expect(out).not.toContain(`<nav aria-label="${en["tabs.label"]}"`);
  });

  it("keeps the Space filter on a link to Cells, nothing else", () => {
    h.search = "space=ws-1&origin=custom&open=generated%3Ax";
    const out = frame("/building-blocks/cells");
    link(out, displayTabHref("renderers"));
    expect(link(out, displayTabHref("cells", { space: "ws-1" }))).toContain(
      'aria-current="page"'
    );
    expect(out).not.toContain("origin=custom");
  });

  it("inside a space or a project, a link keeps the scope; Renderers is the pod's", () => {
    h.search = `scope=workspace:${SPACE_A}&space=${SPACE_A}`;
    const inSpace = frame("/building-blocks/cells");
    link(
      inSpace,
      displayTabHref("cells", {
        space: SPACE_A,
        scope: `workspace:${SPACE_A}`,
      })
    );
    link(inSpace, displayTabHref("renderers"));
    h.search = `scope=project:${PROJECT}`;
    const inProject = frame("/building-blocks/cells");
    link(inProject, displayTabHref("cells", { scope: `project:${PROJECT}` }));
  });

  it("marks In use when it is the open part", () => {
    const out = frame("/building-blocks/in-use");
    expect(link(out, displayTabHref("in-use"))).toContain(
      'aria-current="page"'
    );
    link(out, displayTabHref("cells"));
    link(out, displayTabHref("renderers"));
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
    expect(link(out, "/settings/renderers")).toContain("Version 2 is held");
    expect(out).toContain("Held");
    expect(out).toContain("h-9");
    expect(out).not.toContain(en["attention.more"].replace("{n}", "0"));
  });

  it("puts the other items behind one N more door, never a second row", () => {
    const out = renderToStaticMarkup(<AttentionRow items={[HELD, UNDRAWN]} />);
    expect(link(out, "/settings/renderers")).toContain("Version 2 is held");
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
    link(held, "/settings/renderers");
  });
});

function inputs(markup: string): string[] {
  return markup.match(/<input[^>]*>/g) ?? [];
}

describe("the page's one row of controls", () => {
  it("has the place's search and the shared Space chip on a section", () => {
    const out = renderToStaticMarkup(
      <PlaceToolbar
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
    for (const place of ["views", "in-use"] as const) {
      const out = renderToStaticMarkup(
        <PlaceToolbar
          place={place}
          search=""
          onSearch={() => {}}
          onSlot={() => {}}
        />
      );
      expect(out, place).toContain(en["filter.space.all"]);
    }
    const out = renderToStaticMarkup(
      <PlaceToolbar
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
      <PlaceToolbar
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
      <PlaceToolbar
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
    for (const place of ["renderers"] as const) {
      const out = renderToStaticMarkup(
        <PlaceToolbar
          place={place}
          search="board"
          onSearch={() => {}}
          onSlot={() => {}}
        />
      );
      expect(inputs(out), place).toHaveLength(0);
    }
  });

  it("is drawn once by the frame, above the place, with the gallery / list switch on a list", () => {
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
    h.pathname = "/views";
    const out = renderToStaticMarkup(
      <PlaceFrame>
        <Place />
      </PlaceFrame>
    );
    expect(inputs(out)).toHaveLength(1);
    expect(inputs(out)[0]).toContain(`aria-label="${en["search.views"]}"`);
    expect(out).toContain(`aria-label="${en["layout.gallery"]}"`);
    expect(out.indexOf(en["search.views"])).toBeLessThan(out.indexOf("rows"));
    expect(out).toContain("<h1");
    // The chips wait for the row's slot (a portal, after mount).
    expect(out).not.toContain("chip</span>");
    expect(out.indexOf(HELD.text)).toBeGreaterThan(-1);
    expect(out).not.toContain(UNDRAWN.text);
  });

  it("draws no gallery / list switch on Cells, whose gallery has none", () => {
    const out = frame("/building-blocks/cells");
    expect(out).not.toContain(`aria-label="${en["layout.gallery"]}"`);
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

describe("a member's frame", () => {
  it("searches In use by place, with no Space chip", () => {
    h.role = "member";
    const out = renderToStaticMarkup(
      <PlaceToolbar
        place="in-use"
        search=""
        onSearch={() => {}}
        onSlot={() => {}}
      />
    );
    expect(inputs(out)[0]).toContain(`aria-label="${en["search.places"]}"`);
    expect(out).not.toContain(en["filter.space"]);
  });

  it("describes Views as the ones they can open", () => {
    h.role = "member";
    expect(frame("/views")).toContain(en["page.description.views.member"]);
  });
});

describe("an item's own page", () => {
  it("draws only the page column: no header, no part switch, no attention row", () => {
    h.attention = [HELD];
    const out = frame("/building-blocks/cells/cell%3Acrm%3Adeal-board");
    expect(out).toContain("<p>rows</p>");
    expect(out).not.toContain("<nav");
    expect(out).not.toContain("<h1");
    expect(out).not.toContain(HELD.text);
    expect(inputs(out)).toHaveLength(0);
  });

  it("keeps the browse frame on a section's list", () => {
    const out = frame("/building-blocks/cells");
    expect(out).toContain(`<nav aria-label="${en["tabs.label"]}"`);
    expect(out).toContain("<h1");
  });
});
