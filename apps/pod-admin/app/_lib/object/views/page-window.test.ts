/**
 * The window controls a host keeps over a PAGE cell (frame contract 37, the
 * channel wave, plan b70cb81c): which ones, by where the cell sits, and the
 * room they take on its top row (`hostInset`), which the cell pads its own
 * header by. And the switch between the side panel and full screen.
 */
import { describe, expect, it } from "vitest";
import { parseCellFrameHostInset } from "@synap-core/types/cell-bridge";
import {
  WINDOW_BUTTON_PX,
  WINDOW_EDGE_PX,
  WINDOW_GAP_PX,
  consolePathOf,
  pageCellPlaceKey,
  pageWindowControls,
  rememberBesideReturn,
  sidePanelHref,
  windowControlsInset,
  type ReturnStorage,
} from "./page-window";

const ID = "44444444-4444-4444-8444-444444444444";

function memory(): ReturnStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
}

describe("which window controls the host keeps", () => {
  it("side panel: Full screen and Close only, never More (the cell has its own ⋯)", () => {
    for (const canGoHome of [true, false]) {
      expect(
        pageWindowControls({
          placement: "side",
          wide: true,
          canGoHome,
          besideable: true,
        })
      ).toEqual({ start: [], end: ["full-screen", "close"] });
    }
  });

  it("full screen for a member: the mark (Home) top-left; Side panel, More and Share top-right", () => {
    expect(
      pageWindowControls({
        placement: "page",
        wide: true,
        canGoHome: true,
        besideable: true,
      })
    ).toEqual({ start: ["home"], end: ["side-panel", "more", "share"] });
  });

  it("full screen with no beside host to hold the switch: Side panel and Share, no More", () => {
    expect(
      pageWindowControls({
        placement: "page",
        wide: true,
        canGoHome: true,
        besideable: true,
        switchable: false,
      }).end
    ).toEqual(["side-panel", "share"]);
  });

  it("full screen for a visitor: the mark is no door and there is no side panel to go to", () => {
    expect(
      pageWindowControls({
        placement: "page",
        wide: true,
        canGoHome: false,
        besideable: true,
      })
    ).toEqual({ start: ["mark"], end: ["share"] });
  });

  it("a thing that takes comments offers Comment before Share, at every width, and the cell leaves it room", () => {
    const place = { canGoHome: true, besideable: true };
    const wide = pageWindowControls({
      ...place,
      placement: "page",
      wide: true,
      commentable: true,
    });
    expect(wide.end).toEqual(["side-panel", "more", "comment", "share"]);
    const phone = pageWindowControls({
      ...place,
      placement: "page",
      wide: false,
      commentable: true,
    });
    expect(phone.end).toEqual(["comment", "share"]);
    expect(windowControlsInset(phone).end).toBe(
      WINDOW_EDGE_PX * 2 + WINDOW_BUTTON_PX * 2 + WINDOW_GAP_PX
    );
  });

  it("a kind that does not open beside offers no Side panel", () => {
    expect(
      pageWindowControls({
        placement: "page",
        wide: true,
        canGoHome: true,
        besideable: false,
      }).end
    ).toEqual(["share"]);
  });

  it("under 640 px (a phone): Back and Share, no side panel", () => {
    expect(
      pageWindowControls({
        placement: "page",
        wide: false,
        fits: false,
        canGoHome: true,
        besideable: true,
      })
    ).toEqual({ start: ["back"], end: ["share"] });
  });

  it("from 640 to 1024 px: Back, and Side panel (over the page), More and Share", () => {
    expect(
      pageWindowControls({
        placement: "page",
        wide: false,
        fits: true,
        canGoHome: true,
        besideable: true,
      })
    ).toEqual({ start: ["back"], end: ["side-panel", "more", "share"] });
  });
});

