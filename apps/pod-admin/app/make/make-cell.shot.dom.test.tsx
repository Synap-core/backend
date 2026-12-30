// @vitest-environment jsdom
/**
 * `/make`, on the real page with a fake pod (the readme in
 * `app/_lib/__shots__`): what each press sends, and each state it draws. The
 * cell's frame is a stand-in that says how it was asked to run: what a frame
 * in review may reach is the frame's own suites.
 */
import { act, useEffect, useRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  generate: vi.fn(),
  upsert: vi.fn(),
  get: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/make",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../../lib/trpc", async () => {
  const mock = await import("../_lib/__shots__/mock-trpc");
  const utils = {
    widgetDefinitions: { invalidate: async () => undefined },
    client: {
      widgetDefinitions: {
        generateSource: { mutate: h.generate },
        upsert: { mutate: h.upsert },
        get: { query: h.get },
      },
    },
  };
  return {
    trpc: new Proxy(mock.trpc as object, {
      get: (target, key) =>
        key === "useUtils" ? () => utils : Reflect.get(target, key),
    }),
  };
});
/** Stands for the frame. A cell in review reaches no website: it has no data. */
function Drawn({ how, source }: { how: string; source: string }) {
  return (
    <div
      data-frame={how}
      data-source={source}
      className="flex flex-1 flex-col items-center justify-center gap-3 p-6"
    >
      <h2 className="type-title text-foreground">Random episode</h2>
      <p className="type-caption text-foreground/70">
        {how === "live"
          ? "S3 E7 · The Ricklantis Mixup"
          : "Couldn’t load the episodes."}
      </p>
    </div>
  );
}
vi.mock("../_lib/object/content/rendered-object", () => ({
  ModuleCell: (p: { source: { code: string }; review?: unknown }) => (
    <Drawn how={p.review ? "review" : "live"} source={p.source.code} />
  ),
}));
vi.mock("../open/_views/cell-view", () => ({
  CellRun: (p: { data: { rendererSource: string } }) => (
    <Drawn how="live" source={p.data.rendererSource} />
  ),
}));

import { installReads, reads, type Reads } from "../_lib/__shots__/mock-trpc";
import { renderShot } from "../_lib/__shots__/shot-harness";
import { DesktopWindowProvider } from "../_lib/desktop-window";
import { ReceiverIdentityProvider } from "../_lib/receiver-shell";
import { ViewerIdProvider } from "../../lib/viewer-id";
import { MakeCell } from "./make-cell";
import { holdDraft, readDraft, type Draft } from "./make-model";

const SPACE = "11111111-0000-4000-8000-000000000001";
const SITE = "https://api.tvmaze.com";
const SOURCE = "export default function Cell() { return null; }";
const AT = new Date("2026-12-30T10:00:00.000Z");
const READER = "reader-1";
const CONTINUE = "Continue your draft: Random episode";

const base = () =>
  reads()
    .ok("workspaces.list", [
      { id: SPACE, name: "Personal", role: "owner" },
      { id: "s2", name: "Sales", role: "admin" },
      { id: "s3", name: "Not mine", role: "editor" },
    ])
    .ok("aiAvailability.get", {});

const keptRow = (over: Record<string, unknown> = {}) => ({
  typeKey: "random-episode-x7k2",
  name: "Random episode",
  description: "a random episode",
  workspaceId: SPACE,
  rendererType: "frame" as const,
  rendererSource: SOURCE,
  deps: null,
  configSchema: { type: "object" },
  externalHosts: null,
  updatedAt: AT,
  ...over,
});
const made = (over: Record<string, unknown> = {}) => ({
  source: SOURCE,
  name: "Random episode",
  language: "react",
  externalOrigins: [],
  ...over,
});
const refusal = (data: Record<string, unknown>, message = "No.") =>
  Object.assign(new Error(message), { data });
