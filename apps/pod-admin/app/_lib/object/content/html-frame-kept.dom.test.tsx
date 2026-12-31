// @vitest-environment jsdom
/**
 * A page drawn from kept answers, in a real DOM: what `HtmlFrame` does when
 * its kept reads (`kept-page-reads.ts`) settle. Rows, each ruling out a
 * wrong outcome:
 *
 *  - a changed answer runs the page again in a NEW frame element, and that
 *    frame's own load is its first (rules out "a run again reads as the page
 *    leaving for another address", review of backend#2440);
 *  - the run again hands its kept reads the previous run's start
 *    (`freshSince`), so a refresh slower than 30 s cannot loop;
 *  - with the pointer over the page, a changed answer waits for "Show"
 *    (rules out "the page runs again under the reader"); Show runs it again;
 *  - a failed refresh keeps the same frame and offers Retry;
 *  - a refusal runs the page again even with the pointer over it;
 *  - a context change that runs the bridge again keeps the same kept reads
 *    (rules out "Updating stays forever after the console's context moved").
 *
 * Stood in: the kept reads (a fake whose state the test sets), tRPC. The
 * console's query client is a real one, through its provider; without one
 * the page runs and keeps nothing (last row). Each frame element gets exactly one `load` (jsdom's own, or
 * the test's when jsdom fires none), counted at the document.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

type FakeTracker = {
  options: { freshSince?: number };
  state: { state: string; since?: number };
  listeners: Set<() => void>;
  startedAt: number;
};

const fake = vi.hoisted(() => ({ made: [] as FakeTracker[] }));

vi.mock("./kept-page-reads", () => ({
  createKeptPageReads: (
    _cache: unknown,
    options: { freshSince?: number } = {}
  ) => {
    const t: FakeTracker = {
      options,
      state: { state: "fresh" },
      listeners: new Set(),
      startedAt: 1_000 + fake.made.length,
    };
    fake.made.push(t);
    return {
      startedAt: t.startedAt,
      read: async () => ({}),
      state: () => t.state,
      subscribe: (listener: () => void) => {
        t.listeners.add(listener);
        return () => t.listeners.delete(listener);
      },
    };
  },
}));

// The console's time-of-day door, stood in by a mark no locale writes: the
// test environment's own locale would print the same "09:10 PM" either way, so
// only the mark proves the frame's corner goes through the door.
vi.mock("../../../../lib/format", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../lib/format")>()),
  formatTimeOfDay: () => "T-OF-DAY",
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
  },
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { HtmlFrame } from "./html-frame";
import { en } from "./frame-copy";

const PAGE =
  "<!doctype html><html><body><script>window.synap.query('sessions.get',{id:'s-1'})</script></body></html>";

let root: Root;
let container: HTMLDivElement;
const loadsOf = new Map<EventTarget, number>();
const countLoad = (event: Event) => {
  if (event.target instanceof HTMLIFrameElement) {
    loadsOf.set(event.target, (loadsOf.get(event.target) ?? 0) + 1);
  }
};

beforeEach(() => {
  fake.made.length = 0;
  loadsOf.clear();
  document.addEventListener("load", countLoad, true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.removeEventListener("load", countLoad, true);
});

const frame = () => container.querySelector("iframe");
const pause = () => new Promise((r) => setTimeout(r, 20));

/** The current frame element has had exactly one load: its own srcdoc. */
async function loadedOnce() {
  await act(async () => {
    await pause();
  });
  const el = frame();
  expect(el).not.toBeNull();
  if ((loadsOf.get(el!) ?? 0) === 0) {
    await act(async () => {
      el!.dispatchEvent(new Event("load"));
    });
  }
  expect(loadsOf.get(el!)).toBe(1);
}

/** The last kept reads settle in `state`. */
async function settle(state: FakeTracker["state"]) {
  const t = fake.made.at(-1)!;
  t.state = state;
  await act(async () => {
    for (const listener of t.listeners) listener();
  });
}

async function mount() {
  await act(async () => {
    root.render(
      withCache(
        <HtmlFrame
          html={PAGE}
          workspaceId={null}
          title="Work page"
          surface={{ kind: "document", id: "d1" }}
        />
      )
    );
  });
  await loadedOnce();
}

const leftLine = en["left.line"];

const cache = new QueryClient();
const withCache = (el: ReactElement) => (
  <QueryClientProvider client={cache}>{el}</QueryClientProvider>
);

