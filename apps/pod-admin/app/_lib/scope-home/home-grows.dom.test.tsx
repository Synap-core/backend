// @vitest-environment jsdom
/**
 * A Home's frame starts at the height left under it in the window and GROWS to
 * the height its cell reports (`synap:resize`), so the page scrolls and no
 * part of the Home hides in a scroll inside the frame. Driven through the real
 * chain: `ScopeHome` → `CellByKey` → `ModuleFrame`, and the frame's own
 * message. The same cell filling any other page keeps the window's height.
 *
 * Not seen here: a browser's layout (jsdom lays nothing out, so where the box
 * sits is stubbed) and what a real cell reports.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({ modules: undefined as unknown }));
const SPACE = "22222222-2222-4222-8222-222222222222";
const HOME = "cell:acme:home";

vi.mock("next/navigation", () => ({
  usePathname: () => "/workspaces/x",
  useRouter: () => ({ replace() {}, push() {}, back() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("../../../lib/trpc", () => {
  const answers: Record<string, () => unknown> = {
    ".widgetDefinitions.get": () => ({
      typeKey: "cell:acme:home",
      rendererType: "frame",
      rendererSource: "export default function Home() { return null; }",
      workspaceId: "ws-1",
    }),
    ".renderers.hostModuleManifest": () => h.modules,
    ".surfaces.context": () => ({
      anchor: null,
      workspaceId: "ws-1",
      projectId: null,
      goalId: null,
      filters: {},
      brand: null,
      locale: "en",
      theme: "light",
    }),
  };
  const leaf = (path = ""): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () => {
            const data = answers[path]?.();
            return {
              data,
              error: null,
              isError: false,
              isLoading: data === undefined,
              refetch: () => {},
            };
          };
        if (key === "useMutation")
          return () => ({ mutate: () => undefined, isPending: false });
        if (key === "useUtils") return () => ({ client: {} });
        return leaf(`${path}.${key}`);
      },
    });
  return { trpc: leaf() };
});

import { installHostModulesForTest } from "../object/content/host-modules-fixture";
import { CellByKey } from "../object/content/rendered-object";
import { forgetHostModules } from "../object/content/use-host-modules";
import type { HomeState } from "./model";
import { ScopeHome, type HomeControl, type HomeScope } from "./scope-home";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const scope: HomeScope = {
  of: "workspace",
  id: SPACE,
  name: "Music",
  workspaceId: SPACE,
};
const drawn = { state: "cell", cellKey: HOME } as HomeState;
const TOP = 100;
/** The window under the frame, less the page's own bottom padding (96). */
const left = () => window.innerHeight - TOP - 96;

let root: Root | null = null;
let box: HTMLDivElement;

beforeEach(async () => {
  forgetHostModules();
  h.modules = await installHostModulesForTest({
    react: "r",
    reactDom: "rd",
    reactDomClient: "rdc",
    jsxRuntime: "jsx",
    tokensCss: ":root{}",
  });
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    {},
  ] as unknown as DOMRectList);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    top: TOP,
  } as DOMRect);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function mount(el: ReactElement): HTMLIFrameElement {
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() => root!.render(el));
  const frame = box.querySelector("iframe");
  expect(frame, box.innerHTML.slice(0, 400)).not.toBeNull();
  return frame!;
}

/** The cell says how tall it is, as its frame does. */
async function report(frame: HTMLIFrameElement, height: number) {
  const event = new MessageEvent("message", {
    data: { type: "synap:resize", height },
    origin: "null",
  });
  Object.defineProperty(event, "source", { value: frame.contentWindow });
  await act(async () => void window.dispatchEvent(event));
}

describe("a Home's frame", () => {
  it("is at least the height left under it, and grows to what its cell reports", async () => {
    const frame = mount(
      <ScopeHome scope={scope} control={{} as HomeControl} read={drawn} />
    );
    expect(left()).toBeGreaterThan(420);
    expect(frame.style.height).toBe(`${left()}px`);

    await report(frame, 2400);
    expect(frame.style.height).toBe("2400px");

    // Shorter content (a search that narrowed it): never under the window's.
    await report(frame, 300);
    expect(frame.style.height).toBe(`${left()}px`);
  });

  it("another page's filling cell keeps the window's height whatever it reports", async () => {
    const frame = mount(
      <CellByKey
        cellKey={HOME}
        identity={{ anchor: { kind: "workspace", id: SPACE } }}
        workspaceId={SPACE}
        title="Board"
        fill
        fallback={null}
      />
    );
    await report(frame, 2400);
    expect(frame.style.height).toBe(`${left()}px`);
  });
});