const NEEDS_YES = refusal({
  code: "PRECONDITION_FAILED",
  reasonCode: "CELL_SITES_NEED_A_YES",
  cellSites: { sites: [SITE], added: [SITE], contentSha256: "f".repeat(64) },
});
const MEANWHILE = refusal({
  code: "CONFLICT",
  reasonCode: "CELL_CHANGED_MEANWHILE",
});

const page = (
  props: Partial<Parameters<typeof MakeCell>[0]> = {},
  desktop = false
) => (
  <DesktopWindowProvider value={desktop}>
    <ViewerIdProvider value={READER}>
      <ReceiverIdentityProvider
        podHost="pod.example"
        identity="ada@pod.example"
      >
        <MakeCell wish="" cellKey={null} {...props} />
      </ReceiverIdentityProvider>
    </ViewerIdProvider>
  </DesktopWindowProvider>
);

let root: Root | null = null;
const box = () => document.getElementById("page")!;
const text = () => box().textContent ?? "";
const field = () =>
  box().querySelector<HTMLTextAreaElement | HTMLInputElement>(
    "textarea, input"
  )!;
const frame = () =>
  box().querySelector("[data-frame]")?.getAttribute("data-frame");
const buttonIn = (el: ParentNode, name: string) =>
  [...el.querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === name
  );

async function open(element: ReactNode, read: Reads = base()) {
  await act(async () => root?.unmount());
  document.body.innerHTML = '<div id="page"></div>';
  installReads(read);
  root = createRoot(box());
  await act(async () => root!.render(element));
}
async function press(name: string) {
  const at = buttonIn(box(), name);
  if (!at) throw new Error(`no button "${name}" in: ${text()}`);
  await act(async () => at.click());
}
/** Up to the cell on screen, with what was made. */
async function makeOne(over: Record<string, unknown> = {}) {
  h.generate.mockResolvedValueOnce(made(over));
  await open(page({ wish: "a random episode" }));
  await press("Make it");
}

