// @vitest-environment jsdom
/**
 * A followed feed and an incoming webhook end on the one success step (pod
 * document 3cf15254 §6). A feed: "{name} is connected", the address WITHOUT
 * its key, and the first read as a row (a failed first read is a row, the
 * success stays). A webhook: after the secret was shown once, a WAITING form
 * (a closed ring, no check, no secret) that turns to "First event arrived"
 * only when the pod records one. Every name, address and id is invented.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const SPACE = "11111111-1111-4111-8111-111111111111";

type Read = { data?: unknown; isError?: boolean; isLoading?: boolean };

const h = vi.hoisted(() => ({
  search: "",
  pushed: [] as string[],
  reads: {} as Record<string, unknown>,
}));

vi.mock("../../../../../lib/trpc", () => {
  const node = (path: string): unknown =>
    new Proxy(() => {}, {
      get(_, key) {
        if (typeof key !== "string" || key === "then") return undefined;
        if (key === "useUtils") return () => node("utils");
        if (key === "invalidate") return async () => {};
        if (key === "useMutation")
          return (opts: { onSuccess?: (r: unknown, i: unknown) => void }) => ({
            isPending: false,
            error: null,
            mutate: (input: unknown) =>
              opts.onSuccess?.(
                {
                  source: {
                    id: "hook-1",
                    name: "Acme hook",
                    inboundUrl: "https://pod.example/hook/abc",
                  },
                  secret: "s3cret-once",
                },
                input
              ),
          });
        if (key === "useQuery")
          return () => {
            const r = (h.reads[path] ?? {}) as Read;
            return {
              data: r.data,
              error: r.isError ? { message: "boom" } : null,
              isError: !!r.isError,
              isLoading: !!r.isLoading,
              isFetching: false,
              refetch: async () => {},
            };
          };
        return node(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: node("") };
});
vi.mock("@trpc/react-query", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getQueryKey: () => [],
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(h.search),
  usePathname: () => "/sources/add",
  useRouter: () => ({
    push: (to: string) => void h.pushed.push(to),
    replace() {},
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

import { AddSource } from "./add-source";

let root: Root | null = null;
let host: HTMLElement;
function open(search: string) {
  h.search = search;
  h.pushed = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(<AddSource />);
  });
}
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  h.reads = {};
});

const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === label
  );

const FEED = {
  "sourceConfigs.list": {
    data: [
      {
        id: "cfg-1",
        name: "Acme news",
        config: {
          endpoint:
            "https://user:hunter2@feeds.example/news.json?page=2&api_key=K123&token=T9#frag",
        },
      },
    ],
  },
};
const sub = (over: Record<string, unknown>) => ({
  "sourceSubscriptions.listBySourceConfig": {
    data: [
      {
        status: "active",
        lastFetchedAt: null,
        errorMessage: null,
        createdAt: new Date().toISOString(),
        ...over,
      },
    ],
  },
});

describe("a followed feed", () => {
  it("ends on the success step: the address without its key, the first read as a row", () => {
    h.reads = {
      ...FEED,
      ...sub({ lastFetchedAt: new Date().toISOString() }),
    };
    open("step=synced&service=cfg-1");
    expect(host.querySelector("[data-success=success]")).not.toBeNull();
    expect(host.textContent).toContain("Acme news is connected");
    const address = host.querySelector("[data-account-line]")!.textContent!;
    expect(address).toBe("https://feeds.example/news.json?page=2");
    for (const secret of ["hunter2", "K123", "T9", "frag"]) {
      expect(host.textContent).not.toContain(secret);
    }
    expect(
      host
        .querySelector("[data-first-arrival]")
        ?.getAttribute("data-first-arrival")
    ).toBe("arrived");
    expect(host.textContent).toContain("Read for the first time");
    // No verbs, no offers.
    expect(host.querySelector("[data-switched-on]")).toBeNull();
    expect(host.querySelector("[data-setup-offers]")).toBeNull();
    act(() => button("Done")!.click());
    expect(h.pushed).toEqual(["/sources/cfg-1"]);
  });

  it("a first read still running is a waiting row, the success stays", () => {
    h.reads = { ...FEED, ...sub({}) };
    open("step=synced&service=cfg-1");
    expect(host.querySelector("[data-success=success]")).not.toBeNull();
    expect(
      host
        .querySelector("[data-first-arrival]")
        ?.getAttribute("data-first-arrival")
    ).toBe("waiting");
    expect(host.textContent).toContain("Reading it for the first time");
  });

  it("a failed first read stays a success, the row says so and opens the source", () => {
    h.reads = {
      ...FEED,
      ...sub({
        status: "error",
        errorMessage: "The feed address no longer exists.",
      }),
    };
    open("step=synced&service=cfg-1");
    expect(host.querySelector("[data-success=success]")).not.toBeNull();
    const row = host.querySelector("[data-first-arrival=failed]")!;
    expect(row.textContent).toContain("The first read failed.");
    expect(row.textContent).toContain("The feed address no longer exists.");
    act(() => button("Open the source")!.click());
    expect(h.pushed).toEqual(["/sources/cfg-1"]);
  });

  it("a first read that could not be checked is an error row, not 'nothing'", () => {
    h.reads = {
      ...FEED,
      "sourceSubscriptions.listBySourceConfig": { isError: true },
    };
    open("step=synced&service=cfg-1");
    expect(host.querySelector("[data-first-arrival]")).toBeNull();
    expect(host.textContent).toContain(
      "Whether it was read couldn’t be checked"
    );
  });
});

function mint() {
  open("step=follow&service=github");
  act(() => button("Create the address")!.click());
  expect(host.textContent).toContain("s3cret-once");
}
const hookRow = (id: string, lastArrivalAt: string | null) => ({
  "connectors.sources": {
    data: {
      services: [
        { connections: [{ id, intakes: [{ type: "raw", lastArrivalAt }] }] },
      ],
    },
  },
});

describe("an incoming webhook", () => {
  it("continues from the secret to the waiting form: ring without a check, no secret", () => {
    h.reads = { ...hookRow("hook-1", null) };
    h.reads["workspaces.list"] = { data: [{ id: SPACE, name: "Builder" }] };
    mint();
    act(() => button("I’ve saved it")!.click());
    expect(host.textContent).not.toContain("s3cret-once");
    expect(host.textContent).toContain("Acme hook is ready");
    expect(
      host
        .querySelector("[data-success-mark]")
        ?.getAttribute("data-success-mark")
    ).toBe("waiting");
    expect(host.querySelector(".cs-glyph")).toBeNull();
    expect(
      host
        .querySelector("[data-first-arrival]")
        ?.getAttribute("data-first-arrival")
    ).toBe("waiting");
    expect(host.textContent).toContain("Waiting for the first delivery");
    act(() => button("Done for now")!.click());
    expect(h.pushed).toEqual(["/sources/hook-1"]);
  });

  it("the first delivery turns the row to 'First event arrived' and closes the check", () => {
    h.reads = { ...hookRow("hook-1", new Date().toISOString()) };
    h.reads["workspaces.list"] = { data: [{ id: SPACE, name: "Builder" }] };
    mint();
    act(() => button("I’ve saved it")!.click());
    expect(host.textContent).toContain("First event arrived");
    expect(
      host
        .querySelector("[data-success-mark]")
        ?.getAttribute("data-success-mark")
    ).toBe("success");
    expect(host.textContent).not.toContain("Waiting for the first delivery");
  });

  it("an arrival of ANOTHER source does not count", () => {
    h.reads = { ...hookRow("other", new Date().toISOString()) };
    h.reads["workspaces.list"] = { data: [{ id: SPACE, name: "Builder" }] };
    mint();
    act(() => button("I’ve saved it")!.click());
    expect(host.textContent).toContain("Waiting for the first delivery");
  });

  it("a failed read is an error row, never 'waiting' and never 'arrived'", () => {
    h.reads = { "connectors.sources": { isError: true } };
    h.reads["workspaces.list"] = { data: [{ id: SPACE, name: "Builder" }] };
    mint();
    act(() => button("I’ve saved it")!.click());
    expect(host.querySelector("[data-first-arrival]")).toBeNull();
    expect(host.textContent).toContain("couldn’t be checked");
  });
});
