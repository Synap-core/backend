/**
 * The panel's head, drawn on its own (`beside-panel-view.tsx`): a named
 * region, a door to the object's page, a named Close, and the body in it.
 * And the frame the body draws in (`BESIDE_FRAME`): the kind's own page,
 * with a rail read under the body (no room beside it in a panel).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  usePathname: () => "/home",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { BesidePanel } from "./beside-panel-view";
import {
  BESIDE_FRAME,
  BESIDE_PAGE_PLACE,
  BesideObject,
  BesidePageContext,
  type BesidePageWindow,
} from "./beside-frame";
import { BesideHost } from "./beside-host";
import { BESIDE_KINDS, besideObject, type BesideKind } from "./beside-model";
import { en } from "./copy";

const ID = "44444444-4444-4444-8444-444444444444";
const noop = () => {};

function panel(kind: BesideKind, pageBody = false) {
  return renderToStaticMarkup(
    <BesidePanel
      target={{ kind, id: ID }}
      placement="shell"
      pageBody={pageBody}
      on
      canSwitchOff
      onClose={noop}
      onOpenPage={noop}
      onCopyLink={noop}
      onToggle={noop}
    >
      <p>BODY-HERE</p>
    </BesidePanel>
  );
}

describe("the beside panel's head", () => {
  it("is a complementary region named by its own heading", () => {
    const html = panel("session");
    const aside = html.match(/<aside[^>]*aria-labelledby="([^"]+)"/);
    expect(
      aside,
      "the panel is an <aside> with aria-labelledby"
    ).not.toBeNull();
    const id = aside![1]!;
    const heading = html.match(new RegExp(`<h2[^>]*id="${id}"[^>]*>([^<]*)<`));
    expect(heading, "the label points at the panel's heading").not.toBeNull();
    // The kind's noun, through the vocabulary door (never a local word).
    expect(heading![1]).toBe(resolveObjectNoun("session", "en"));
    expect(heading![1]).not.toBe("");
  });

  it("its Open as a page is a door to the object's page", () => {
    for (const kind of BESIDE_KINDS) {
      const html = panel(kind);
      // A document's time is about that document: its page.
      const about = besideObject({ kind, id: ID }).kind;
      const door = html.match(
        new RegExp(`<a[^>]*href="(/open/${about}/${ID})"[^>]*>`)
      );
      expect(door, kind).not.toBeNull();
      expect(door![0]).toContain(`aria-label="${en["panel.openPage"]}"`);
    }
  });

  it("Close is a named button, and the body sits in the panel", () => {
    const html = panel("entity");
    expect(html).toMatch(
      new RegExp(
        `<button[^>]*aria-label="${en["panel.close"].replace(/[()]/g, "\\$&")}"`
      )
    );
    const aside = html.slice(html.indexOf("<aside"), html.indexOf("</aside>"));
    expect(aside).toContain("BODY-HERE");
  });
});

describe("BESIDE_FRAME's page", () => {
  it("reads the rail under the body, never beside it", () => {
    const html = renderToStaticMarkup(
      <BesideObject
        header={{ kind: "session", title: "Founder doors" }}
        facts={[{ label: "Started", value: "28 Oct" }]}
        rail={<p>CRITERIA-HERE</p>}
        railLabel="Criteria"
      >
        <p>REPORT-HERE</p>
      </BesideObject>
    );
    // No side column: ObjectPage draws one only for a rail.
    expect(html).not.toContain("<aside");
    expect(html).toContain('aria-label="Criteria"');
    expect(html.indexOf("REPORT-HERE")).toBeLessThan(
      html.indexOf("CRITERIA-HERE")
    );
    // The facts stay on the page, above the body.
    expect(html.indexOf("Started")).toBeLessThan(html.indexOf("REPORT-HERE"));
  });
});

/**
 * A body that is a page cell (frame contract 37: the room): the panel draws
 * no head of its own, only the window controls over the cell (Full screen,
 * Close), which are the host's and work in every state of the frame.
 */
