// @vitest-environment jsdom
/**
 * `/desktop/palette` with the real bar provider, its items hook and the open
 * door, in the desktop app (a stand-in of its bridge, whose acts and events
 * are the app's) and in a browser. The bar itself is a probe: which bar is
 * drawn is `command-bar-overlay.dom.test.tsx`'s.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/desktop/palette",
  useRouter: () => ({ push: h.push, replace() {} }),
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "dark", setTheme() {} }),
}));
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      preferences: { yourApps: { prefetch: async () => undefined } },
      widgetDefinitions: { listMeta: { prefetch: async () => undefined } },
    }),
    widgetDefinitions: {
      listMeta: { useQuery: () => ({ data: [] }) },
    },
    preferences: {
      yourApps: {
        useQuery: () => ({
          data: {
            apps: [
              {
                key: "document:d1",
                kind: "document",
                name: "Plan",
                documentId: "d1",
              },
            ],
            externalApps: [],
          },
        }),
      },
    },
  },
}));

import { COMMAND_BAR_HOST_ITEMS_MAX } from "@synap-core/types/cell-bridge";
import { DESKTOP_ITEMS_MAX } from "../../../lib/desktop-app";
import {
  CommandBarProvider,
  type CommandBarSlotProps,
} from "../../_lib/command-bar/command-bar";
import {
  useCommandBarHost,
  type CommandBarHost,
} from "../../_lib/command-bar/command-bar-host";
import {
  useHostItems,
  type HostItemsDoor,
} from "../../_lib/command-bar/use-host-items";
import { DesktopPalette, KEEP_MS } from "./desktop-palette";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const windowRow = (n: number) => ({
  id: `window:${n}`,
  kind: "place",
  label: `Window ${n}`,
  atRest: true,
});

/** The app's side of the bridge: its acts, its window and its events. */
function fakeApp() {
  const app = {
    visible: false,
    query: "",
    items: [windowRow(1)] as unknown,
    refuses: false,
    calls: [] as Array<[string, unknown]>,
    heard: new Map<string, (input: unknown) => void>(),
    async show(query = "") {
      app.visible = true;
      app.query = query;
      await act(async () => app.heard.get("palette.shown")?.(undefined));
    },
    async hide(keep: boolean) {
      app.visible = false;
      await act(async () => app.heard.get("palette.hidden")?.({ keep }));
    },
    said: (name: string) => app.calls.filter(([n]) => n === name),
  };
  (window as { synapDesktop?: unknown }).synapDesktop = {
    call: async (name: string, input: unknown) => {
      app.calls.push([name, input]);
      if (app.refuses) return { error: "Only the palette may ask this." };
      if (name !== "palette.items") return { result: null };
      const { visible, query, items } = app;
      return { result: { visible, query, items } };
    },
    on: (name: string, heard: (input: unknown) => void) => {
      app.heard.set(name, heard);
      return () => app.heard.delete(name);
    },
  };
  return app;
}

// What the bar was given at each draw, and each of its openings.
const bar = {
  props: undefined as unknown as CommandBarSlotProps,
  host: null as CommandBarHost | null,
  door: undefined as unknown as HostItemsDoor,
  openings: [] as Array<{ query?: string; ids: string[] }>,
};
function Probe(props: CommandBarSlotProps) {
  const door = useHostItems(props.isOpen);
  if (props.isOpen && !bar.props?.isOpen)
    bar.openings.push({
      query: props.initialQuery,
      ids: door.items.map((i) => i.id),
    });
  Object.assign(bar, { props, door, host: useCommandBarHost() });
  return null;
}

let root: Root;
let box: HTMLDivElement;
async function mount() {
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () =>
    root.render(
      <CommandBarProvider
        signedIn
        role="member"
        bar={(props) => <Probe {...props} />}
      >
        <DesktopPalette />
        <a href="/open/entity/e1">A link</a>
      </CommandBarProvider>
    )
  );
}
/** Clicks the page's link; whether the browser would have followed it. */
function clickLink(): boolean {
  let follows = false;
  const last = (e: Event) => {
    follows = !e.defaultPrevented;
    e.preventDefault(); // jsdom has nowhere to go
  };
  window.addEventListener("click", last, { once: true });
  act(() => box.querySelector("a")!.click());
  return follows;
}
const bare = () => box.querySelector("style") !== null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  h.push.mockClear();
  Object.assign(bar, { props: undefined, host: null, openings: [] });
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  delete (window as { synapDesktop?: unknown }).synapDesktop;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("in a browser", () => {
  it("is the bar, open, and a pick goes to its page", async () => {
    await mount();
    expect(bar.props.isOpen).toBe(true);
    expect(bar.host).toMatchObject({ app: null, items: [] });
    expect(bare(), "the page keeps its background").toBe(false);
    act(() => bar.door.run("pin:document:d1"));
    expect(h.push).toHaveBeenCalledWith("/open/document/d1");
    expect(clickLink()).toBe(true);
  });

  it("is the same in another window of the app, which refuses its acts", async () => {
    fakeApp().refuses = true;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await mount();
    expect(bar.props.isOpen).toBe(true);
    expect(bar.host?.app).toBeNull();
    expect(clickLink()).toBe(true);
  });
});