beforeEach(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  h.generate.mockReset();
  h.upsert.mockReset();
  h.get.mockReset();
  window.localStorage.clear();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

describe("nothing happens without a press", () => {
  it("words in the address fill the field and start nothing", async () => {
    await open(page({ wish: "a timer" }));
    expect(field().value).toBe("a timer");
    expect(h.generate).not.toHaveBeenCalled();
    expect(h.upsert).not.toHaveBeenCalled();
  });

  it("a cell that was made is not kept until Keep it", async () => {
    await makeOne();
    expect(h.generate).toHaveBeenCalledTimes(1);
    expect(h.generate.mock.calls[0]![0]).toEqual({
      description: "a random episode",
    });
    expect(h.upsert).not.toHaveBeenCalled();
    h.upsert.mockResolvedValueOnce(keptRow());
    await press("Keep it");
    expect(h.upsert.mock.calls[0]![0]).toMatchObject({
      name: "Random episode",
      rendererType: "frame",
      rendererSource: SOURCE,
      expectedUpdatedAt: null,
    });
    expect(h.upsert.mock.calls[0]![1]).toEqual({
      context: { workspaceId: SPACE },
    });
    expect(text()).toContain("Kept on your pod, in Personal.");
  });
});

describe("the space a new cell goes in", () => {
  const sent = () => h.upsert.mock.calls.at(-1)![1];

  it("is the last one used, else the first; one that is no longer theirs is not offered", async () => {
    await makeOne();
    h.upsert.mockResolvedValueOnce(keptRow({ workspaceId: "s2" }));
    await press("Keep it");
    expect(sent()).toEqual({ context: { workspaceId: SPACE } });

    await makeOne();
    // Said before it is kept, and theirs to change.
    expect(text()).toContain("Goes in Sales");
    h.upsert.mockResolvedValueOnce(keptRow({ workspaceId: "s3" }));
    await press("Keep it");
    expect(sent()).toEqual({ context: { workspaceId: "s2" } });

    await makeOne();
    h.upsert.mockResolvedValueOnce(keptRow());
    await press("Keep it");
    expect(sent()).toEqual({ context: { workspaceId: SPACE } });
  });
});

describe("while it is made", () => {
  it("Stop goes back with the words, and what arrives late is dropped", async () => {
    let arrive: (v: unknown) => void = () => undefined;
    h.generate.mockReturnValueOnce(new Promise((r) => (arrive = r)));
    await open(page({ wish: "a timer" }));
    await press("Make it");
    const { signal } = h.generate.mock.calls[0]![1] as { signal: AbortSignal };
    await press("Stop");
    expect(signal.aborted).toBe(true);
    await act(async () => arrive(made()));
    expect(frame()).toBeUndefined();
    expect(field().value).toBe("a timer");
    expect(text()).toContain("Stopped.");
  });

  it("a refusal says the pod's own reason and keeps the words", async () => {
    h.generate.mockRejectedValueOnce(
      refusal({ code: "PRECONDITION_FAILED" }, "Your AI credits are used up.")
    );
    await open(page({ wish: "a timer" }));
    await press("Make it");
    expect(text()).toContain("Your AI credits are used up.");
    expect(field().value).toBe("a timer");
  });

  it("one that took too long is not started again: it says so, and the person may", async () => {
    const late = refusal({
      code: "SERVICE_UNAVAILABLE",
      reasonCode: "timeout",
    });
    h.generate.mockRejectedValueOnce(late);
    await open(page({ wish: "a timer" }));
    await press("Make it");
    expect(h.generate).toHaveBeenCalledTimes(1);
    expect(text()).toContain("It may have used credits.");
    expect(field().value).toBe("a timer");
    h.generate.mockResolvedValueOnce(made());
    await press("Try again");
    expect(h.generate).toHaveBeenCalledTimes(2);
    expect(frame()).toBe("review");
  });

  it("what cannot run as a cell is never shown as one", async () => {
    await makeOne({ source: "<!doctype html><html></html>" });
    expect(frame()).toBeUndefined();
    expect(text()).toContain("can’t run as a cell");
  });
});

describe("a cell that reads a website", () => {
  async function toTheQuestion() {
    await makeOne({ externalOrigins: [SITE] });
    // Before the yes it runs in review: no website, and the page says so.
    expect(frame()).toBe("review");
    expect(text()).toContain("api.tvmaze.com");
    expect(text()).toContain("once you allow it");
    h.upsert.mockRejectedValueOnce(NEEDS_YES);
    await press("Keep it");
  }

  it("names it and asks once; the yes sends that list with its fingerprint", async () => {
    await toTheQuestion();
    expect(text()).toContain("Let this cell read this website?");
    expect(frame()).toBeUndefined();
    expect(h.upsert.mock.calls[0]![0]).not.toHaveProperty("externalHosts");
    h.upsert.mockResolvedValueOnce(keptRow({ externalHosts: [SITE] }));
    await press("Allow and keep it");
    const [first, second] = h.upsert.mock.calls.map((c) => c[0]);
    expect(second).toEqual({
      ...first,
      externalHosts: [SITE],
      approvedContentSha256: "f".repeat(64),
    });
    expect(frame()).toBe("live");
  });

  it("Not now keeps nothing on the pod, and holds the draft it says it holds", async () => {
    await toTheQuestion();
    await press("Not now");
    expect(h.upsert).toHaveBeenCalledTimes(1);
    expect(text()).toContain("A draft stays in this browser");
    expect(frame()).toBe("review");
    expect(readDraft(window.localStorage, READER)?.work?.source).toBe(SOURCE);
    expect(readDraft(window.localStorage, "someone-else")).toBeNull();

    await open(page());
    await press(CONTINUE);
    expect(frame()).toBe("review");
  });

  it("says the draft is lost when this browser cannot hold one", async () => {
    await toTheQuestion();
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("full");
      });
    await press("Not now");
    full.mockRestore();
    expect(text()).toContain("closing this page loses it");
  });
});

