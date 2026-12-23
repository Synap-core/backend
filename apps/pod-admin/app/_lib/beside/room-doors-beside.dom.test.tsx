// @vitest-environment jsdom
/**
 * Every door that opens a room opens it in the SIDE PANEL first (founder,
 * 19 Dec 2026: "the room is still not opened as a side panel, but as a full
 * view, I asked to be opened as side panel at first!").
 *
 * The doors #2168 left on the page, each mounted in a real DOM inside a
 * real `BesideHost` whose window is a fake, and clicked:
 *
 *   • a link whose object is known only at run time (`ObjectPageLink`): a
 *     made object, a hand-back ref, a connection, a deliverable, a next step;
 *   • a room named in prose (`[[channel:<id>]]`, `ObjectRefChip`);
 *   • a session's made room (`MadeRow`);
 *   • the room a source's record landed in (`LandedDoor`);
 *   • the command bar, mounted above every page frame: the page's host
 *     reports its door up to it (`BesideReport`);
 *   • a receiver page (`/proposal/*`, `/open/*`) holds a host
 *     (`ReceiverBeside`);
 *   • a command bar result and a "What happened" row (founder, 22 Dec 2026:
 *     both visited the room's full page before it went beside);
 *   • the panel head's "Open as a page", which must reach the full page and
 *     stay there.
 *
 * A plain click writes `?beside=channel:<id>` and stays on the page; a
 * ⌘-click follows the link; any other page stays a plain link.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const h = vi.hoisted(() => ({
  href: "",
  pushed: [] as string[],
  /** What the find door answers in the command bar. */
  find: undefined as unknown,
  /** The rows "What happened" draws. */
  entries: [] as unknown[],
}));

vi.mock("../happened/happened-model", async (original) => ({
  ...(await original<typeof import("../happened/happened-model")>()),
  happenedEntries: () => h.entries,
}));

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
  usePathname: () => "/home",
  useRouter: () => ({
    push: (href: string) => h.pushed.push(href),
    replace() {},
  }),
  useSearchParams: () => new URL(h.href, "http://pod.invalid").searchParams,
}));

vi.mock("../../../lib/trpc", () => {
  const leaf = (path = ""): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () =>
            path === ".knowledge.find"
              ? { data: h.find, isLoading: false, isError: false }
              : path === ".signals.list"
                ? { data: { signals: [] }, isLoading: false, isError: false }
                : { data: undefined, isLoading: true, error: null };
        if (key === "useMutation")
          return () => ({ mutate: () => undefined, isPending: false });
        if (key === "useUtils") return () => leaf();
        return leaf(`${path}.${key}`);
      },
    });
  return { trpc: leaf() };
});

import { BesideHost, useBeside } from "./beside-host";
import type { BesideWindow } from "./beside-actions";
import { besideKey } from "./beside-model";
import { ObjectPageLink } from "./beside-door";
import { BesideSlot, ReceiverBeside } from "./beside-panel";
import { consumeFullScreen } from "./room-arrival-model";
import { ObjectRefChip } from "../object/content/object-ref";
import { MadeRow } from "../object/views/session-made";
import { LandedDoor } from "../../(admin)/sources/_lib/source-trail-panel";
import { CommandBarProvider } from "../command-bar/command-bar";
import { SearchModal } from "../../(admin)/components/search-modal";
import { HappenedSection } from "../happened/happened-section";

const ROOM = "6f1c2c1e-0000-4000-8000-0000000000c1";
const ENTITY = "6f1c2c1e-0000-4000-8000-0000000000e1";
const EMAIL = "founder@example.com";
const PAGE = "/home";
const ROOM_PAGE = `/open/channel/${ROOM}`;
const BESIDE = `${PAGE}?beside=channel%3A${ROOM}`;

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let replaced: string[] = [];

