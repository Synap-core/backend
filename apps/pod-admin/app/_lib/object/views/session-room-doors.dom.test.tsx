// @vitest-environment jsdom
/**
 * A session page's doors to its room open it in the SIDE PANEL by default
 * (founder, 18 Dec 2026: "on a session page opening a room should open on
 * the sidepanel, not as a full view, by default it should be side panel
 * always, and user can full screen if he want/need"; the channel wave's rule
 * of 16 Dec, `beside-door.tsx`).
 *
 * Each door is mounted in a real DOM inside a real `BesideHost` whose window
 * is a fake (the page's address and its replaceState), and clicked:
 *
 *   • the Room card's "Open room" and its room name (`RoomSection`);
 *   • Needs you's "Open the conversation" on a capture's card (`RoomDoor`);
 *   • an ask's "Open the conversation", in Needs you and in the hand-back
 *     card (`ConversationDoor`, given the session's room).
 *
 * A plain click writes `?beside=channel:<id>` on the session page and stays
 * there; a ⌘-click or a middle click follows the link to the room's page; a
 * person who switched the panel off, or a phone (under 640 px), gets the
 * page. From 640 to 1024 px the panel lies over the page, which stays drawn.
 * The switch is reachable from the panel itself (its More).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useState, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  pushed: [] as string[],
  /** Pages the router replaced this one with. */
  routerReplaced: [] as string[],
  /** The session page's address, as the fake window holds it. */
  href: "",
  /** The window's width, in CSS px, for the media queries. */
  width: 1280,
}));

// A menu drawn in place (HeroUI's opens in a popover): its items are buttons
// that press their item. No toast is shown here.
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  return {
    ...real,
    addToast: () => undefined,
    Dropdown: ({ children }: { children: ReactNode }) => <>{children}</>,
    DropdownTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
    DropdownMenu: ({ children }: { children: ReactNode }) => (
      <div role="menu">{children}</div>
    ),
    DropdownItem: ({
      children,
      onPress,
    }: {
      children: ReactNode;
      onPress?: () => void;
    }) => (
      <button type="button" role="menuitem" onClick={() => onPress?.()}>
        {children}
      </button>
    ),
  };
});

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/open/session/6f1c2c1e-0000-4000-8000-000000000001",
  useRouter: () => ({
    push: (href: string) => void h.pushed.push(href),
    replace: (href: string) => void h.routerReplaced.push(href),
  }),
  // Next keeps it in step with replaceState: here, the fake window's address.
  useSearchParams: () => new URL(h.href, "http://pod.invalid").searchParams,
}));

// The doors read nothing from the pod; the room drawn in the panel reads its
// channel, which stays loading here (the panel's own loading is drawn).
vi.mock("../../../../lib/trpc", () => {
  const leaf = (): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () => ({ data: undefined, isLoading: true, error: null });
        if (key === "useMutation")
          return () => ({ mutate: () => undefined, isPending: false });
        if (key === "useUtils") return () => leaf();
        return leaf();
      },
    });
  return { trpc: leaf() };
});

import { BesideHost } from "../../beside/beside-host";
import { BesideSlot } from "../../beside/beside-panel";
import type { BesideWindow } from "../../beside/beside-actions";
import { besideKey } from "../../beside/beside-model";
import { BESIDE_FRAME, BesidePageContext } from "../../beside/beside-frame";
import { en as BESIDE_WORDS } from "../../beside/copy";
import { RoomSection } from "./session-body";
import { useOpenBesideOnArrival } from "../../beside/beside-door";
import { RoomDoor } from "./session-needs-you";
import { ConversationDoor } from "../../../(admin)/review/_lib/ask-answer";

const SESSION = "6f1c2c1e-0000-4000-8000-000000000001";
const ROOM = "6f1c2c1e-0000-4000-8000-0000000000c1";
const EMAIL = "founder@example.com";
const PAGE = `/open/session/${SESSION}`;
const ROOM_PAGE = `/open/channel/${ROOM}`;
const BESIDE = `${PAGE}?beside=channel%3A${ROOM}`;

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let replaced: string[] = [];