describe("a cell already kept", () => {
  const opened = (over = {}) =>
    base().ok("widgetDefinitions.get", keptRow(over));

  async function change() {
    await open(page({ cellKey: "random-episode-x7k2" }), opened());
    // As it is on the pod, with nothing to keep.
    expect(frame()).toBe("live");
    expect(buttonIn(box(), "Keep it")).toBeUndefined();
    h.generate.mockResolvedValueOnce(made({ source: `${SOURCE}\n// blue` }));
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(field()),
        "value"
      )!.set!.call(field(), "make it blue");
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Change it");
    expect(h.generate.mock.calls[0]![0]).toEqual({
      description: "make it blue",
      existingCode: SOURCE,
    });
  }

  it("is changed in place: its settings go back as they were, with what it started from", async () => {
    await change();
    h.upsert.mockResolvedValueOnce(
      keptRow({ rendererSource: `${SOURCE}\n// blue` })
    );
    await press("Keep it");
    expect(h.upsert.mock.calls[0]![0]).toMatchObject({
      typeKey: "random-episode-x7k2",
      description: "a random episode",
      configSchema: { type: "object" },
      expectedUpdatedAt: AT,
    });
  });

  it("saved by someone else meanwhile: says so, and mine goes over theirs only on a press", async () => {
    await change();
    const later = new Date("2026-12-30T11:00:00.000Z");
    h.upsert.mockRejectedValueOnce(MEANWHILE);
    h.get.mockResolvedValue(
      keptRow({ rendererSource: `${SOURCE}\n// theirs`, updatedAt: later })
    );
    await press("Keep it");
    expect(text()).toContain("Someone else saved this cell");
    // The one question on screen.
    expect(buttonIn(box(), "Keep it")).toBeUndefined();
    expect(h.upsert).toHaveBeenCalledTimes(1);
    h.upsert.mockResolvedValueOnce(keptRow({ updatedAt: later }));
    await press("Keep mine");
    expect(h.upsert.mock.calls[1]![0]).toMatchObject({
      rendererSource: `${SOURCE}\n// blue`,
      expectedUpdatedAt: later,
    });
  });

  it("an earlier try that landed with its answer lost is kept, not a conflict", async () => {
    await makeOne();
    h.upsert.mockRejectedValueOnce(MEANWHILE);
    h.get.mockResolvedValueOnce(keptRow());
    await press("Keep it");
    expect(text()).toContain("Kept on your pod, in Personal.");
  });

  it("one every space uses is not changed here", async () => {
    await open(page({ cellKey: "x" }), opened({ workspaceId: null }));
    expect(text()).toContain("isn’t changed here");
    expect(box().querySelector("textarea")).toBeNull();
  });
});

describe("one this computer holds", () => {
  const call = vi.fn();
  const host = window as { synapDesktop?: unknown };
  beforeEach(() => {
    call.mockReset();
    host.synapDesktop = { call };
  });
  afterEach(() => {
    delete host.synapDesktop;
  });
  const HTML = "<!doctype html><title>x</title>";

  it("is made again only on a press, and let go only once the pod has it", async () => {
    call.mockResolvedValue({
      result: { name: "Roulette", wish: "", html: HTML },
    });
    await open(page({ fromComputer: true }));
    expect(text()).toContain("Bring “Roulette” to your pod");
    expect(h.generate).not.toHaveBeenCalled();
    h.generate.mockResolvedValueOnce(made());
    await press("Make it");
    expect(h.generate.mock.calls[0]![0]).toMatchObject({ existingCode: HTML });
    h.upsert.mockRejectedValueOnce(refusal({ code: "BAD_REQUEST" }));
    await press("Keep it");
    expect(call.mock.calls.map((c) => c[0])).toEqual(["cell.toMove"]);
    h.upsert.mockResolvedValueOnce(keptRow({ name: "Roulette" }));
    await press("Keep it");
    expect(call.mock.calls.at(-1)).toEqual([
      "cell.moved",
      { typeKey: "random-episode-x7k2" },
    ]);
  });
});

// ── The pictures ────────────────────────────────────────────────────────────

