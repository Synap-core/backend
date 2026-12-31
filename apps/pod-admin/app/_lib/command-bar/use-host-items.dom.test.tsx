// @vitest-environment jsdom
/**
 * "Open as a desktop" in the bar's items (`useHostItems`): only in the desktop
 * app, only when the app lists the act, only on a session's or a goal's page;
 * a pick asks the app on the person's own key or click, and says so when the
 * app could not. The app is a stand-in of its bridge.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({ path: "/", receipt: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => h.path,
  useRouter: () => ({ push() {}, replace() {} }),
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "dark", setTheme() {} }),
}));
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    widgetDefinitions: { listMeta: { useQuery: () => ({ data: [] }) } },
    preferences: {
      yourApps: {
        useQuery: () => ({ data: { apps: [], externalApps: [] } }),
      },
    },
  },
}));
vi.mock("../receipt/decision-receipt-toast", () => ({
  showReceipt: h.receipt,
}));

import { useHostItems, type HostItemsDoor } from "./use-host-items";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const calls: Array<[string, unknown]> = [];
function fakeApp(acts: string[] | null, openError?: string) {
  (window as { synapDesktop?: unknown }).synapDesktop = {
    call: async (name: string, input: unknown) => {
      calls.push([name, input]);
      if (name === "app.about")
        return acts
          ? { result: { acts } }
          : { error: "This computer has no such act." };
      return openError ? { error: openError } : { result: { opened: 3 } };
    },
    on: () => () => {},
  };
}

const activation = (isActive: boolean) =>
  Object.defineProperty(navigator, "userActivation", {
    configurable: true,
    value: { isActive },
  });

let door: HostItemsDoor;
function Probe() {
  door = useHostItems();
  return null;
}

let root: Root;
async function mount(path: string) {
  h.path = path;
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
}
const row = () => door.items.find((i) => i.id === "as-desktop");
const opened = () => calls.filter(([n]) => n === "desktop.open");

beforeEach(() => {
  calls.length = 0;
  h.receipt.mockClear();
  activation(true);
});
afterEach(async () => {
  await act(async () => root.unmount());
  delete (window as { synapDesktop?: unknown }).synapDesktop;
});

describe("open as a desktop", () => {
  it("opens the goal whose page the person is on", async () => {
    fakeApp(["app.about", "desktop.open"]);
    await mount("/open/track/g1");
    expect(row()?.label).toBe("Open as a desktop");
    await act(async () => door.run("as-desktop"));
    expect(opened()).toEqual([["desktop.open", { kind: "goal", id: "g1" }]]);
    expect(h.receipt).not.toHaveBeenCalled();
  });

  it("asks nothing without the person's own key or click", async () => {
    fakeApp(["desktop.open"]);
    await mount("/open/session/s1");
    activation(false);
    await act(async () => door.run("as-desktop"));
    expect(opened()).toEqual([]);
  });

  it("says what the app answered when it could not", async () => {
    fakeApp(["desktop.open"], "Your pod did not answer.");
    await mount("/open/session/s1");
    await act(async () => door.run("as-desktop"));
    expect(h.receipt).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: "danger",
        description: "Your pod did not answer.",
      })
    );
  });

  it.each([
    ["an app without the act", ["app.about", "palette.items"]],
    ["an app that cannot say its acts", null],
  ])("shows nothing in %s", async (_, acts) => {
    fakeApp(acts);
    await mount("/open/session/s1");
    expect(row()).toBeUndefined();
  });

  it("shows nothing in a browser, or on another page", async () => {
    await mount("/open/session/s1");
    expect(row()).toBeUndefined();
    await act(async () => root.unmount());
    fakeApp(["desktop.open"]);
    await mount("/open/document/d1");
    expect(row()).toBeUndefined();
  });
});
