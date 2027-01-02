// @vitest-environment jsdom
/**
 * An editor that saves by hand (`cellEditsByHand`) keeps the version it opened
 * with while somebody works in it, through `RenderedObject` as the document's
 * page mounts it, down to the pod's client:
 *
 *  - the pack's modules, the cell's code or the brand change while it holds
 *    words not saved yet: the same frame stays, and its save reaches the pod;
 *  - a new theme is still posted to it;
 *  - it takes the newest once it is out of use, while it starts, and after it
 *    failed; another document's editor starts anew;
 *  - what must stop it still does: the cell refused to its reader, a frame
 *    that left;
 *  - a cell that saves nothing by hand follows the newest at once.
 *
 * Stood in: the pod's answers and the bundle's modules. Not covered: a whole
 * read that fails above the cell (the page then says so, in its place), and
 * the frame's own code (a test posts what it posts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const { pod, utils } = vi.hoisted(() => {
  const nothing = { invalidate: () => {} };
  const pod = {
    saveSlides: vi.fn(),
    code: 1,
    modules: 1,
    loading: false,
    brand: 1,
    theme: "dark",
    byHand: true,
    refused: false,
  };
  return {
    pod,
    utils: {
      client: { documents: { saveSlides: { mutate: pod.saveSlides } } },
      documents: { get: nothing },
      entities: { get: nothing },
      views: { get: nothing, execute: nothing },
      proposals: nothing,
      signals: nothing,
    },
  };
});

vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: pod.theme }),
}));
vi.mock("../../../../lib/trpc", () => {
  const answer = (data: unknown, error: unknown = null) => ({
    isLoading: false,
    isError: error !== null,
    error,
    data,
    refetch: () => {},
  });
  /** One object per answer, as a query hands it. */
  const made = new Map<string, unknown>();
  const once = <T,>(key: string, make: () => T): T => {
    if (!made.has(key)) made.set(key, make());
    return made.get(key) as T;
  };
  const none = answer(undefined);
  const status = answer({
    bundle: {
      slug: "synap-renderers",
      version: "1",
      setSha256: "s",
      reactVersion: "19",
    },
    defaults: { slides: "slides" },
    installed: [
      {
        key: "cell:synap-renderers:slides",
        runtime: "frame",
        contentKind: "document",
        viewTypes: [],
      },
    ],
  });
  const cell = () =>
    pod.refused
      ? once("refused", () =>
          answer(undefined, { message: "No", data: { code: "FORBIDDEN" } })
        )
      : once(`cell ${pod.code} ${pod.byHand}`, () =>
          answer({
            typeKey: "cell:synap-renderers:slides",
            rendererType: "frame",
            rendererSource: `export default function Drawn() { return ${pod.code}; }`,
            workspaceId: null,
            trustLevel: "installed",
            writes: [
              { op: "act" },
              ...(pod.byHand ? [{ op: "save_slides" }] : []),
            ],
          })
        );
  const context = () =>
    once(`brand ${pod.brand}`, () =>
      answer({ brand: { css: `:root{--synap-primary:#00000${pod.brand}}` } })
    );
  return {
    trpc: {
      useUtils: () => utils,
      renderers: { status: { useQuery: () => status } },
      profiles: { getEffectiveRenderers: { useQuery: () => none } },
      widgetDefinitions: { get: { useQuery: cell } },
      sync: { getStatus: { useQuery: () => none } },
      users: { me: { useQuery: () => none } },
      surfaces: { context: { useQuery: context } },
    },
  };
});
vi.mock("./use-host-modules", async (importOriginal) => {
  const sets = new Map<number, unknown>();
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    useHostModules: () => {
      if (pod.loading) return { state: "loading" };
      const n = pod.modules;
      if (!sets.has(n))
        sets.set(n, {
          state: "ready",
          modules: {
            react: `r${n}`,
            reactDom: "rd",
            reactDomClient: "rdc",
            jsxRuntime: "jsx",
            tokensCss: ":root{}",
          },
        });
      return sets.get(n);
    },
  };
});