const WISH = "A random Rick and Morty episode: I press, I get the link";
const DRAFT: Draft = {
  wish: WISH,
  work: {
    typeKey: "random-episode-x7k2",
    name: "Random episode",
    wish: WISH,
    source: `${SOURCE}\n// new`,
    sites: [SITE],
    base: null,
    workspaceId: null,
  },
};

/** Presses these buttons, in order, each as soon as it is there. */
function Pressed({
  names,
  children,
}: {
  names: string[];
  children: ReactNode;
}) {
  const at = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const left = [...names];
    const next = () => {
      const button = left[0] && buttonIn(at.current!, left[0]);
      if (!button) return;
      left.shift();
      button.click();
    };
    const watch = new MutationObserver(next);
    watch.observe(at.current!, { childList: true, subtree: true });
    next();
    return () => watch.disconnect();
    // Once: the presses are one list.
  }, []);
  return <div ref={at}>{children}</div>;
}

describe("every state, as a person sees it", () => {
  const sizes = [
    { at: "browser", width: 1280, height: 800, desktop: false },
    { at: "phone", width: 390, height: 780, desktop: false },
    { at: "window", width: 480, height: 640, desktop: true },
  ];

  it.each(sizes)("in a $at", async ({ at, width, height, desktop }) => {
    const shot = (
      state: string,
      shows: string[],
      element: ReactNode,
      read: Reads = base()
    ) =>
      renderShot({
        screen: `make-${at}`,
        state,
        width,
        height,
        reads: read,
        element: <>{element}</>,
        shows,
      });
    const ask = page({ wish: WISH }, desktop);
    const making = <Pressed names={["Make it"]}>{ask}</Pressed>;
    /** The held draft, continued, then these presses. */
    const resumed = (...names: string[]) => {
      holdDraft(window.localStorage, READER, DRAFT);
      return (
        <Pressed names={[CONTINUE, ...names]}>{page({}, desktop)}</Pressed>
      );
    };

    await shot("1-ask", ["What should it do?", "Make it"], ask);
    await shot(
      "1-no-credit",
      ["What should it do?", "Top up"],
      ask,
      base().ok("aiAvailability.get", {
        availability: {
          kind: "credits_empty",
          actor: "payer",
          action: "top_up",
          readFailed: false,
          blocksComposer: true,
        },
        actionUrl: "https://synap.example/billing",
      })
    );

    h.generate.mockReturnValue(new Promise(() => undefined));
    await shot("2-making", ["Making it", "Stop"], making);
    h.generate.mockReset();
    h.generate.mockRejectedValue(
      refusal({}, "The AI provider is rate-limiting us right now.")
    );
    await shot("2-failed", ["rate-limiting", "Try again"], making);
    h.generate.mockReset();
    h.generate.mockRejectedValue(refusal({ reasonCode: "timeout" }));
    await shot(
      "2-too-long",
      ["It took too long", "It may have used credits", "Try again"],
      making
    );

    await shot("3-cell", ["Keep it", "api.tvmaze.com"], resumed());

    h.upsert.mockRejectedValue(NEEDS_YES);
    // Which pod asks is said in every window: it is a decision.
    const asked = await shot(
      "4-websites",
      ["Let this cell read this website?", "Not now", "ada@pod.example"],
      resumed("Keep it")
    );
    expect(asked).not.toContain("data-frame");
    await shot(
      "4-not-now",
      ["A draft stays in this browser", "Keep it"],
      resumed("Keep it", "Not now")
    );

    h.upsert.mockReset();
    h.upsert.mockRejectedValue(MEANWHILE);
    h.get.mockResolvedValue(keptRow({ rendererSource: "// theirs" }));
    await shot(
      "3-saved-by-someone-else",
      ["Keep mine", "Open theirs"],
      resumed("Keep it")
    );

    h.upsert.mockReset();
    h.upsert.mockResolvedValue(keptRow({ externalHosts: [SITE] }));
    await shot(
      "5-kept",
      ["Kept on your pod, in Personal.", "Open it"],
      resumed("Keep it")
    );
  });
});
