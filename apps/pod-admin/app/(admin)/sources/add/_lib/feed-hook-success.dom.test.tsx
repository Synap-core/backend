// @vitest-environment jsdom
/**
 * A followed feed and an incoming webhook end on the one success step (pod
 * document 3cf15254 §6). A feed: "<name> added", the address WITHOUT its key,
 * and the first read as a row; its mark follows that read (a failed or
 * paused one is never the green check). A webhook: after the secret was shown once, a WAITING form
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
  /** What each query was last asked with. */
  inputs: {} as Record<string, unknown>,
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
          return (input?: unknown) => {
            h.inputs[path] = input;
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
  h.inputs = {};
});

const markOf = () =>
  host.querySelector("[data-success-mark]")?.getAttribute("data-success-mark");
const announced = () =>
  host.querySelector("[role=status].sr-only:not([data-offers-announcement])")
    ?.textContent;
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
    expect(host.querySelector("h1")?.textContent).toBe("Acme news added");
    expect(markOf()).toBe("success");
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
    // No verbs; nothing on the pod or catalog matches: no offers section.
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
    expect(markOf()).toBe("waiting");
  });

  it.each([
    ["failed", { status: "error", errorMessage: "Gone." }],
    ["paused", { status: "paused" }],
  ])(
    "a %s first read never draws the green check or says it is connected",
    (_n, over) => {
      h.reads = { ...FEED, ...sub(over) };
      open("step=synced&service=cfg-1");
      expect(markOf()).toBe("needsYes");
      expect(host.querySelector("[data-success-mark=success]")).toBeNull();
      expect(host.textContent).not.toContain("is connected");
      expect(host.querySelector("h1")?.textContent).toBe("Acme news added");
    }
  );

  it("a feed that is not followed is not a success mark either", () => {
    h.reads = {
      ...FEED,
      "sourceSubscriptions.listBySourceConfig": { data: [] },
    };
    open("step=synced&service=cfg-1");
    expect(markOf()).toBe("needsYes");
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
    // Nothing to react to yet: no offers, and the step says when they come.
    expect(host.querySelector("[data-setup-offers]")).toBeNull();
    expect(host.textContent).toContain("Available once the first read works.");
    act(() => button("Open the source")!.click());
    expect(h.pushed).toEqual(["/sources/cfg-1"]);
  });

  it("a first read rate-limited for now says why in words, and that it tries again", () => {
    h.reads = {
      ...FEED,
      ...sub({
        errorMessage: "Fetch: The feed answered: 429 Too Many Requests",
      }),
    };
    open("step=synced&service=cfg-1");
    const row = host.querySelector("[data-first-arrival=failed]")!;
    expect(row.querySelector("span")!.textContent).toBe(
      "The first read didn’t go through. The feed asked the pod to slow down. The pod tries again at its next read."
    );
    expect(row.textContent).not.toContain("429");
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

const OFFER = (name: string, id = "auto-1") => ({
  kind: "automation",
  id,
  name,
  description: "Writes a short summary of what came in.",
  readOnly: false,
  level: "in_pod_off",
});
const offersRead = (inPod: unknown[], catalog: unknown[] = []) => ({
  "connectors.setupOffers": {
    data: {
      tool: { verbs: [], capabilityKeys: [] },
      inPod: { ok: true, offers: inPod },
      catalog: { ok: true, offers: catalog },
    },
  },
});

describe("what a feed's arrivals could trigger", () => {
  it("reads the offers by the followed source and draws them as the service's offers: a switch ON, then Turn on 1", () => {
    h.reads = {
      ...FEED,
      ...sub({ lastFetchedAt: new Date().toISOString() }),
      ...offersRead([OFFER("Summarise new items each morning")]),
    };
    open("step=synced&service=cfg-1");
    expect(h.inputs["connectors.setupOffers"]).toEqual({
      sourceConfigId: "cfg-1",
    });
    const section = host.querySelector("[data-setup-offers]")!;
    expect(section.querySelector("h2")?.textContent).toBe(
      "Put what arrives to work"
    );
    expect(section.textContent).toContain("Summarise new items each morning");
    expect(host.querySelector("[data-offer-on]")).not.toBeNull();
    // It writes: it says it asks first.
    expect(section.querySelector("[data-asks-first]")).not.toBeNull();
    expect(button("Turn on 1")).toBeDefined();
    expect(button("Done")).toBeUndefined();
  });

  it("a catalog offer sits under its own heading, OFF, so the primary stays Done", () => {
    h.reads = {
      ...FEED,
      ...sub({ lastFetchedAt: new Date().toISOString() }),
      ...offersRead(
        [],
        [
          {
            kind: "automation",
            slug: "feed-digest",
            name: "Summarise new items each morning",
            description: null,
            readOnly: false,
            level: "installable",
          },
        ]
      ),
    };
    open("step=synced&service=cfg-1");
    expect(host.querySelector("[data-offers-catalog]")).not.toBeNull();
    expect(button("Done")).toBeDefined();
  });

  it("a failed offers read is a row with a retry, never 'nothing'; the step keeps its Done", () => {
    h.reads = {
      ...FEED,
      ...sub({ lastFetchedAt: new Date().toISOString() }),
      "connectors.setupOffers": { isError: true },
    };
    open("step=synced&service=cfg-1");
    const section = host.querySelector("[data-setup-offers]")!;
    expect(section.textContent).toContain("couldn’t be read");
    expect(button("Try again") ?? button("Retry")).toBeDefined();
    expect(button("Done")).toBeDefined();
  });

  it("no offers at all omits the section", () => {
    h.reads = {
      ...FEED,
      ...sub({ lastFetchedAt: new Date().toISOString() }),
      ...offersRead([]),
    };
    open("step=synced&service=cfg-1");
    expect(host.querySelector("[data-setup-offers]")).toBeNull();
    expect(button("Done")).toBeDefined();
  });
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
    expect(host.textContent).toContain("Waiting for the first event");
    // The primary keeps its name while waiting: Done.
    expect(button("Done for now")).toBeUndefined();
    act(() => button("Done")!.click());
    expect(h.pushed).toEqual(["/sources/hook-1"]);
  });

  it("announces the hook's own state, never 'is connected' for one that received nothing", () => {
    h.reads = { ...hookRow("hook-1", null) };
    h.reads["workspaces.list"] = { data: [{ id: SPACE, name: "Builder" }] };
    mint();
    act(() => button("I’ve saved it")!.click());
    expect(announced()).toBe("Waiting for the first event");
    expect(host.textContent).not.toContain("is connected");
  });

  it("waiting says how to get the first event, and after 60 s says what to check", () => {
    vi.useFakeTimers();
    try {
      h.reads = { ...hookRow("hook-1", null) };
      h.reads["workspaces.list"] = { data: [{ id: SPACE, name: "Builder" }] };
      mint();
      act(() => button("I’ve saved it")!.click());
      const hint = () => host.querySelector("[data-hook-hint]")?.textContent;
      expect(hint()).toBe(
        "Send a test event from the service: it shows here as soon as it arrives."
      );
      act(() => void vi.advanceTimersByTime(59_000));
      expect(hint()).toContain("Send a test event");
      act(() => void vi.advanceTimersByTime(1_000));
      expect(hint()).toBe(
        "Still nothing. Check the address and the secret in the service."
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("the arrival block keeps one height, so the button does not jump on arrival", () => {
    h.reads = { ...hookRow("hook-1", null) };
    h.reads["workspaces.list"] = { data: [{ id: SPACE, name: "Builder" }] };
    mint();
    act(() => button("I’ve saved it")!.click());
    const block = host.querySelector("[data-first-arrival]")!.parentElement!;
    expect(block.className).toContain("min-h-14");
  });

  it("the first delivery turns the row to 'First event arrived' and closes the check", () => {
    h.reads = { ...hookRow("hook-1", new Date().toISOString()) };
    h.reads["workspaces.list"] = { data: [{ id: SPACE, name: "Builder" }] };
    mint();
    act(() => button("I’ve saved it")!.click());
    expect(host.textContent).toContain("First event arrived");
    expect(announced()).toBe("First event arrived");
    expect(
      host
        .querySelector("[data-success-mark]")
        ?.getAttribute("data-success-mark")
    ).toBe("success");
    expect(host.textContent).not.toContain("Waiting for the first event");
    expect(host.querySelector("[data-hook-hint]")).toBeNull();
    const block = host.querySelector("[data-first-arrival]")!.parentElement!;
    expect(block.className).toContain("min-h-14");
    expect(button("Done")).toBeDefined();
  });

  it("an arrival of ANOTHER source does not count", () => {
    h.reads = { ...hookRow("other", new Date().toISOString()) };
    h.reads["workspaces.list"] = { data: [{ id: SPACE, name: "Builder" }] };
    mint();
    act(() => button("I’ve saved it")!.click());
    expect(host.textContent).toContain("Waiting for the first event");
  });

  it("a failed read is an error row, never 'waiting' and never 'arrived'", () => {
    h.reads = { "connectors.sources": { isError: true } };
    h.reads["workspaces.list"] = { data: [{ id: SPACE, name: "Builder" }] };
    mint();
    act(() => button("I’ve saved it")!.click());
    expect(host.querySelector("[data-first-arrival]")).toBeNull();
    expect(host.textContent).toContain("couldn’t be checked");
  });

  it("while it waits for the first event, the offers are already read by the webhook's id", () => {
    h.reads = {
      ...hookRow("hook-1", null),
      ...offersRead([OFFER("Turn each event into a task")]),
    };
    h.reads["workspaces.list"] = { data: [{ id: SPACE, name: "Builder" }] };
    mint();
    act(() => button("I’ve saved it")!.click());
    expect(h.inputs["connectors.setupOffers"]).toEqual({
      webhookSourceId: "hook-1",
    });
    expect(markOf()).toBe("waiting");
    expect(host.querySelector("[data-setup-offers]")!.textContent).toContain(
      "Turn each event into a task"
    );
    expect(button("Turn on 1")).toBeDefined();
  });

  it("nothing to offer: no section, the primary stays Done", () => {
    h.reads = { ...hookRow("hook-1", null), ...offersRead([]) };
    h.reads["workspaces.list"] = { data: [{ id: SPACE, name: "Builder" }] };
    mint();
    act(() => button("I’ve saved it")!.click());
    expect(host.querySelector("[data-setup-offers]")).toBeNull();
    expect(button("Done")).toBeDefined();
  });
});