describe("a page drawn from kept answers, when its refresh settles", () => {
  it("a changed answer runs the page again in a new frame whose load is its first, never 'the page left'", async () => {
    await mount();
    const first = frame();
    await settle({ state: "changed", since: 1 });
    expect(frame()).not.toBe(first);
    await loadedOnce();
    expect(container.textContent).not.toContain(leftLine);
    expect(frame()).not.toBeNull();
  });

  it("the run again hands out what the previous run fetched (freshSince = its start)", async () => {
    await mount();
    await settle({ state: "changed", since: 1 });
    await loadedOnce();
    expect(fake.made).toHaveLength(2);
    expect(fake.made[1]!.options.freshSince).toBe(fake.made[0]!.startedAt);
  });

  it("with the pointer over the page, a changed answer waits for Show; Show runs it again", async () => {
    await mount();
    const first = frame()!;
    await act(async () => {
      first.dispatchEvent(new Event("pointerenter"));
    });
    await settle({ state: "changed", since: Date.now() });
    expect(frame()).toBe(first);
    expect(container.textContent).toContain(en["kept.changed"]);
    const show = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === en["kept.show"]
    );
    expect(show).toBeDefined();
    await act(async () => {
      show!.click();
    });
    expect(frame()).not.toBe(first);
    await loadedOnce();
    expect(container.textContent).not.toContain(leftLine);
  });

  it("a failed refresh keeps the same frame and offers Retry", async () => {
    await mount();
    const first = frame();
    await settle({ state: "failed", since: Date.now() });
    expect(frame()).toBe(first);
    expect(
      [...container.querySelectorAll("button")].some(
        (b) => b.textContent === en["kept.retry"]
      )
    ).toBe(true);
  });

  it("a refusal runs the page again even with the pointer over it", async () => {
    await mount();
    const first = frame()!;
    await act(async () => {
      first.dispatchEvent(new Event("pointerenter"));
    });
    await settle({ state: "refused" });
    expect(frame()).not.toBe(first);
  });

  it("the bridge run again for the same frame (its space moved) keeps the same kept reads, still heard", async () => {
    await mount();
    await settle({ state: "refreshing", since: Date.now() });
    expect(container.textContent).toContain("Updating");
    await act(async () => {
      root.render(
        withCache(
          <HtmlFrame
            html={PAGE}
            workspaceId="ws-2"
            title="Work page"
            surface={{ kind: "document", id: "d1" }}
          />
        )
      );
    });
    expect(fake.made).toHaveLength(1);
    await settle({ state: "failed", since: Date.now() });
    expect(
      [...container.querySelectorAll("button")].some(
        (b) => b.textContent === en["kept.retry"]
      )
    ).toBe(true);
  });

  it("with no query cache above it, the page runs and keeps nothing", async () => {
    await act(async () => {
      root.render(
        <HtmlFrame
          html={PAGE}
          workspaceId={null}
          title="Work page"
          surface={{ kind: "document", id: "d1" }}
        />
      );
    });
    await loadedOnce();
    expect(fake.made).toHaveLength(0);
    expect(frame()).not.toBeNull();
  });

  it("says the kept answer's time with the console's one time-of-day door", async () => {
    await mount();
    await settle({ state: "refreshing", since: Date.now() });
    expect(container.textContent).toContain(
      en["kept.refreshing"].replace("{time}", "T-OF-DAY")
    );
  });
});

describe("a page that says it cannot go on", () => {
  const says = (reason?: string) =>
    act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "synap:error", message: "no rows", reason },
          source: frame()!.contentWindow,
          origin: "null",
        })
      );
    });

  it("failed: is shown as stopped, and Retry runs it again in a new frame", async () => {
    await mount();
    const first = frame()!;
    await says();
    expect(frame()).toBeNull();
    expect(container.textContent).toContain(en["renderer.failed.step.stopped"]);
    await act(async () => container.querySelector("button")!.click());
    expect(frame()).not.toBeNull();
    expect(frame()).not.toBe(first);
  });

  it.each([
    ["needs-subject", "renderer.needsInput"],
    ["not-drawn", "renderer.declined.line"],
  ] as const)(
    "%s: nothing failed, so the module cell's words and no Retry",
    async (reason, words) => {
      await mount();
      await says(reason);
      expect(frame()).toBeNull();
      expect(container.textContent).toContain(en[words]);
      expect(container.textContent).not.toContain(
        en["renderer.failed.step.stopped"]
      );
      expect(container.querySelector("button")).toBeNull();
    }
  );

  it("needs-subject: a record to draw arrives, and the page runs", async () => {
    await mount();
    await says("needs-subject");
    expect(frame()).toBeNull();
    await act(async () => {
      root.render(
        withCache(
          <HtmlFrame
            html={PAGE + "<script>SynapWidget.onInit(function () {})</script>"}
            workspaceId={null}
            title="Work page"
            surface={{ kind: "document", id: "d1" }}
          />
        )
      );
    });
    expect(frame()).not.toBeNull();
  });
});