beforeEach(() => {
  h.pushed = [];
  h.routerReplaced = [];
  h.href = PAGE;
  h.width = 1280;
  replaced = [];
  window.localStorage.clear();
  // jsdom has no media queries: `(min-width: N px)` against `h.width`.
  window.matchMedia = ((query: string) => ({
    matches: h.width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0),
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

/** The session page's window: its address, and whether a panel fits it. */
function fakeWindow(wide: boolean): BesideWindow {
  return {
    href: () => h.href,
    replace: (next) => {
      replaced.push(next);
      h.href = next;
    },
    activeElement: () => null,
    wide: () => wide,
    pageFallback: () => null,
    later: (run) => run(),
  };
}

function mount(door: ReactElement, { wide = true } = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <BesideHost email={EMAIL} canSwitchOff win={fakeWindow(wide)}>
        {door}
      </BesideHost>
    )
  );
}

/**
 * The session page as `/open/session/:id` lays it out (`OpenSurface`): the
 * page, and the beside slot next to it. `draw()` draws it again, as Next
 * does once the address changed.
 */
function mountPage(body: ReactElement) {
  const win = fakeWindow(h.width >= 640);
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const draw = () =>
    act(() =>
      root!.render(
        <BesideHost email={EMAIL} canSwitchOff win={win}>
          <div className="flex">
            <div className="min-w-0 flex-1">{body}</div>
            <BesideSlot placement="page" />
          </div>
        </BesideHost>
      )
    );
  draw();
  return draw;
}

/** Click; true when the click was left to the browser (the link is followed). */
function click(el: Element, init: MouseEventInit = {}): boolean {
  let followed = true;
  act(() => {
    followed = el.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        button: 0,
        ...init,
      })
    );
  });
  return followed;
}

function link(text: string): HTMLAnchorElement {
  const a = [...document.querySelectorAll("a")].find(
    (el) => el.textContent?.trim() === text
  );
  if (!a) throw new Error(`no link "${text}"`);
  return a;
}

function button(text: string): HTMLButtonElement {
  const b = [...document.querySelectorAll("button")].find(
    (el) => el.textContent?.trim() === text
  );
  if (!b) throw new Error(`no button "${text}"`);
  return b;
}

const ROOM_CARD = (
  <RoomSection
    room={{ state: "ok", channelId: ROOM, lastAt: null, latest: null }}
    name="Launch room"
    onRetry={() => {}}
  />
);

/** Every link-shaped door on the session page to its room. */
const LINK_DOORS: Array<[string, ReactElement, string]> = [
  ["the Room card's room name", ROOM_CARD, "Launch room"],
  [
    "Needs you's conversation door on a capture",
    <RoomDoor key="room-door" channelId={ROOM} />,
    "Open the conversation",
  ],
  [
    "an ask's conversation door (Needs you, the hand-back card)",
    <ConversationDoor
      key="ask-door"
      roomId={ROOM}
      sessionExit={{ href: PAGE } as never}
      label="Open the conversation"
    />,
    "Open the conversation",
  ],
];

/** A session page asked for its room (`?view=room`), its room id known or not yet. */
function ArrivingPage({
  asked,
  roomId,
}: {
  asked: boolean;
  roomId: string | null;
}) {
  useOpenBesideOnArrival(
    asked,
    "channel",
    roomId,
    roomId ? `/open/channel/${roomId}` : null
  );
  return <p>Session</p>;
}

describe("a door asking for the session's room opens it beside on arrival (finding fe236a17)", () => {
  it("once the room is known, it opens beside the session, once", () => {
    let setRoom: (id: string | null) => void = () => {};
    function Loading() {
      const [roomId, set] = useState<string | null>(null);
      setRoom = set;
      return <ArrivingPage asked roomId={roomId} />;
    }
    mount(<Loading />);
    expect(replaced).toEqual([]);
    act(() => setRoom(ROOM));
    expect(replaced).toEqual([BESIDE]);
    // The session read again (a refetch): the panel is not opened twice.
    act(() => setRoom(null));
    act(() => setRoom(ROOM));
    expect(replaced).toEqual([BESIDE]);
    expect(h.routerReplaced).toEqual([]);
  });

  it("where nothing opens beside (a phone), the room's page replaces the session page", () => {
    mount(<ArrivingPage asked roomId={ROOM} />, { wide: false });
    expect(replaced).toEqual([]);
    expect(h.routerReplaced).toEqual([ROOM_PAGE]);
  });

  it("not asked, nothing opens", () => {
    mount(<ArrivingPage asked={false} roomId={ROOM} />);
    expect(replaced).toEqual([]);
    expect(h.routerReplaced).toEqual([]);
  });
});

describe("the Room card's Open room opens the room beside the session", () => {
  it("a click opens it in the side panel, the session page stays", () => {
    mount(ROOM_CARD);
    click(button("Open room"));
    expect(replaced).toEqual([BESIDE]);
    expect(h.pushed).toEqual([]);
  });

  it("switched off, it opens the room's page", () => {
    window.localStorage.setItem(besideKey(EMAIL), "0");
    mount(ROOM_CARD);
    click(button("Open room"));
    expect(replaced).toEqual([]);
    expect(h.pushed).toEqual([ROOM_PAGE]);
  });

  it("on a phone (under 640 px), it opens the room's page", () => {
    mount(ROOM_CARD, { wide: false });
    click(button("Open room"));
    expect(replaced).toEqual([]);
    expect(h.pushed).toEqual([ROOM_PAGE]);
  });
});

