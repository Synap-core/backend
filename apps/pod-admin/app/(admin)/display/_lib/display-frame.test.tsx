/**
 * The Display frame (founder, 5 Dec 2026): a sidebar of the four sections
 * (each a link to where it lands, with its count, the current one marked)
 * instead of top tabs; "Needs attention" as ONE slim row that opens the
 * place fixing its most urgent item; and ONE toolbar row for the whole page,
 * drawn by the frame, with the search only where the place has something to
 * search.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem } from "./attention";
import type { CountRead } from "./display-counts";

const h = vi.hoisted(() => ({
  pathname: "/display/blocks/renderers",
  attention: [] as AttentionItem[],
}));

// A frame part that starts reading useSearchParams must add it here, or
// these renders throw.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => h.pathname,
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
  DISPLAY_TABS,
  displayTabHref,
  displayTabLanding,
  type DisplayTabKey,
} from "./display-tabs";

beforeEach(() => {
  h.pathname = "/display/blocks/renderers";
  h.attention = [];
});

const COUNTS: Record<DisplayTabKey, CountRead> = {
  views: { state: "counted", n: 12 },
  pages: { state: "counted", n: 0 },
  looks: { state: "failed" },
  blocks: { state: "loading" },
};

function link(markup: string, href: string): string {
  const a = markup.match(
    new RegExp(`<a[^>]*href="${href.replace(/[?]/g, "\\?")}"[^>]*>.*?</a>`)
  )?.[0];
  expect(a, href).toBeTruthy();
  return a!;
}

describe("DisplaySideNav", () => {
  it("links every section where it lands and marks the current one", () => {
    const out = renderToStaticMarkup(
      <DisplaySideNav active="blocks" counts={COUNTS} />
    );
    expect(DISPLAY_TABS).toHaveLength(4);
    expect(out).toContain(`aria-label="${en["tabs.label"]}"`);
    for (const tab of DISPLAY_TABS) {
      expect(link(out, displayTabLanding(tab.key))).toContain(en[tab.label]);
    }
    expect(out.match(/aria-current="page"/g)).toHaveLength(1);
    expect(link(out, displayTabLanding("blocks"))).toContain(
      'aria-current="page"'
    );
  });

  it("marks no section on a path that is not one", () => {
    const out = renderToStaticMarkup(
      <DisplaySideNav active={null} counts={COUNTS} />
    );
    expect(out).not.toContain("aria-current");
  });

  it("shows each count, 0 as 0, a failed one as such, nothing while loading", () => {
    const out = renderToStaticMarkup(
      <DisplaySideNav active="views" counts={COUNTS} />
    );
    expect(link(out, displayTabLanding("views"))).toMatch(/>12</);
    expect(link(out, displayTabLanding("pages"))).toMatch(/>0</);
    const looks = link(out, displayTabLanding("looks"));
    expect(looks).toContain(en["count.failed"]);
    expect(looks).not.toMatch(/>0</);
    const blocks = link(out, displayTabLanding("blocks"));
    expect(blocks).not.toContain(en["count.failed"]);
    expect(blocks).not.toMatch(/>\d+</);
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
    // The second item is in the closed menu, not drawn as its own row.
    expect(out).not.toContain(UNDRAWN.text);
  });

  it("draws nothing with no item", () => {
    expect(renderToStaticMarkup(<AttentionRow items={[]} />)).toBe("");
  });
});

function inputs(markup: string): string[] {
  return markup.match(/<input[^>]*>/g) ?? [];
}

describe("the one toolbar row", () => {
  it("has the place's search where the place searches", () => {
    h.pathname = "/display/views";
    const out = renderToStaticMarkup(
      <DisplayToolbar
        place="views"
        search="board"
        onSearch={() => {}}
        onSlot={() => {}}
      />
    );
    const boxes = inputs(out);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toContain(`aria-label="${en["search.views"]}"`);
    expect(boxes[0]).toContain('value="board"');
    expect(out).toContain(`aria-label="${en["layout.gallery"]}"`);
  });

  it("has no search where the place has nothing to search", () => {
    for (const [place, path] of [
      ["surfaces", "/display/looks/surfaces"],
      ["renderers", "/display/blocks/renderers"],
    ] as const) {
      h.pathname = path;
      const out = renderToStaticMarkup(
        <DisplayToolbar
          place={place}
          search="board"
          onSearch={() => {}}
          onSlot={() => {}}
        />
      );
      expect(inputs(out), place).toHaveLength(0);
      // The part switch stays: the row still has its place.
      expect(out, place).toContain('aria-current="page"');
    }
  });

  it("is drawn once by the frame, above the place, with no tab strip", () => {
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
    expect(out).toContain("rows");
    // The chips wait for the row's slot (a portal, after mount): never
    // drawn in the place's own spot inside the frame.
    expect(out).not.toContain("chip");
    // The slim row leads with the most urgent item (stale before unknown).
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