import { RenderedObject } from "./rendered-object";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DECK = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  pod.saveSlides.mockReset().mockResolvedValue({ revision: 4 });
  Object.assign(pod, {
    code: 1,
    modules: 1,
    loading: false,
    brand: 1,
    theme: "dark",
    byHand: true,
    refused: false,
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

/** The document's page, drawn (again) with what the pod answers now. */
const draw = (documentId = DECK, inUse = true) =>
  act(async () =>
    root.render(
      <RenderedObject
        subject={{
          kind: "document",
          documentId,
          documentType: "html",
          edits: "slides",
        }}
        workspaceId="ws-1"
        title="Plan"
        anchor={{ kind: "document", id: documentId }}
        fill
        inUse={inUse}
        fallback={() => <p>the page</p>}
      />
    )
  );
const frame = () => host.querySelector("iframe");

/** The editor opened and running, and what its frame says and hears. */
async function opened() {
  await draw();
  const el = frame()!;
  const from = el.contentWindow;
  const heard: { type?: string; theme?: string; status?: string }[] = [];
  const say = (data: unknown, port?: unknown) =>
    act(async () => {
      const event = new MessageEvent("message", { data, origin: "null" });
      Object.defineProperty(event, "source", { value: from });
      if (port) Object.defineProperty(event, "ports", { value: [port] });
      window.dispatchEvent(event);
    });
  await say(
    { type: "synap:hello" },
    { postMessage: (m: { type?: string }) => heard.push(m) }
  );
  return { el, say, heard };
}
async function running() {
  const editor = await opened();
  await editor.say({ type: "synap:mounted" });
  return editor;
}

const CHANGES: [string, () => Promise<void>][] = [
  [
    "the modules",
    async () => {
      // Read first, then there: what an update of the pack does to a tab.
      pod.loading = true;
      await draw();
      pod.loading = false;
      pod.modules = 2;
      await draw();
    },
  ],
  [
    "the code",
    async () => {
      pod.code = 2;
      await draw();
    },
  ],
  [
    "the brand",
    async () => {
      pod.brand = 2;
      await draw();
    },
  ],
];

describe("an editor that saves by hand, while somebody works in it", () => {
  it.each(CHANGES)(
    "%s changed with words not saved yet: the same frame stays, and its save reaches the pod",
    async (_, change) => {
      const { el, say } = await running();
      await say({ type: "synap:unsaved", state: "saving" });
      await change();
      expect(frame()).toBe(el);
      await say({
        type: "synap:mutate",
        id: "s1",
        operation: "save_slides",
        payload: { documentId: DECK, baseRevision: 3, deck: { n: 1 } },
      });
      expect(pod.saveSlides).toHaveBeenCalledExactlyOnceWith({
        documentId: DECK,
        baseRevision: 3,
        deck: { n: 1 },
      });
    }
  );

  it("a new theme is still posted to it", async () => {
    const { el, heard } = await running();
    heard.length = 0;
    pod.theme = "light";
    await draw();
    expect(frame()).toBe(el);
    expect(heard).toContainEqual(
      expect.objectContaining({ type: "synap:theme", theme: "light" })
    );
  });
});

describe("the newest version", () => {
  it.each(CHANGES)(
    "%s, once the person is done with the editor",
    async (_, change) => {
      const { el } = await running();
      await change();
      await draw(DECK, false);
      const next = frame();
      expect(next).not.toBeNull();
      expect(next).not.toBe(el);
      // Opened again: that one, with no other start.
      await draw();
      expect(frame()).toBe(next);
    }
  );

  it("at once while the editor is starting", async () => {
    const { el } = await opened();
    pod.code = 2;
    await draw();
    expect(frame()).not.toBeNull();
    expect(frame()).not.toBe(el);
  });

  it("at once when it has failed", async () => {
    const { say } = await running();
    await say({ type: "synap:error", message: "It broke" });
    expect(frame()).toBeNull();
    pod.code = 2;
    await draw();
    expect(frame()).not.toBeNull();
  });

  it("another document opens its own editor, in the newest version", async () => {
    const { el } = await running();
    const was = el.srcdoc;
    await draw(OTHER);
    const other = frame()!;
    expect(other).not.toBe(el);
    expect(other.srcdoc).toBe(was);
    pod.code = 2;
    await draw(DECK);
    expect(frame()).not.toBe(other);
    expect(frame()!.srcdoc).not.toBe(was);
  });

  it("at once in a cell that saves nothing by hand", async () => {
    pod.byHand = false;
    const { el } = await running();
    pod.code = 2;
    await draw();
    expect(frame()).not.toBeNull();
    expect(frame()).not.toBe(el);
  });
});

describe("what must stop the editor still does, whatever version it keeps", () => {
  it("the cell is refused to its reader", async () => {
    await running();
    pod.code = 2;
    await draw();
    expect(frame()).not.toBeNull();
    pod.refused = true;
    await draw();
    expect(frame()).toBeNull();
    expect(host.textContent).toContain("the page");
  });

  it("the frame left for another address", async () => {
    const { el } = await running();
    pod.code = 2;
    await draw();
    await act(async () => {
      el.dispatchEvent(new Event("load"));
      el.dispatchEvent(new Event("load"));
    });
    expect(frame()).toBeNull();
  });
});