describe("in the app's palette window", () => {
  it("waits closed while the window is hidden, and opens with the computer's items at the show", async () => {
    const app = fakeApp();
    await mount();
    expect(bar.props.isOpen).toBe(false);
    expect(bare()).toBe(true);
    app.items = [windowRow(7)];
    await app.show("invoice");
    expect(bar.openings).toHaveLength(1);
    expect(bar.openings[0]!.query).toBe("invoice");
    expect(bar.openings[0]!.ids[0]).toBe("desktop:window:7");
    expect(bar.openings[0]!.ids).toContain("pin:document:d1");
  });

  it("opens at once when the window was shown before the page was ready", async () => {
    const app = fakeApp();
    app.visible = true;
    await mount();
    expect(bar.props.isOpen).toBe(true);
  });

  it("hands every pick to the app and never leaves its page", async () => {
    const app = fakeApp();
    await mount();
    await app.show();
    act(() => bar.door.run("pin:document:d1"));
    expect(clickLink()).toBe(false);
    expect(app.said("palette.open").map(([, url]) => url)).toEqual([
      new URL("/open/document/d1", window.location.href).href,
      new URL("/open/entity/e1", window.location.href).href,
    ]);
    expect(h.push).not.toHaveBeenCalled();
  });

  /** Whether the person just pressed a key or clicked in this window. */
  const activation = (isActive: boolean) =>
    Object.defineProperty(navigator, "userActivation", {
      configurable: true,
      value: { isActive },
    });

  it("runs a computer's item by the app's own id, after a key or a click", async () => {
    const app = fakeApp();
    await mount();
    await app.show();
    activation(true);
    act(() => bar.door.run("desktop:window:1"));
    expect(app.said("palette.run")).toEqual([["palette.run", "window:1"]]);
  });

  it("runs none on a message alone", async () => {
    const app = fakeApp();
    await mount();
    await app.show();
    activation(false);
    act(() => bar.door.run("desktop:window:1"));
    expect(app.said("palette.run")).toEqual([]);
  });

  it("drops what is not an item and caps what is", async () => {
    const app = fakeApp();
    app.items = [
      { id: "no-label", kind: "place" },
      { id: "x", kind: "script", label: "Not a kind" },
      "text",
      ...Array.from({ length: 300 }, (_, n) => windowRow(n)),
    ];
    await mount();
    await app.show();
    const mine = bar.door.items.filter((i) => i.id.startsWith("desktop:"));
    expect(mine).toHaveLength(DESKTOP_ITEMS_MAX);
    expect(mine[0]!.id).toBe("desktop:window:0");
    expect(mine.filter((i) => i.atRest)).toHaveLength(4);
    expect(bar.door.items.length).toBeLessThanOrEqual(
      COMMAND_BAR_HOST_ITEMS_MAX
    );
    expect(bar.door.items.map((i) => i.id)).toContain("pin:document:d1");
  });

  it("keeps the bar open when the person looks elsewhere, and finds it again", async () => {
    const app = fakeApp();
    await mount();
    await app.show();
    await app.hide(true);
    expect(bar.props.isOpen).toBe(true);
    expect(bar.host?.away).toBe(true);
    vi.setSystemTime(Date.now() + KEEP_MS - 1_000);
    await app.show();
    expect(bar.host?.away).toBe(false);
    expect(bar.openings, "the same opening").toHaveLength(1);
  });

  it.each([
    ["too long after", KEEP_MS + 1_000, ""],
    ["on words handed over", 1_000, "invoice"],
  ])("opens fresh %s, without closing the window", async (_, wait, words) => {
    const app = fakeApp();
    await mount();
    await app.show();
    await app.hide(true);
    vi.setSystemTime(Date.now() + wait);
    await app.show(words);
    expect(bar.openings).toHaveLength(2);
    expect(bar.openings[1]!.query).toBe(words);
    expect(app.said("palette.closed")).toEqual([]);
  });

  it("a deliberate close clears it and closes the window", async () => {
    const app = fakeApp();
    await mount();
    await app.show();
    act(() => bar.props.onClose());
    expect(app.said("palette.closed")).toHaveLength(1);
    await app.show();
    expect(bar.openings).toHaveLength(2);
    // The shortcut, pressed on the open palette, is one too.
    await app.hide(false);
    expect(bar.props.isOpen).toBe(false);
  });
});