describe.each(LINK_DOORS)("%s", (_name, door, text) => {
  it("is a link to the room's page", () => {
    mount(door);
    expect(link(text).getAttribute("href")).toBe(ROOM_PAGE);
  });

  it("a plain click opens the room in the side panel, the session page stays", () => {
    mount(door);
    expect(click(link(text))).toBe(false);
    expect(replaced).toEqual([BESIDE]);
  });

  it("a ⌘-click, a Ctrl-click or a middle click follows the link", () => {
    mount(door);
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { button: 1 }]) {
      expect(click(link(text), init), JSON.stringify(init)).toBe(true);
    }
    expect(replaced).toEqual([]);
  });

  it("switched off, a click follows the link to the room's page", () => {
    window.localStorage.setItem(besideKey(EMAIL), "0");
    mount(door);
    expect(click(link(text))).toBe(true);
    expect(replaced).toEqual([]);
  });
});

describe("on /open/session/:id, Open room ends in the side panel, never the room's page", () => {
  it("a click draws the room in the 370 px side panel beside the session, the page stays", () => {
    const draw = mountPage(ROOM_CARD);
    expect(document.querySelector("aside")).toBeNull();
    click(button("Open room"));
    draw();
    const panel = document.querySelector<HTMLElement>(
      'aside[data-beside-kind="channel"]'
    );
    expect(panel).not.toBeNull();
    // The side panel's own width and place, beside the page, not over it.
    expect(panel!.style.width).toBe("370px");
    expect(panel!.className).toContain("sticky");
    expect(panel!.hasAttribute("data-beside-overlay")).toBe(false);
    // The session page is still drawn, and nothing navigated.
    expect(button("Open room")).toBeTruthy();
    expect(h.href).toBe(BESIDE);
    expect(h.pushed).toEqual([]);
  });
});

describe("from 640 to 1024 px the room opens OVER the session page; a phone gets the page", () => {
  it("800 px: the panel lies over the page at the right edge, the page stays drawn", () => {
    h.width = 800;
    const draw = mountPage(ROOM_CARD);
    click(button("Open room"));
    draw();
    const panel = document.querySelector<HTMLElement>(
      'aside[data-beside-kind="channel"]'
    );
    expect(panel).not.toBeNull();
    expect(panel!.hasAttribute("data-beside-overlay")).toBe(true);
    expect(panel!.className).toContain("fixed");
    expect(panel!.className).toContain("right-0");
    expect(panel!.style.width).toBe("370px");
    // The session page is still mounted under it, and nothing navigated.
    expect(button("Open room")).toBeTruthy();
    expect(h.href).toBe(BESIDE);
    expect(h.pushed).toEqual([]);
  });

  it("500 px: the room's page, no panel", () => {
    h.width = 500;
    const draw = mountPage(ROOM_CARD);
    click(button("Open room"));
    draw();
    expect(document.querySelector("aside")).toBeNull();
    expect(replaced).toEqual([]);
    expect(h.pushed).toEqual([ROOM_PAGE]);
  });
});

describe("the switch is reachable from the panel itself", () => {
  it("switched off, a room opens as its page; turned back on from the panel's More, the next click opens beside", () => {
    window.localStorage.setItem(besideKey(EMAIL), "0");
    // The panel shown by its address (a copied link, Side panel from full
    // screen), while the switch is off.
    h.href = BESIDE;
    const draw = mountPage(ROOM_CARD);
    expect(
      document.querySelector('aside[data-beside-kind="channel"]')
    ).not.toBeNull();
    click(button("Open room"));
    expect(h.pushed).toEqual([ROOM_PAGE]);
    expect(replaced).toEqual([]);

    click(button(BESIDE_WORDS["panel.switch.on"]));
    expect(window.localStorage.getItem(besideKey(EMAIL))).toBe("1");
    draw();

    click(button("Open room"));
    expect(replaced).toEqual([BESIDE]);
    expect(h.pushed).toEqual([ROOM_PAGE]);
  });

  it("over a room drawn as its own page in the panel, the window has no second More: Full screen and Close only", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <BesideHost email={EMAIL} canSwitchOff win={fakeWindow(true)}>
          <BesidePageContext.Provider
            value={{
              onClose: () => {},
              onFullScreen: () => {},
              register: () => () => {},
            }}
          >
            {BESIDE_FRAME.page!({
              kind: "channel",
              id: ROOM,
              title: "Launch room",
              cell: () => <p>ROOM-CELL</p>,
            })}
          </BesidePageContext.Provider>
        </BesideHost>
      )
    );
    // The room's own ⋯ is its one menu (founder, 22 Dec 2026): the panel
    // draws no More over it; the switch stays in the side nav and full screen.
    const labels = [...document.querySelectorAll("button")].map(
      (el) => el.getAttribute("aria-label") ?? el.textContent?.trim()
    );
    expect(labels).not.toContain(BESIDE_WORDS["panel.more"]);
    expect(labels).not.toContain(BESIDE_WORDS["panel.switch.off"]);
    expect(labels).toContain(BESIDE_WORDS["panel.fullScreen"]);
    expect(labels).toContain(BESIDE_WORDS["panel.close"]);
    expect(document.body.textContent).toContain("ROOM-CELL");
  });
});
