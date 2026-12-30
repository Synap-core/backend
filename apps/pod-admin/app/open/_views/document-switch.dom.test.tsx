// @vitest-environment jsdom
/**
 * The switch between a document and the pages made from it, mounted through
 * the real document page (`DocumentView`), its real bar, HeroUI's own menu and
 * the real Page panel. Stood in: the pod's answers and Next's router.
 *
 *  - one button at rest, on the document and on each page, naming what is open;
 *  - each of the others is one choice away, both ways, and the open one marked;
 *  - unsaved work holds the way out; the keyboard goes the whole way;
 *  - no page yet: it leads to making one;
 *  - Edit is a button of its own beside Share, not one of the ways to read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = "11111111-1111-4111-8111-111111111111";
const DECK = "22222222-2222-4222-8222-222222222222";

const h = vi.hoisted(() => ({
  /** What each read answers; one that is not here has not answered yet. */
  answers: {} as Record<string, unknown>,
  failing: new Set<string>(),
  asked: [] as [string, unknown][],
  went: [] as string[],
}));

vi.mock("../../../lib/trpc", () => {
  const door = (path: string): unknown =>
    new Proxy(() => undefined, {
      get: (_t, key) => {
        if (key === "useUtils") return () => door("utils");
        if (key === "useMutation")
          return () => ({
            mutate() {},
            reset() {},
            isPending: false,
            isError: false,
            error: null,
          });
        if (key === "useInfiniteQuery")
          return () => ({
            data: undefined,
            isError: false,
            refetch() {},
            hasNextPage: false,
            fetchNextPage() {},
          });
        if (key === "useQuery")
          return (input: unknown, opts?: { enabled?: boolean }) =>
            useQuery({
              queryKey: [path, input],
              enabled: opts?.enabled,
              retry: false,
              staleTime: Infinity,
              queryFn: async () => {
                h.asked.push([path, input]);
                if (h.failing.has(path)) throw new Error("sample failure");
                return path in h.answers
                  ? h.answers[path]
                  : new Promise(() => {});
              },
            });
        return door(path ? `${path}.${String(key)}` : String(key));
      },
    });
  return { trpc: door("") };
});
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useRouter: () => ({
    push: (to: string) => void h.went.push(to),
    replace: (to: string) => void h.went.push(to),
  }),
}));

import { addLeaveHold } from "../../_lib/object/content/leave-holds";
import { DocumentView } from "./document-view";

const recipe = (type: string, template: string) => ({
  type,
  template,
  settings: {},
});
const made = (
  pageId: string,
  type = "slides",
  template = "pitch",
  over: Record<string, unknown> = {}
) => ({
  pageId,
  recipe: recipe(type, template),
  mine: true,
  public: "off",
  pdf: false,
  changedAt: new Date(2026, 11, 26, 10, 0),
  ...over,
});
const stored = (id: string, type: string, content: string) => ({
  document: {
    id,
    title: "Launch plan",
    type,
    size: 10,
    workspaceId: null,
    updatedAt: null,
    storageKey: "k",
    storageUrl: null,
  },
  content,
  canEdit: true,
});
const NO_PACK = { bundle: null, defaults: {}, installed: [] };
const SLIDES_PACK = {
  bundle: { slug: "synap", version: "1", setSha256: "s", reactVersion: "19" },
  defaults: { slides: "slides" },
  installed: [
    {
      key: "cell:synap:slides",
      runtime: "frame",
      contentKind: "document",
      viewTypes: [],
    },
  ],
};
const SOURCE = { id: DOC, title: "Launch plan", revision: 2 };
const onDocument = (pages: unknown[]) => {
  h.answers["documents.get"] = stored(DOC, "markdown", "# Launch\n\nSoon.");
  h.answers["documents.madePages"] = { pages, truncated: false };
};
const onDeck = (pages: unknown[], source: object | null = SOURCE) => {
  h.answers["documents.get"] = stored(
    DECK,
    "html",
    "<!doctype html><html><body><p>Soon.</p></body></html>"
  );
  h.answers["documents.pageSource"] = {
    madeFrom: {
      documentId: DOC,
      revision: 2,
      recipe: recipe("slides", "pitch"),
      lang: "en",
      paper: null,
    },
    source,
    mine: true,
    changed: false,
  };
  h.answers["documents.madePages"] = { pages, truncated: false };
};

