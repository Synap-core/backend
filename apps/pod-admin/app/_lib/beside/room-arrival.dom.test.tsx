// @vitest-environment jsdom
/**
 * The two guards behind the room doors (`room-arrival.ts`), in a real DOM:
 * the room's full page replaces itself with the page it came from plus the
 * room beside it, and a plain click on ANY link to a room opens it beside.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  href: "",
  replaced: [] as string[],
  identity: { identity: "a@b.c", canGoHome: true as boolean | undefined },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => new URL(h.href, "http://pod.invalid").pathname,
  useRouter: () => ({
    push() {},
    replace: (to: string) => h.replaced.push(to),
  }),
  useSearchParams: () => new URL(h.href, "http://pod.invalid").searchParams,
}));
vi.mock("../receiver-shell", () => ({
  useReceiverIdentity: () => h.identity,
}));

import { BesideHost } from "./beside-host";
import type { BesideWindow } from "./beside-actions";
import { besideKey } from "./beside-model";
import { useRoomArrivesBeside } from "./room-arrival";
import { markFullScreen } from "./room-arrival-model";

const ID = "6f1c2c1e-0000-4000-8000-0000000000c1";
const EMAIL = "a@b.c";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let wide = true;

beforeEach(() => {
  at("/sessions");
  h.replaced = [];
  h.identity = { identity: EMAIL, canGoHome: true };
  wide = true;
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.matchMedia = ((query: string) => ({
    matches: wide,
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

/** The page the person is on, for the fake window and the real address. */
function at(path: string) {
  h.href = path;
  window.history.replaceState(null, "", path);
}

function fakeWindow(): BesideWindow {
  return {
    href: () => h.href,
    replace: (next) => void (h.href = next),
    activeElement: () => null,
    wide: () => wide,
    pageFallback: () => null,
    later: (run) => run(),
  };
}

function mount(node: ReactNode, host = true) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
  act(() =>
    root!.render(
      host ? (
        <BesideHost email={EMAIL} canSwitchOff win={fakeWindow()}>
          {node}
        </BesideHost>
      ) : (
        node
      )
    )
  );
}

function RoomPage({ active = true }: { active?: boolean }) {
  useRoomArrivesBeside(ID, active);
  return <p>room page</p>;
}

describe("A: the room's full page arrives beside the previous page", () => {
  it("a page was left: replaces with it plus the room beside", () => {
    // The host records the page the person is on.
    mount(<p>x</p>);
    act(() => root!.unmount());
    root = null;
    at("/sessions?tab=open");
    mount(<p>x</p>);
    act(() => root!.unmount());
    root = null;
    at(`/open/channel/${ID}`);
    mount(<RoomPage />);
    expect(h.replaced).toEqual([`/sessions?tab=open&beside=channel%3A${ID}`]);
  });

  it("reached directly (nothing remembered): Home with the room beside", () => {
    at(`/open/channel/${ID}`);
    mount(<RoomPage />);
    expect(h.replaced).toEqual([`/home?beside=channel%3A${ID}`]);
  });

  it("asked for full screen: stays, once", () => {
    markFullScreen(window.sessionStorage, "channel", ID);
    at(`/open/channel/${ID}`);
    mount(<RoomPage />);
    expect(h.replaced).toEqual([]);
  });

  it("the full page's own frame is not the panel's: inactive does nothing", () => {
    mount(<RoomPage active={false} />);
    expect(h.replaced).toEqual([]);
  });

  it("narrow, switched off, no host, or no console: stays", () => {
    wide = false;
    mount(<RoomPage />);
    expect(h.replaced).toEqual([]);
    act(() => root!.unmount());
    root = null;

    wide = true;
    window.localStorage.setItem(besideKey(EMAIL), "0");
    mount(<RoomPage />);
    expect(h.replaced).toEqual([]);
    act(() => root!.unmount());
    root = null;

    window.localStorage.clear();
    mount(<RoomPage />, false);
    expect(h.replaced).toEqual([]);
    act(() => root!.unmount());
    root = null;

    h.identity = { identity: EMAIL, canGoHome: false };
    mount(<RoomPage />);
    expect(h.replaced).toEqual([]);
  });
});

describe("B: a plain click on a room link opens it beside", () => {
  const ROOM = `/open/channel/${ID}`;
  function click(init: MouseEventInit = {}): boolean {
    const a = document.querySelector<HTMLAnchorElement>("a")!;
    const event = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      ...init,
    });
    act(() => {
      a.dispatchEvent(event);
    });
    return !event.defaultPrevented;
  }

  it("a plain <a> (no beside door) opens beside and stays on the page", () => {
    mount(<a href={ROOM}>room</a>);
    expect(click()).toBe(false);
    expect(h.href).toBe(`/sessions?beside=channel%3A${ID}`);
  });

  it("a modifier click, another page and a new tab keep the link", () => {
    mount(
      <>
        <a href={ROOM}>room</a>
      </>
    );
    expect(click({ metaKey: true })).toBe(true);
    expect(h.href).toBe("/sessions");
    act(() => root!.unmount());
    root = null;
    mount(<a href={`/open/session/${ID}`}>s</a>);
    expect(click()).toBe(true);
    act(() => root!.unmount());
    root = null;
    mount(
      <a href={ROOM} target="_blank">
        room
      </a>
    );
    expect(click()).toBe(true);
    expect(h.href).toBe("/sessions");
  });

  it("switched off: the link is followed", () => {
    window.localStorage.setItem(besideKey(EMAIL), "0");
    mount(<a href={ROOM}>room</a>);
    // The host reads the switch once mounted.
    expect(click()).toBe(true);
    expect(h.href).toBe("/sessions");
  });
});
