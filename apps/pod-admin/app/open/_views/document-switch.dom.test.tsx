// @vitest-environment jsdom
/**
 * The switch between a document and the pages made from it, mounted through
 * the real document page (`DocumentView`), its real bar, HeroUI's own menu and
 * the real Page panel. Stood in: the pod's answers and Next's router.
 *
 *  - one control in two parts, the document and its page, the open side marked;
 *  - ONE press each way: to the page last opened, else the newest; the others
 *    are behind the chevron, only when there are several;
 *  - unsaved work holds the way out; the keyboard goes the whole way;
 *  - no page yet: it leads to making one;
 *  - Edit is a button of its own beside Share; the source is an entry of the
 *    bar's menu, with a visible way back to reading.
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
/** The pack's cell for a page made from a document. */
const PAGE_PACK = {
  ...SLIDES_PACK,
  defaults: { page: "page" },
  installed: [{ ...SLIDES_PACK.installed[0]!, key: "cell:synap:page" }],
};
const SOURCE = { id: DOC, title: "Launch plan", revision: 2 };
const onDocument = (pages: unknown[]) => {
  h.answers["documents.get"] = stored(DOC, "markdown", "# Launch\n\nSoon.");
  h.answers["documents.madePages"] = { pages, truncated: false };
};
const onDeck = (
  pages: unknown[],
  source: object | null = SOURCE,
  of = recipe("slides", "pitch")
) => {
  h.answers["documents.get"] = stored(
    DECK,
    "html",
    "<!doctype html><html><body><p>Soon.</p></body></html>"
  );
  h.answers["documents.pageSource"] = {
    madeFrom: {
      documentId: DOC,
      revision: 2,
      recipe: of,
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
let client: QueryClient;
let host: HTMLElement;
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
const show = async (id: string) => {
  client = new QueryClient();
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <DocumentView id={id} />
      </QueryClientProvider>
    )
  );
  // The document, then its source, then its pages: each read waits for the last.
  for (let i = 0; i < 6; i += 1) await settle();
};
const press = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const key = async (el: Element, name: string) => {
  // One at a time, as a person's: a press listens for its key up in an effect.
  for (const type of ["keydown", "keyup"])
    await act(
      async () =>
        void el.dispatchEvent(
          new KeyboardEvent(type, { key: name, code: name, bubbles: true })
        )
    );
  await settle();
};
const switches = () => host.querySelectorAll("[data-document-switch]");
/** The document's own text, as it is drawn. */
const text = () => host.querySelector("[data-document-read]")!.textContent;
const pagesAsked = () =>
  h.asked.filter(([p]) => p === "documents.madePages").map(([, i]) => i);
/** The parts Tab stops at. */
const stops = () =>
  [...host.querySelectorAll<HTMLElement>("[data-part]")]
    .filter((p) => p.tabIndex === 0)
    .map((p) => p.dataset.part);
/** The control's parts as they read, the open side in brackets. */
const parts = () =>
  [...host.querySelectorAll("[data-document-switch] [data-part]")].map((p) => {
    const said = p.textContent || p.getAttribute("aria-label");
    return p.getAttribute("aria-current") === "page" ? `[${said}]` : said;
  });
const part = (name: string) =>
  host.querySelector<HTMLElement>(`[data-part=${name}]`);
const items = () => [...document.querySelectorAll("[role^=menuitem]")];
const item = (words: string) =>
  items().find((i) => i.textContent?.includes(words));
const words = () => items().map((i) => i.textContent);

beforeEach(() => {
  h.answers = {
    "renderers.status": NO_PACK,
    // No look was chosen for it: the page waits for that answer.
    "profiles.getEffectiveRenderers": {},
    "proposals.list": { items: [], pagination: { hasMore: false } },
    "workspaces.list": [],
    "documents.exportStatus": { pdfEngine: "off" },
  };
  h.failing.clear();
  h.asked = [];
  h.went = [];
  window.localStorage.clear();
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

const reports = (n: number) =>
  Array.from({ length: n }, (_, i) => made(`p${i}`, "page", "report"));

describe("the switch, on the document", () => {
  it("one page: two parts, and one press goes to it", async () => {
    onDocument([made(DECK)]);
    await show(DOC);
    expect(switches()).toHaveLength(1);
    expect(parts()).toEqual(["[Document]", "Slides"]);
    await press(part("page"));
    expect(h.went).toEqual([`/open/document/${DECK}`]);
  });

  it("the side that is open leads nowhere", async () => {
    onDocument([made(DECK)]);
    await show(DOC);
    await press(part("document"));
    expect(h.went).toEqual([]);
  });

  it("several: one press goes to the newest, before any was opened", async () => {
    onDocument([made("p1", "page", "report"), made(DECK)]);
    await show(DOC);
    expect(parts()).toEqual(["[Document]", "Page", "All its pages"]);
    await press(part("page"));
    expect(h.went).toEqual(["/open/document/p1"]);
  });

  it("then to the one last opened, and to the newest again once that is gone", async () => {
    const pages = [made("p1", "page", "report"), made(DECK)];
    onDeck(pages);
    await show(DECK);
    act(() => root.unmount());
    root = createRoot(host);
    onDocument(pages);
    await show(DOC);
    expect(parts()[1]).toBe("Slides");
    await press(part("page"));
    expect(h.went).toEqual([`/open/document/${DECK}`]);
    act(() => root.unmount());
    root = createRoot(host);
    onDocument(pages.slice(0, 1));
    await show(DOC);
    expect(parts()).toEqual(["[Document]", "Page"]);
  });

  it("the chevron lists each page by kind and name; one leads to it", async () => {
    onDocument([
      made(DECK, "slides", "pitch", { public: "live" }),
      made("p2", "page", "report", { mine: false }),
    ]);
    await show(DOC);
    await press(part("list"));
    expect(words()).toEqual([
      expect.stringMatching(
        /^Slides · Pitch26 Dec 2026.*Anyone with the link$/
      ),
      expect.stringMatching(/^Page · Report26 Dec 2026.*Made by someone else$/),
      "Make a page or slides",
    ]);
    await press(item("Page · Report"));
    expect(h.went).toEqual(["/open/document/p2"]);
  });

  it("many pages: five, then Show all in the same menu", async () => {
    onDocument(reports(7));
    await show(DOC);
    await press(part("list"));
    expect(items()).toHaveLength(5 + 2);
    await press(item("Show all 7"));
    expect(items()).toHaveLength(7 + 1);
    expect(h.went).toEqual([]);
  });

  it("by keyboard: one tab stop, the arrows move between the parts, Enter opens", async () => {
    onDocument([made("p1", "page", "report"), made(DECK)]);
    await show(DOC);
    expect(stops()).toEqual(["document"]);
    act(() => part("document")!.focus());
    await key(document.activeElement!, "ArrowRight");
    expect(document.activeElement).toBe(part("page"));
    expect(stops()).toEqual(["page"]);
    expect(h.went).toEqual([]);
    await key(document.activeElement!, "ArrowRight");
    expect(document.activeElement).toBe(part("list"));
    await key(document.activeElement!, "ArrowLeft");
    // A link: Enter on it is the browser's own press.
    expect(document.activeElement).toBe(part("page"));
    expect(document.activeElement!.tagName).toBe("A");
    await press(document.activeElement);
    expect(h.went).toEqual(["/open/document/p1"]);
  });

  it("no page yet: it leads to making one, in the Page panel", async () => {
    onDocument([]);
    await show(DOC);
    expect(parts()).toEqual(["[Document]", "Make a page or slides"]);
    await press(part("page"));
    expect(document.body.textContent).toContain("Step 1 of 2");
    expect(h.went).toEqual([]);
  });

  it("the text never waits for its pages, which are read by name alone until the list opens", async () => {
    onDocument([]);
    delete h.answers["documents.madePages"];
    await show(DOC);
    expect(text()).toContain("Soon.");
    expect(parts()).toEqual(["[Document]"]);
    expect(pagesAsked()).toEqual([{ documentId: DOC, names: true }]);
  });

  it("who can open each page is asked with the list", async () => {
    onDocument([made("p1", "page", "report"), made(DECK)]);
    await show(DOC);
    expect(pagesAsked()).toEqual([{ documentId: DOC, names: true }]);
    await press(part("list"));
    expect(pagesAsked()).toEqual([
      { documentId: DOC, names: true },
      { documentId: DOC },
    ]);
  });

  it("a failed read says so, with Try again, never that there is no page", async () => {
    onDocument([]);
    h.failing.add("documents.madePages");
    await show(DOC);
    // The document itself is untouched.
    expect(text()).toContain("Soon.");
    expect(parts()).toEqual(["[Document]", "All its pages"]);
    await press(part("list"));
    expect(item("Couldn’t check the pages")).toBeTruthy();
    h.failing.clear();
    h.answers["documents.madePages"] = {
      pages: [made(DECK)],
      truncated: false,
    };
    await press(item("Try again"));
    expect(parts()).toEqual(["[Document]", "Slides"]);
  });

  it.each([[[made(DECK)]], [[]]])(
    "Try again finds %j: the chevron goes, and Tab still stops at a part",
    async (pages) => {
      onDocument([]);
      h.failing.add("documents.madePages");
      await show(DOC);
      act(() => part("list")!.focus());
      expect(stops()).toEqual(["list"]);
      await press(part("list"));
      h.failing.clear();
      h.answers["documents.madePages"] = { pages, truncated: false };
      await press(item("Try again"));
      expect(part("list")).toBeNull();
      expect(stops()).toHaveLength(1);
    }
  );

  it("a page made after the list was closed is the newest: the older list never wins", async () => {
    const before = [made("p1", "page", "report"), made(DECK)];
    onDocument(before);
    await show(DOC);
    await press(part("list"));
    await key(document.activeElement!, "Escape");
    expect(part("list")!.getAttribute("aria-expanded")).toBe("false");
    h.answers["documents.madePages"] = {
      pages: [made("p9", "slides", "status"), ...before],
      truncated: false,
    };
    // Not awaited: other reads of the page never answer here.
    act(
      () => void client.invalidateQueries({ queryKey: ["documents.madePages"] })
    );
    await settle();
    expect(part("page")!.getAttribute("href")).toBe("/open/document/p9");
  });
});

describe("the switch, on a page made from it", () => {
  it("one press goes back to the document, the one way there", async () => {
    onDeck([made(DECK)]);
    await show(DECK);
    expect(switches()).toHaveLength(1);
    expect(parts()).toEqual(["Document", "[Slides]"]);
    expect([
      ...host.querySelectorAll(`a[href="/open/document/${DOC}"]`),
    ]).toEqual([part("document")]);
    expect(host.textContent).not.toContain("Made from");
    await press(part("page"));
    expect(h.went).toEqual([]);
    await press(part("document"));
    expect(h.went).toEqual([`/open/document/${DOC}`]);
  });

  it("the document is called by its own name", async () => {
    onDeck([made(DECK)], { ...SOURCE, title: "Launch notes" });
    await show(DECK);
    expect(part("document")!.title).toBe("Launch notes");
    expect(part("document")!.getAttribute("aria-label")).toBe(
      "Document · Launch notes"
    );
  });

  it("each is a real link: a new tab is the browser's, and holds nobody", async () => {
    onDeck([made("p0", "page", "report"), made(DECK)]);
    const held: (() => void)[] = [];
    const letGo = addLeaveHold((go) => {
      held.push(go);
      return true;
    });
    /** Whether the click was left to the browser, which opens the new tab. */
    const leftToBrowser = async (el: Element) => {
      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        metaKey: true,
      });
      await act(async () => void el.dispatchEvent(click));
      return !click.defaultPrevented;
    };
    try {
      await show(DECK);
      expect(await leftToBrowser(part("document")!)).toBe(true);
      await press(part("list"));
      const row = item("Page · Report")!;
      expect(row.getAttribute("href")).toBe("/open/document/p0");
      expect(await leftToBrowser(row)).toBe(true);
      expect(held).toEqual([]);
      expect(h.went).toEqual([]);
    } finally {
      letGo();
    }
  });

  it("the chevron leads to another page, the open one marked wherever it stands", async () => {
    onDeck([...reports(8), made(DECK)]);
    await show(DECK);
    await press(part("list"));
    expect(item("open now")!.textContent).toMatch(/^Slides · Pitch, open now/);
    expect(item("Show all 9")).toBeTruthy();
    await press(item("Page · Report"));
    expect(h.went).toEqual(["/open/document/p0"]);
  });

  it.each([
    ["the document", DOC, () => press(part("document"))],
    [
      "another page",
      "p0",
      async () => {
        await press(part("list"));
        await press(item("Page · Report"));
      },
    ],
  ] as const)(
    "work not saved holds the way to %s, and lets it go on",
    async (_name, id, leave) => {
      onDeck([made("p0", "page", "report"), made(DECK)]);
      const held: (() => void)[] = [];
      const letGo = addLeaveHold((go) => {
        held.push(go);
        return true;
      });
      try {
        await show(DECK);
        await leave();
        expect(held).toHaveLength(1);
        expect(h.went).toEqual([]);
        held[0]!();
        expect(h.went).toEqual([`/open/document/${id}`]);
      } finally {
        letGo();
      }
    }
  );

  it("work not saved holds the way from the document too", async () => {
    onDocument([made(DECK)]);
    const held: (() => void)[] = [];
    const letGo = addLeaveHold((go) => {
      held.push(go);
      return true;
    });
    try {
      await show(DOC);
      await press(part("page"));
      expect(h.went).toEqual([]);
      held[0]!();
      expect(h.went).toEqual([`/open/document/${DECK}`]);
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

describe("reading, editing and the source, on slides and on a page", () => {
  const edit = () => host.querySelector<HTMLElement>("[data-reader-edit]");
  const back = () => host.querySelector<HTMLElement>("[data-reader-back]");
  const more = () =>
    host.querySelector<HTMLElement>("[aria-label^='More about']");
  /** The looks in the bar's menu, once it is open. */
  const looks = () => [
    ...document.querySelectorAll<HTMLElement>("[data-reader-look]"),
  ];
  const isReading = () =>
    !host.querySelector("[data-document-read]")!.hasAttribute("hidden");
  const source = () => host.querySelector("[data-document-source]");
  const onSlides = async (
    canEdit = true,
    of = recipe("slides", "pitch"),
    pack: object = SLIDES_PACK
  ) => {
    onDeck([made(DECK, of.type, of.template)], SOURCE, of);
    h.answers["renderers.status"] = pack;
    h.answers["documents.get"] = {
      ...(h.answers["documents.get"] as object),
      canEdit,
    };
    await show(DECK);
  };

  it.each([
    ["slides", recipe("slides", "pitch"), SLIDES_PACK],
    ["a page", recipe("page", "report"), PAGE_PACK],
  ])(
    "on %s, Edit is a button of its own; Done goes back",
    async (_, of, pack) => {
      await onSlides(true, of, pack);
      expect(edit()?.textContent).toBe("Edit");
      expect(isReading()).toBe(true);
      await press(edit());
      expect(edit()!.textContent).toBe("Done");
      expect(isReading()).toBe(false);
      // Edited, it offers no other look: Done first.
      await press(more());
      expect(looks()).toEqual([]);
      await key(document.activeElement!, "Escape");
      await press(edit());
      expect(isReading()).toBe(true);
    }
  );

  it("the source is an entry of the menu, never a tab; the button in Edit's place leads back", async () => {
    await onSlides();
    expect(host.querySelector("[role=radio]")).toBeNull();
    expect(back()).toBeNull();
    await press(more());
    expect(looks().map((l) => l.textContent)).toEqual(["View source"]);
    await press(looks()[0]);
    expect(more()!.getAttribute("aria-expanded")).toBe("false");
    // Closing, the menu keeps the focus until it is gone.
    for (let i = 0; i < 25 && looks().length > 0; i += 1) await settle();
    expect(looks()).toEqual([]);
    expect(source()).toBeTruthy();
    expect(isReading()).toBe(false);
    expect(edit()).toBeNull();
    await press(back());
    expect(source()).toBeNull();
    expect(isReading()).toBe(true);
    expect(edit()).toBeTruthy();
    // The button went with the source: the focus is not lost.
    expect(document.activeElement).toBe(more());
  });

  it("the same entry leads back too", async () => {
    await onSlides();
    await press(more());
    await press(looks()[0]);
    await press(more());
    expect(looks().map((l) => l.textContent)).toEqual(["Back to reading"]);
    await press(looks()[0]);
    expect(source()).toBeNull();
    expect(isReading()).toBe(true);
  });

  it("who may not edit has the source and the way back, and no Edit", async () => {
    await onSlides(false);
    expect(edit()).toBeNull();
    await press(more());
    await press(looks()[0]);
    expect(source()).toBeTruthy();
    await press(back());
    expect(isReading()).toBe(true);
    expect(edit()).toBeNull();
  });
});