let root: Root;
let host: HTMLElement;
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
const show = async (id: string) => {
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <DocumentView id={id} />
      </QueryClientProvider>
    )
  );
  await settle();
};
const press = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const key = async (el: Element, name: string) => {
  await act(async () => {
    for (const type of ["keydown", "keyup"])
      el.dispatchEvent(
        new KeyboardEvent(type, { key: name, code: name, bubbles: true })
      );
  });
  await settle();
};
const switches = () => host.querySelectorAll("[data-document-switch]");
const items = () => [...document.querySelectorAll("[role^=menuitem]")];
const item = (words: string) =>
  items().find((i) => i.textContent?.includes(words));
const words = () => items().map((i) => i.textContent);
const madePagesAsked = () =>
  h.asked.filter(([path]) => path === "documents.madePages").map(([, i]) => i);

beforeEach(() => {
  h.answers = {
    "renderers.status": NO_PACK,
    "proposals.list": { items: [], pagination: { hasMore: false } },
    "workspaces.list": [],
    "documents.exportStatus": { pdfEngine: "off" },
  };
  h.failing.clear();
  h.asked = [];
  h.went = [];
  window.matchMedia = ((media: string) => ({
    matches: true,
    media,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  // jsdom has none; the menu looks its focused row up with it.
  globalThis.CSS ??= { escape: (s: string) => s } as unknown as typeof CSS;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

describe("the switch, on the document", () => {
  it("is one button that names what is open, and reads the pages only when opened", async () => {
    onDocument([made(DECK)]);
    await show(DOC);
    expect(switches()).toHaveLength(1);
    expect(switches()[0]!.textContent).toBe("Document");
    expect(madePagesAsked()).toEqual([]);
    await press(switches()[0]);
    expect(madePagesAsked()).toEqual([{ documentId: DOC }]);
  });

  it("lists the document, marked, then each page by kind and name; one leads to it", async () => {
    onDocument([
      made(DECK, "slides", "pitch", { public: "live" }),
      made("p2", "page", "report", { mine: false }),
    ]);
    await show(DOC);
    await press(switches()[0]);
    expect(words()).toEqual([
      expect.stringMatching(/^Document, open nowLaunch plan$/),
      expect.stringMatching(
        /^Slides · Pitch26 Dec 2026.*Anyone with the link$/
      ),
      expect.stringMatching(/^Page · Report26 Dec 2026.*Made by someone else$/),
    ]);
    await press(item("Slides · Pitch"));
    expect(h.went).toEqual([`/open/document/${DECK}`]);
  });

  it("goes the whole way by keyboard", async () => {
    onDocument([made(DECK)]);
    await show(DOC);
    const button = switches()[0] as HTMLElement;
    act(() => button.focus());
    await key(button, "ArrowDown");
    expect(items()).toHaveLength(2);
    await key(document.activeElement!, "ArrowDown");
    await key(document.activeElement!, "Enter");
    expect(h.went).toEqual([`/open/document/${DECK}`]);
  });

  it("many pages: five, then Show all in the same menu", async () => {
    onDocument(
      Array.from({ length: 7 }, (_, i) => made(`p${i}`, "page", "report"))
    );
    await show(DOC);
    await press(switches()[0]);
    expect(items()).toHaveLength(1 + 5 + 1);
    await press(item("Show all 7"));
    expect(items()).toHaveLength(1 + 7);
    expect(h.went).toEqual([]);
  });

  it("no page yet: it leads to making one, in the Page panel", async () => {
    onDocument([]);
    await show(DOC);
    await press(switches()[0]);
    expect(words()).toHaveLength(2);
    await press(item("Make a page or slides"));
    await settle();
    expect(document.body.textContent).toContain("Step 1 of 2");
    expect(h.went).toEqual([]);
  });

  it("a failed read says so, with Try again, never that there is no page", async () => {
    onDocument([]);
    h.failing.add("documents.madePages");
    await show(DOC);
    await press(switches()[0]);
    expect(item("Couldn’t check the pages")).toBeTruthy();
    expect(item("Make a page or slides")).toBeUndefined();
    h.failing.clear();
    h.answers["documents.madePages"] = {
      pages: [made(DECK)],
      truncated: false,
    };
    await press(item("Try again"));
    expect(item("Slides · Pitch")).toBeTruthy();
  });
});

describe("the switch, on a page made from it", () => {
  it("names the kind that is open, marks it, and leads back to the document", async () => {
    onDeck([made("p2", "page", "report"), made(DECK)]);
    await show(DECK);
    expect(switches()).toHaveLength(1);
    expect(switches()[0]!.textContent).toBe("Slides");
    // The bar's switch is the one way there.
    expect(host.querySelector(`a[href="/open/document/${DOC}"]`)).toBeNull();
    expect(host.textContent).not.toContain("Made from");
    await press(switches()[0]);
    expect(item("open now")!.textContent).toMatch(/^Slides · Pitch, open now/);
    await press(item("Launch plan"));
    expect(h.went).toEqual([`/open/document/${DOC}`]);
  });

  it("leads to another page too", async () => {
    onDeck([made("p2", "page", "report"), made(DECK)]);
    await show(DECK);
    await press(switches()[0]);
    await press(item("Page · Report"));
    expect(h.went).toEqual(["/open/document/p2"]);
  });

  it("the open one is listed wherever it stands among many", async () => {
    onDeck([
      ...Array.from({ length: 8 }, (_, i) => made(`p${i}`, "page", "report")),
      made(DECK),
    ]);
    await show(DECK);
    await press(switches()[0]);
    expect(item("open now")!.textContent).toContain("Slides · Pitch");
    expect(item("Show all 9")).toBeTruthy();
  });

  it("work not saved holds the way out, and lets it go on", async () => {
    onDeck([made(DECK)]);
    const held: (() => void)[] = [];
    const letGo = addLeaveHold((go) => {
      held.push(go);
      return true;
    });
    try {
      await show(DECK);
      await press(switches()[0]);
      await press(item("Launch plan"));
      expect(held).toHaveLength(1);
      expect(h.went).toEqual([]);
      held[0]!();
      expect(h.went).toEqual([`/open/document/${DOC}`]);
    } finally {
      letGo();
    }
  });

  it("a document they cannot open: no switch, and it is said", async () => {
    onDeck([], null);
    await show(DECK);
    expect(switches()).toHaveLength(0);
    expect(host.textContent).toContain("a document you can’t open");
  });

  it("a web page made from no document has none", async () => {
    onDeck([]);
    h.answers["documents.pageSource"] = { madeFrom: null };
    await show(DECK);
    expect(switches()).toHaveLength(0);
  });
});

describe("Edit, on slides", () => {
  const edit = () => host.querySelector("[data-reader-edit]");
  const reading = () =>
    [...host.querySelectorAll("header [role=radio]")].map((r) => r.textContent);

  it("is a button of its own, not one of the ways to read; Done goes back", async () => {
    onDeck([made(DECK)]);
    h.answers["renderers.status"] = SLIDES_PACK;
    await show(DECK);
    expect(edit()?.textContent).toBe("Edit");
    expect(reading()).toEqual(["Read", "Source"]);
    const read = () => host.querySelector("[data-document-read]")!;
    expect(read().hasAttribute("hidden")).toBe(false);
    await press(edit());
    expect(edit()!.textContent).toBe("Done");
    expect(read().hasAttribute("hidden")).toBe(true);
    expect(reading()).toEqual([]);
    await press(edit());
    expect(read().hasAttribute("hidden")).toBe(false);
  });

  it("is not there for who may not edit", async () => {
    onDeck([made(DECK)]);
    h.answers["renderers.status"] = SLIDES_PACK;
    h.answers["documents.get"] = {
      ...(h.answers["documents.get"] as object),
      canEdit: false,
    };
    await show(DECK);
    expect(edit()).toBeNull();
    expect(reading()).toEqual(["Read", "Source"]);
  });
});
