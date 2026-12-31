// @vitest-environment jsdom
/**
 * "Open as a desktop" in the bar's items (`useHostItems`): only in the desktop
 * app, only when the app lists the act, only on a session's or a goal's page;
 * a pick asks the app on the person's own key or click, and says so when the
 * app could not. The app is a stand-in of its bridge.
 *
 * And its lists: read again when the bar opens on an old one, over the real
 * React Query, whatever became of the refresh. That the cell draws the rows
 * of its show is `command-bar-overlay.dom.test.tsx`'s.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  path: "/",
  receipt: vi.fn(),
  /** The pod's cells, by name; null: the read fails. */
  cells: [] as string[] | null,
  asked: [] as string[],
}));
vi.mock("next/navigation", () => ({
  usePathname: () => h.path,
  useRouter: () => ({ push() {}, replace() {} }),
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "dark", setTheme() {} }),
}));
vi.mock("../../../lib/trpc", async () => {
  const { useQuery, useQueryClient } = await import("@tanstack/react-query");
  const { useMemo } = await import("react");
  type Options = { staleTime: number };
  const read = (name: "apps" | "cells") => ({
    queryKey: [name],
    retry: false,
    queryFn: async () => {
      h.asked.push(name);
      if (name === "apps") return { apps: [], externalApps: [] };
      if (!h.cells) throw new Error("sample failure");
      return h.cells.map((cell) => ({
        typeKey: `generated:${cell}`,
        name: cell,
        workspaceId: "s1",
      }));
    },
  });
  const hook = (name: "apps" | "cells") => ({
    useQuery: (_: undefined, options: Options) =>
      useQuery<unknown>({ ...read(name), ...options }),
  });
  return {
    trpc: {
      useUtils: () => {
        const client = useQueryClient();
        return useMemo(() => {
          const door = (name: "apps" | "cells") => ({
            prefetch: (_: undefined, options: Options) =>
              client.prefetchQuery<unknown>({ ...read(name), ...options }),
          });
          return {
            preferences: { yourApps: door("apps") },
            widgetDefinitions: { listMeta: door("cells") },
          };
        }, [client]);
      },
      preferences: { yourApps: hook("apps") },
      widgetDefinitions: { listMeta: hook("cells") },
    },
  };
});
vi.mock("../receipt/decision-receipt-toast", () => ({
  showReceipt: h.receipt,
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
function Probe({ isOpen }: { isOpen: boolean }) {
  door = useHostItems(isOpen);
  return null;
}

let root: Root;
let client: QueryClient;
/** The bar, open or closed; the reads it asked have answered. */
async function bar(isOpen: boolean) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe isOpen={isOpen} />
      </QueryClientProvider>
    )
  );
  await act(async () => {
    await vi.waitFor(() => expect(client.isFetching()).toBe(0));
    // React Query tells its readers on the next turn.
    await new Promise((r) => setTimeout(r));
  });
}
async function mount(path: string) {
  h.path = path;
  client = new QueryClient();
  root = createRoot(document.createElement("div"));
  await bar(false);
}
const row = () => door.items.find((i) => i.id === "as-desktop");
const opened = () => calls.filter(([n]) => n === "desktop.open");

beforeEach(() => {
  calls.length = 0;
  h.receipt.mockClear();
  h.cells = [];
  h.asked = [];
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

describe("its lists, when the bar opens", () => {
  const cells = () =>
    door.items.filter((i) => i.id.startsWith("cell:")).map((i) => i.label);
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    h.cells = ["Old"];
  });
  afterEach(() => void vi.useRealTimers());

  it("reads an old list again: a cell made meanwhile is in it", async () => {
    await mount("/desktop/palette");
    await bar(true);
    await bar(false);
    expect(cells()).toEqual(["Old"]);
    h.cells = ["Old", "New"];
    later(61_000);
    await bar(true);
    expect(cells()).toEqual(["Old", "New"]);
  });

  it("asks nothing for a list just read", async () => {
    await mount("/desktop/palette");
    h.asked = [];
    later(30_000);
    await bar(true);
    expect(h.asked).toEqual([]);
  });

  it("keeps the list it had when the refresh fails", async () => {
    await mount("/desktop/palette");
    h.cells = null;
    h.asked = [];
    later(61_000);
    await bar(true);
    expect(h.asked.sort()).toEqual(["apps", "cells"]);
    expect(cells()).toEqual(["Old"]);
  });
});
