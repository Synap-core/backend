/**
 * Full screen for a cell that IS its object's page (frame contract 37, the
 * channel wave): `OPEN_FRAME.page` reads in the whole window with NO reader
 * bar and NO object page; the host keeps only its window controls over the
 * cell (the mark or Back top-left; Side panel, More and Share top-right) and
 * tells the cell where it sits and how much of its top row they take. Side
 * panel is offered wherever a panel fits (640 px and up: under 1024 px it
 * lies over the page); More holds the person's switch, under a beside host.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/** The window's width: each `(min-width: N px)` query is read against it. */
let width = 1280;
vi.mock("../../lib/use-media-query", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../../lib/use-media-query")>();
  return {
    ...real,
    useMediaQuery: (query: string) =>
      width >= Number(/(\d+)px/.exec(query)?.[1] ?? 0),
  };
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/open/channel/x",
  useRouter: () => ({ replace() {}, push() {}, back() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

import { OPEN_FRAME } from "./open-shell";
import { ReceiverIdentityProvider } from "../_lib/receiver-shell";
import { BesideHost } from "../_lib/beside/beside-host";
import { en } from "../_lib/beside/copy";
import type { PageCellPlace } from "../_lib/object/views/page-window";

const ID = "44444444-4444-4444-8444-444444444444";

function draw(canGoHome: boolean, kind = "channel", { host = false } = {}) {
  const places: PageCellPlace[] = [];
  const page = OPEN_FRAME.page!({
    kind,
    id: ID,
    title: "Founder doors",
    cell: (place) => {
      places.push(place);
      return <p>ROOM-CELL</p>;
    },
  });
  const html = renderToStaticMarkup(
    <ReceiverIdentityProvider canGoHome={canGoHome}>
      {/* `/open` holds its pages in a beside host (`OpenSurface`). */}
      {host ? (
        <BesideHost email="a@x" canSwitchOff={canGoHome}>
          {page}
        </BesideHost>
      ) : (
        page
      )}
    </ReceiverIdentityProvider>
  );
  const controls = html.slice(
    html.indexOf("data-window-controls"),
    html.indexOf("ROOM-CELL")
  );
  return { html, places, controls };
}

beforeEach(() => {
  width = 1280;
});

describe("full screen: the cell is the page, the host keeps the window", () => {
  it("no reader bar, no object page: the cell fills the window under the controls", () => {
    const { html } = draw(true);
    expect(html).not.toContain("<header");
    expect(html).not.toContain("<h1");
    expect(html).toContain('data-page-cell="page"');
    expect(html).toContain('data-reader="fill"');
    expect(html).toContain('aria-label="Founder doors"');
  });

  it("a member, 1024 px and up: Home top-left; Side panel and Share top-right", () => {
    const { places, controls } = draw(true);
    expect(controls).toMatch(/<a[^>]*href="\/home"/);
    expect(controls).toContain(`aria-label="${en["panel.sidePanel"]}"`);
    expect(controls).toContain("data-share-menu");
    expect(controls).not.toContain(`aria-label="${en["panel.back"]}"`);
    expect(places).toEqual([
      { placement: "page", hostInset: { start: 48, end: 84 } },
    ]);
  });

  it("a member under a beside host: Side panel, More (the switch) and Share top-right", () => {
    const { places, controls } = draw(true, "channel", { host: true });
    expect(controls).toContain(`aria-label="${en["panel.sidePanel"]}"`);
    expect(controls).toContain(`aria-label="${en["panel.more"]}"`);
    expect(controls).toContain("data-share-menu");
    expect(places).toEqual([
      { placement: "page", hostInset: { start: 48, end: 120 } },
    ]);
  });

  it("a visitor: the mark is no door, and there is no side panel to go to", () => {
    const { places, controls } = draw(false);
    expect(controls).not.toMatch(/<a[^>]*href="\/home"/);
    expect(controls).toContain('aria-label="Synap"');
    expect(controls).not.toContain(`aria-label="${en["panel.sidePanel"]}"`);
    expect(places).toEqual([
      { placement: "page", hostInset: { start: 48, end: 48 } },
    ]);
  });

  it("from 640 to 1024 px: Back; Side panel (it lies over the page) and Share", () => {
    width = 800;
    const { places, controls } = draw(true);
    expect(controls).toContain(`aria-label="${en["panel.back"]}"`);
    expect(controls).toContain(`aria-label="${en["panel.sidePanel"]}"`);
    expect(controls).toContain("data-share-menu");
    expect(places).toEqual([
      { placement: "page", hostInset: { start: 48, end: 84 } },
    ]);
  });

  it("a phone (under 640 px): Back and Share, no side panel", () => {
    width = 500;
    const { places, controls } = draw(true);
    expect(controls).toContain(`aria-label="${en["panel.back"]}"`);
    expect(controls).not.toContain(`aria-label="${en["panel.sidePanel"]}"`);
    expect(controls).toContain("data-share-menu");
    expect(places).toEqual([
      { placement: "page", hostInset: { start: 48, end: 48 } },
    ]);
  });

  it("the window's controls come before the cell: Tab reaches them first", () => {
    const { html } = draw(true);
    expect(html.indexOf("data-window-controls")).toBeLessThan(
      html.indexOf("ROOM-CELL")
    );
  });
});
