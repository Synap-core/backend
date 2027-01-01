// @vitest-environment jsdom
/**
 * Adding another account, and reconnecting one, on the connect step: the REAL
 * connect hook over a fake tRPC. A connected service stays on the step until a
 * NEW connection id appears after the press; a reconnect sends `replaces` to
 * `connectors.session`. Every name and id is invented.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  search: "",
  connections: [] as { connectionId: string; provider: string }[],
  sessions: [] as Record<string, unknown>[],
  replaced: [] as string[],
}));

vi.mock("../../../../../lib/trpc", () => {
  const providers = () => ({
    configured: true,
    nangoStatus: "ok",
    providers: [
      {
        id: "slack",
        sourceName: "Slack",
        connected: h.connections.length > 0,
        connectionId: h.connections[0]?.connectionId,
      },
    ],
  });
  const answer = (data: unknown) => ({
    data,
    error: null,
    isError: false,
    isLoading: false,
    isFetching: false,
    refetch: async () => ({ data, error: null }),
  });
  const node = (path: string): unknown =>
    new Proxy(() => {}, {
      get(_, key) {
        if (typeof key !== "string" || key === "then") return undefined;
        if (key === "useUtils") return () => node("utils");
        if (key === "invalidate") return async () => {};
        if (key === "fetch") return async () => [...h.connections];
        if (key === "useQuery")
          return () =>
            path === "connectors.providers"
              ? {
                  ...answer(providers()),
                  refetch: async () => answer(providers()),
                }
              : path === "connectors.connections"
                ? answer([...h.connections])
                : answer(undefined);
        if (key === "useMutation")
          return () => ({
            isPending: false,
            mutate: (
              input: Record<string, unknown>,
              on?: { onSuccess: (d: unknown) => void }
            ) => {
              if (path !== "connectors.session") return;
              h.sessions.push(input);
              on?.onSuccess({ connectLink: "https://broker.test/sign-in" });
            },
          });
        return node(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: node("") };
});
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(h.search),
  usePathname: () => "/sources/add",
  useRouter: () => ({
    push() {},
    replace: (to: string) => void h.replaced.push(to),
    refresh() {},
  }),
}));
vi.mock("../../../components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener() {},
  removeListener() {},
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

import { ConnectStep, DoneStep } from "./add-source";
import { readFlow } from "./add-source-model";

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers();
  h.connections = [{ connectionId: "brk-1", provider: "slack" }];
  h.sessions = [];
  h.replaced = [];
  vi.spyOn(window, "open").mockReturnValue({
    closed: false,
    opener: null,
    location: { href: "" },
    close() {},
  } as unknown as Window);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function open(search: string) {
  h.search = search;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const flow = readFlow(new URLSearchParams(search), { isPodAdmin: true });
  act(() => {
    root!.render(<ConnectStep flow={flow} service="slack" />);
  });
}
const button = () =>
  host.querySelector<HTMLButtonElement>("[data-connect-provider]")!;
async function press() {
  await act(async () => {
    button().click();
  });
}
/** A few polls of the wait. */
async function wait() {
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
  }
}

describe("add another account", () => {
  it("a connected service stays, says how many, and offers one button", async () => {
    open("step=service&service=slack&add=1");
    await wait();
    expect(h.replaced).toEqual([]);
    expect(h.sessions).toEqual([]);
    expect(host.textContent).toContain("1 account connected");
    expect(button().textContent).toContain("Connect another Slack account");
  });

  it("goes to the done step only once a NEW connection id appears", async () => {
    open("step=service&service=slack&add=1");
    await press();
    expect(h.sessions).toEqual([{ providerId: "slack" }]);
    expect(host.textContent).toContain("Waiting for the new account…");
    await wait();
    expect(h.replaced).toEqual([]);
    h.connections = [
      ...h.connections,
      { connectionId: "brk-2", provider: "slack" },
    ];
    await wait();
    // The account that landed goes along, so the success step names it.
    expect(h.replaced).toEqual([
      "/sources/add?step=done&service=slack&add=1&connection=brk-2",
    ]);
  });
});

describe("done", () => {
  it("a first connect stays on the success step: the moment is never skipped", async () => {
    // brk-1 is the broker's id: `/sources/brk-1` finds no connection row.
    h.search = "step=done&service=slack";
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root!.render(<DoneStep service="slack" />);
    });
    await wait();
    expect(h.replaced).toEqual([]);
    expect(host.querySelector("[data-success=success]")).not.toBeNull();
    expect(host.textContent).toContain("is connected");
  });
});

describe("reconnect", () => {
  it("replaces that one connection and waits for its successor", async () => {
    open("step=service&service=slack&replaces=brk-1");
    await wait();
    expect(h.replaced).toEqual([]);
    expect(button().textContent).toContain("Reconnect Slack");
    await press();
    expect(h.sessions).toEqual([{ providerId: "slack", replaces: "brk-1" }]);
    h.connections = [{ connectionId: "brk-9", provider: "slack" }];
    await wait();
    expect(h.replaced).toEqual([
      "/sources/add?step=done&service=slack&connection=brk-9&reconnected=1",
    ]);
  });
});