describe("a page cell in the panel", () => {
  const esc = (word: string) => word.replace(/[()]/g, "\\$&");

  it("the panel draws no head row, no More and no Open as a page; its heading still names it", () => {
    const html = panel("channel", true);
    expect(html).not.toContain(`aria-label="${en["panel.more"]}"`);
    expect(html).not.toContain(`aria-label="${en["panel.openPage"]}"`);
    expect(html).not.toMatch(
      new RegExp(`<button[^>]*aria-label="${esc(en["panel.close"])}"`)
    );
    const aside = html.match(/<aside[^>]*aria-labelledby="([^"]+)"[^>]*>/);
    expect(aside).not.toBeNull();
    const heading = html.match(
      new RegExp(`<h2[^>]*id="${aside![1]}"[^>]*>([^<]*)<`)
    );
    expect(heading![1]).toBe(resolveObjectNoun("channel", "en"));
    expect(heading![0]).toContain("sr-only");
    // The cell owns the scroll and the whole width: no padding, no scroll here.
    expect(aside![0]).toContain("overflow-hidden");
    expect(aside![0]).not.toContain("overflow-y-auto");
    expect(html).not.toContain("px-4 py-5");
    expect(html).toContain("BODY-HERE");
  });

  it("any other body keeps the panel's head", () => {
    const html = panel("channel");
    expect(html).toContain(`aria-label="${en["panel.more"]}"`);
    expect(html).toContain("px-4 py-5");
  });

  it("one ⋯ (the cell's own): no More over it, even where the switch can be undone", () => {
    const win: BesidePageWindow = {
      onClose: noop,
      onFullScreen: noop,
      register: () => noop,
    };
    const html = renderToStaticMarkup(
      <BesideHost email="a@x" canSwitchOff>
        <BesidePageContext.Provider value={win}>
          {BESIDE_FRAME.page!({
            kind: "channel",
            id: ID,
            title: "Founder doors",
            cell: () => <p>ROOM-CELL</p>,
          })}
        </BesidePageContext.Provider>
      </BesideHost>
    );
    expect(html).not.toContain(`aria-label="${en["panel.more"]}"`);
    expect(html).toContain(`aria-label="${en["panel.fullScreen"]}"`);
    expect(html).toContain(`aria-label="${en["panel.close"]}"`);
  });

  it("BESIDE_FRAME places it with Full screen and Close over it, and tells the cell its place", () => {
    const pressed: string[] = [];
    const win: BesidePageWindow = {
      onClose: () => pressed.push("close"),
      onFullScreen: () => pressed.push("full"),
      register: () => () => {},
    };
    const places: unknown[] = [];
    const html = renderToStaticMarkup(
      <BesidePageContext.Provider value={win}>
        {BESIDE_FRAME.page!({
          kind: "channel",
          id: ID,
          title: "Founder doors",
          cell: (place) => {
            places.push(place);
            return <p>ROOM-CELL</p>;
          },
        })}
      </BesidePageContext.Provider>
    );
    expect(places).toEqual([BESIDE_PAGE_PLACE]);
    expect(BESIDE_PAGE_PLACE).toEqual({
      placement: "side",
      hostInset: { start: 0, end: 84 },
    });
    const controls = html.slice(
      html.indexOf("data-window-controls"),
      html.indexOf("ROOM-CELL")
    );
    expect(controls).toContain(`aria-label="${en["panel.fullScreen"]}"`);
    expect(controls).toMatch(
      new RegExp(`aria-label="${esc(en["panel.close"])}"`)
    );
    // The window's controls come before the cell: Tab reaches them first.
    expect(html.indexOf(en["panel.fullScreen"])).toBeLessThan(
      html.indexOf("ROOM-CELL")
    );
    expect(html).toContain('aria-label="Founder doors"');
  });
});