beforeEach(() => {
  h.href = PAGE;
  h.pushed = [];
  h.find = undefined;
  h.entries = [];
  window.sessionStorage.clear();
  replaced = [];
  window.localStorage.clear();
  window.matchMedia = ((query: string) => ({
    matches: true,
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

function fakeWindow(): BesideWindow {
  return {
    href: () => h.href,
    replace: (next) => {
      replaced.push(next);
      h.href = next;
    },
    activeElement: () => null,
    wide: () => true,
    pageFallback: () => null,
    later: (run) => run(),
  };
}

function mount(door: ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      // The command bar's dictation reads through TanStack Query, as in the
      // app (no MediaRecorder here, so it never asks).
      <QueryClientProvider client={new QueryClient()}>
        <BesideHost email={EMAIL} canSwitchOff win={fakeWindow()}>
          {door}
        </BesideHost>
      </QueryClientProvider>
    )
  );
}

/** Clicks the link to `href`; true when the click followed the link. */
function click(href: string, init: MouseEventInit = {}): boolean {
  const a = document.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);
  expect(a, `a link to ${href}`).not.toBeNull();
  const event = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    button: 0,
    ...init,
  });
  act(() => {
    a!.dispatchEvent(event);
  });
  return !event.defaultPrevented;
}

describe("a link whose page is known only at run time (ObjectPageLink)", () => {
  it("a room's page opens beside on a plain click", () => {
    mount(<ObjectPageLink href={ROOM_PAGE}>The room</ObjectPageLink>);
    expect(click(ROOM_PAGE)).toBe(false);
    expect(replaced).toEqual([BESIDE]);
  });

  it("a ⌘-click follows the link to the room's page", () => {
    mount(<ObjectPageLink href={ROOM_PAGE}>The room</ObjectPageLink>);
    expect(click(ROOM_PAGE, { metaKey: true })).toBe(true);
    expect(replaced).toEqual([]);
  });

  it("switched off, the room's page opens (the person's own choice)", () => {
    window.localStorage.setItem(besideKey(EMAIL), "0");
    mount(<ObjectPageLink href={ROOM_PAGE}>The room</ObjectPageLink>);
    expect(click(ROOM_PAGE)).toBe(true);
    expect(replaced).toEqual([]);
  });

  it("any other object's page stays a plain link", () => {
    const page = `/open/entity/${ENTITY}`;
    mount(<ObjectPageLink href={page}>Ana</ObjectPageLink>);
    expect(click(page)).toBe(true);
    expect(replaced).toEqual([]);
  });
});

describe("the doors that may name a room", () => {
  it("a room named in prose ([[channel:<id>]])", () => {
    mount(
      <ObjectRefChip
        objectRef={{ markerKind: "channel", id: ROOM }}
        label="The room"
      />
    );
    expect(click(ROOM_PAGE)).toBe(false);
    expect(replaced).toEqual([BESIDE]);
  });

  it("a room a session made", () => {
    mount(
      <MadeRow
        output={{ id: "o1", kind: "channel", refId: ROOM, title: "The room" }}
      />
    );
    expect(click(ROOM_PAGE)).toBe(false);
    expect(replaced).toEqual([BESIDE]);
  });

  it("the room a source's record landed in", () => {
    mount(
      <LandedDoor
        landed={{
          type: "channel",
          id: ROOM,
          title: "The room",
          profileSlug: null,
          workspaceId: null,
        }}
      />
    );
    expect(click(ROOM_PAGE)).toBe(false);
    expect(replaced).toEqual([BESIDE]);
  });
});

/** Says whether a beside door reaches where it is drawn. */
function DoorProbe({ name }: { name: string }) {
  return <span data-probe={name}>{useBeside() ? "door" : "none"}</span>;
}
const probe = (name: string) =>
  document.querySelector(`[data-probe="${name}"]`)?.textContent;