describe("the room they take (hostInset)", () => {
  it("edge + buttons + gaps + edge at each end, nothing where no control is", () => {
    const two =
      WINDOW_EDGE_PX + 2 * WINDOW_BUTTON_PX + WINDOW_GAP_PX + WINDOW_EDGE_PX;
    const one = WINDOW_EDGE_PX + WINDOW_BUTTON_PX + WINDOW_EDGE_PX;
    expect(
      windowControlsInset({ start: [], end: ["full-screen", "close"] })
    ).toEqual({ start: 0, end: two });
    expect(
      windowControlsInset({ start: ["home"], end: ["side-panel", "share"] })
    ).toEqual({ start: one, end: two });
    expect(two).toBe(84);
    expect(one).toBe(48);
  });

  it("every inset the host sends passes the contract's own check unchanged", () => {
    for (const placement of ["side", "page"] as const) {
      for (const wide of [true, false]) {
        for (const fits of [true, false]) {
          for (const canGoHome of [true, false]) {
            const inset = windowControlsInset(
              pageWindowControls({
                placement,
                wide,
                fits,
                canGoHome,
                besideable: true,
              })
            );
            expect(parseCellFrameHostInset(inset)).toEqual(inset);
          }
        }
      }
    }
  });

  it("another place is another key (the init is read once)", () => {
    const side = {
      placement: "side" as const,
      hostInset: { start: 0, end: 84 },
    };
    const page = {
      placement: "page" as const,
      hostInset: { start: 48, end: 48 },
    };
    expect(pageCellPlaceKey(side)).not.toBe(pageCellPlaceKey(page));
    expect(pageCellPlaceKey(page)).not.toBe(
      pageCellPlaceKey({ ...page, hostInset: { start: 48, end: 84 } })
    );
  });
});

describe("side panel ⇄ full screen", () => {
  it("Side panel comes back to the page the panel was open on, the object beside it", () => {
    const s = memory();
    expect(
      rememberBesideReturn(
        s,
        "channel",
        ID,
        `https://pod.example/sessions/s1?tab=room&beside=channel:${ID}`
      )
    ).toBe(true);
    expect(sidePanelHref(s, "channel", ID, "/home")).toBe(
      `/sessions/s1?tab=room&beside=channel%3A${ID}`
    );
  });

  it("opened directly (nothing remembered): Home with the object beside", () => {
    expect(sidePanelHref(memory(), "channel", ID, "/home")).toBe(
      `/home?beside=channel%3A${ID}`
    );
    expect(sidePanelHref(null, "channel", ID, "/home")).toBe(
      `/home?beside=channel%3A${ID}`
    );
  });

  it("a remembered return that is this full screen itself goes Home instead (no loop)", () => {
    const s = memory();
    rememberBesideReturn(s, "channel", ID, `/open/channel/${ID}`);
    expect(sidePanelHref(s, "channel", ID, "/home")).toBe(
      `/home?beside=channel%3A${ID}`
    );
  });

  it("another conversation's full screen is a page to come back to", () => {
    const other = "55555555-5555-4555-8555-555555555555";
    const s = memory();
    rememberBesideReturn(s, "channel", ID, `/open/channel/${other}`);
    expect(sidePanelHref(s, "channel", ID, "/home")).toBe(
      `/open/channel/${other}?beside=channel%3A${ID}`
    );
  });

  it("a kind that does not open beside has no Side panel address", () => {
    expect(sidePanelHref(memory(), "proposal", ID, "/home")).toBeNull();
  });

  it("only a page of this console is ever remembered or returned to", () => {
    expect(consolePathOf("//evil.example/x")).toBeNull();
    expect(consolePathOf("javascript:alert(1)")).toBeNull();
    expect(consolePathOf("")).toBeNull();
    expect(consolePathOf("/home?x=1#y")).toBe("/home?x=1#y");
    expect(consolePathOf("https://pod.example/home?x=1")).toBe("/home?x=1");
    const s = memory();
    expect(rememberBesideReturn(s, "channel", ID, "//evil.example/x")).toBe(
      false
    );
    // A stored value someone else wrote is checked again when it is read.
    s.map.set(`pod-console.beside-return:channel:${ID}`, "//evil.example/x");
    expect(sidePanelHref(s, "channel", ID, "/home")).toBe(
      `/home?beside=channel%3A${ID}`
    );
  });

  it("a storage that throws remembers nothing and never breaks the button", () => {
    const broken: ReturnStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(rememberBesideReturn(broken, "channel", ID, "/home")).toBe(false);
    expect(sidePanelHref(broken, "channel", ID, "/home")).toBe(
      `/home?beside=channel%3A${ID}`
    );
  });
});
