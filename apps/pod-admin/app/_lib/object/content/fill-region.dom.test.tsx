// @vitest-environment jsdom
/**
 * A filling frame in a BOUNDED region (`FillRegionContext`) stretches to it:
 * no measured pixel height, and every box from the frame up to the region is
 * `flex-1 min-h-0`. The room is drawn through its real chain (`ChannelRoom` →
 * `CellByKey` → `ModuleFrame`) in the three regions that provide it. A page
 * that scrolls (the `/open` reader) still measures.
 *
 * Without the region the frame took `height: 420px` here (jsdom lays nothing
 * out, so no measure succeeds); in the app it kept a height measured where
 * the box no longer was, the composer floating mid-panel.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  cell: {
    typeKey: "cell:acme:room",
    rendererType: "frame",
    rendererSource: "export default function Room() { return null; }",
    workspaceId: "ws-1",
  },
  modules: undefined as unknown,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/home",
  useRouter: () => ({ replace() {}, push() {}, back() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("../../../../lib/trpc", () => {
  const read = (data: unknown) => ({
    data,
    error: null,
    isLoading: data === undefined,
    refetch: () => {},
  });
  const leaf = (path = ""): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () =>
            path === ".widgetDefinitions.get"
              ? read(h.cell)
              : path === ".renderers.hostModuleManifest"
                ? read(h.modules)
                : read(undefined);
        if (key === "useMutation")
          return () => ({ mutate: () => undefined, isPending: false });
        if (key === "useUtils") return () => ({ client: {} });
        return leaf(`${path}.${key}`);
      },
    });
  return { trpc: leaf() };
});

import {
  ChannelRoom,
  type useRoomPlacement,
} from "../../../open/_views/channel-room";
import { OPEN_FRAME, OpenObject } from "../../../open/open-shell";
import { READER_FILL_BOTTOM_GAP } from "../../../open/reader-model";
import { BESIDE_FRAME } from "../../beside/beside-frame";
import { FillRegionContext } from "./fill-height";
import { HtmlFrame } from "./html-frame";
import { CellByKey } from "./rendered-object";
import { installHostModulesForTest } from "./host-modules-fixture";
import { forgetHostModules } from "./use-host-modules";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ID = "44444444-4444-4444-8444-444444444444";
const ROOM: ReturnType<typeof useRoomPlacement> = {
  placement: { state: "cell", cellKey: "cell:acme:room" },
  retry: () => {},
};

let root: Root | null = null;
let container: HTMLDivElement;

beforeEach(async () => {
  forgetHostModules();
  h.modules = await installHostModulesForTest({
    react: "r",
    reactDom: "rd",
    reactDomClient: "rdc",
    jsxRuntime: "jsx",
    tokensCss: ":root{}",
  });
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function mount(el: ReactElement) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(el));
}

const room = (page?: Parameters<typeof ChannelRoom>[0]["page"]): ReactNode => (
  <ChannelRoom
    room={ROOM}
    channelId={ID}
    workspaceId="ws-1"
    title="Room"
    {...(page ? { page } : {})}
  />
);

/** The frame stretches, and so does every box between it and `region`. */
function expectStretched(region: string) {
  const top = container.querySelector(region);
  const frame = container.querySelector("iframe");
  expect(top, region).not.toBeNull();
  expect(frame).not.toBeNull();
  expect(frame!.style.height).toBe("");
  expect(frame!.classList.contains("h-full")).toBe(true);
  let box = frame!.parentElement!;
  // The box the frame sits in: a flex child, its frame `h-full`.
  expect([...box.classList]).toEqual(
    expect.arrayContaining(["flex-1", "min-h-0"])
  );
  for (box = box.parentElement!; box !== top; box = box.parentElement!) {
    expect([...box.classList], box.outerHTML.slice(0, 160)).toEqual(
      expect.arrayContaining(["flex", "flex-col", "flex-1", "min-h-0"])
    );
  }
}

describe("a filling frame in a bounded region stretches to it", () => {
  it("the beside panel's page", () => {
    mount(
      <>
        {BESIDE_FRAME.page!({
          kind: "channel",
          id: ID,
          title: "Room",
          cell: room,
        })}
      </>
    );
    expectStretched('[data-page-cell="side"]');
  });

  it("the full-page room", () => {
    mount(
      <>
        {OPEN_FRAME.page!({
          kind: "channel",
          id: ID,
          title: "Room",
          cell: room,
        })}
      </>
    );
    expectStretched("main");
  });

  it("an older bundle's room box, which keeps its own height", () => {
    mount(<>{room()}</>);
    expectStretched('[data-testid="channel-room"]');
  });

  it("its loading skeleton too", () => {
    h.modules = undefined;
    mount(<>{room()}</>);
    const skeleton = container.querySelector<HTMLElement>(".shimmer-pulse")!;
    expect(skeleton.style.height).toBe("");
    expect([...skeleton.classList]).toEqual(
      expect.arrayContaining(["flex-1", "min-h-0"])
    );
  });

  it("a stored HTML page's box too", () => {
    mount(
      <FillRegionContext.Provider value>
        <HtmlFrame html="<p>x</p>" workspaceId="ws-1" title="Page" fill />
      </FillRegionContext.Provider>
    );
    const box = container.querySelector<HTMLElement>("[data-frame-fill]")!;
    expect(box.style.height).toBe("");
    expect([...box.classList]).toEqual(
      expect.arrayContaining(["flex-1", "min-h-0"])
    );
  });
});

describe("a page that scrolls still measures", () => {
  it("a frame in the /open reader takes the height under it", () => {
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
      {},
    ] as unknown as DOMRectList);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      top: 100,
    } as DOMRect);
    mount(
      <OpenObject reader="fill" header={{ kind: "view", title: "Board" }}>
        <CellByKey
          cellKey="cell:acme:room"
          identity={{}}
          workspaceId="ws-1"
          title="Board"
          fill
          fallback={null}
        />
      </OpenObject>
    );
    const frame = container.querySelector("iframe")!;
    expect(frame.style.height).toBe(
      `${window.innerHeight - 100 - READER_FILL_BOTTOM_GAP}px`
    );
    expect(frame.classList.contains("h-full")).toBe(false);
  });
});