describe("UI outside the page's host reaches its beside door", () => {
  it("the command bar is handed the page host's door while it is mounted", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const draw = (withPage: boolean) =>
      act(() =>
        root!.render(
          <CommandBarProvider
            signedIn
            role="admin"
            bar={() => <DoorProbe name="bar" />}
          >
            {withPage ? (
              <BesideHost email={EMAIL} canSwitchOff win={fakeWindow()}>
                <DoorProbe name="page" />
              </BesideHost>
            ) : null}
          </CommandBarProvider>
        )
      );
    draw(true);
    expect(probe("page")).toBe("door");
    expect(probe("bar")).toBe("door");
    // The page left (a route with no host): the bar holds no stale door.
    draw(false);
    expect(probe("bar")).toBe("none");
  });

  it("a receiver page (/proposal, /open) holds a beside host", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <ReceiverBeside email={EMAIL} canSwitchOff={false}>
          <DoorProbe name="receiver" />
        </ReceiverBeside>
      )
    );
    expect(probe("receiver")).toBe("door");
  });
});

describe("a command bar result", () => {
  async function pick(init: MouseEventInit = {}) {
    h.find = {
      entities: {
        matches: [
          { id: ROOM, kind: "entity", title: "Founder room", open: ROOM_PAGE },
        ],
      },
    };
    mount(<SearchModal isOpen onClose={() => {}} initialQuery="founder" />);
    // The words rest before the find door is asked.
    await act(() => new Promise((done) => setTimeout(done, 400)));
    const row = [...document.querySelectorAll('[role="option"]')].find((el) =>
      el.textContent?.includes("Founder room")
    );
    expect(row, "the found room's row").toBeDefined();
    act(() => {
      row!.dispatchEvent(
        new MouseEvent("click", { bubbles: true, button: 0, ...init })
      );
    });
  }

  it("that names a room opens it beside, its page never visited", async () => {
    await pick();
    expect(replaced).toEqual([BESIDE]);
    expect(h.pushed).toEqual([]);
  });

  it("switched off, goes to the room's page", async () => {
    window.localStorage.setItem(besideKey(EMAIL), "0");
    await pick();
    expect(h.pushed).toEqual([ROOM_PAGE]);
    expect(replaced).toEqual([]);
  });

  it("⌘-clicked, asks for the page: it does not bounce back beside", async () => {
    await pick({ metaKey: true });
    expect(h.pushed).toEqual([ROOM_PAGE]);
    expect(consumeFullScreen(window.sessionStorage, "channel", ROOM)).toBe(
      true
    );
  });
});

describe('a "What happened" row', () => {
  function draw() {
    h.entries = [
      {
        key: "e1",
        at: "2026-12-22T09:00:00.000Z",
        who: "Ana",
        text: "Posted in the room",
        mark: { state: "done", glyph: "check", tone: "default" },
        door: { kind: "channel", id: ROOM },
      },
    ];
    mount(
      <HappenedSection
        scope={{ workspaceId: ENTITY }}
        showAllHref={() => "/history"}
      />
    );
  }

  it("about a room is a link to it that opens beside on a plain click", () => {
    draw();
    expect(click(ROOM_PAGE)).toBe(false);
    expect(replaced).toEqual([BESIDE]);
    expect(h.pushed).toEqual([]);
  });

  it("switched off, the link leads to the room's page", () => {
    window.localStorage.setItem(besideKey(EMAIL), "0");
    draw();
    expect(click(ROOM_PAGE)).toBe(true);
    expect(replaced).toEqual([]);
  });
});

describe("the panel head's Open as a page", () => {
  it("goes to the room's page and asks to stay full screen", () => {
    h.href = BESIDE;
    mount(<BesideSlot placement="shell" />);
    act(() => {
      document
        .querySelector<HTMLAnchorElement>(`aside a[href="${ROOM_PAGE}"]`)!
        .dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            button: 0,
          })
        );
    });
    expect(h.pushed).toEqual([ROOM_PAGE]);
    // Rules out "the full page bounces back beside".
    expect(consumeFullScreen(window.sessionStorage, "channel", ROOM)).toBe(
      true
    );
    // Rules out "the room click guard re-opens it beside instead".
    expect(replaced).toEqual([]);
  });
});
