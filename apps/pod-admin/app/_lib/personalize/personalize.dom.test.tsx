// @vitest-environment jsdom
/**
 * The Page button, its panel in each state, and the note on a made page, as
 * the document page mounts them, against a fake tRPC. HeroUI's controls are
 * drawn plain so a press is a click; the frame is replaced by what it is
 * handed, so the preview is read as the HTML it would run.
 *
 * The popover and the full page's modal are doubles: where the focus goes
 * inside a step, and what Esc leads to, are checked here; that Esc reaches them
 * and that the focus returns to the button are HeroUI's own and are not.
 *
 * Every state is COUNTED (rule ui-composition §0.3): at most 15 controls,
 * exactly ONE filled button.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Suspense,
  act,
  createContext,
  use,
  useContext,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = "77777777-7777-4777-8777-777777777777";
const PAGE = "88888888-8888-4888-8888-888888888888";
const SPACE = "99999999-9999-4999-8999-999999999999";

type Made = { pageId: string; outcome: "created" | "regenerated" };

const h = vi.hoisted(() => ({
  sent: [] as Record<string, unknown>[],
  /** What makePage does: answer, refuse with a code, or not answer yet. */
  make: "ok" as
    | "ok"
    | "FORBIDDEN"
    | "CONFLICT"
    | "NOT_FOUND"
    | "INTERNAL_SERVER_ERROR"
    | "waits",
  /** While it `waits`: the pod's answer, when the test gives it. */
  answer: (() => {}) as (make: "ok" | "CONFLICT" | "FORBIDDEN") => void,
  /** `documents.madePages`: the pages the pod holds. */
  pages: { isError: false, list: [] as unknown[], loading: false },
  /** Where the app was sent: `["push" | "replace", path]`. */
  went: [] as string[][],
  engine: "ok",
  /** `shares.listPageShares`: who the made page is shared with by name. */
  people: [] as unknown[],
  /** A PDF is being made (`exportPdf`), and what was asked of it. */
  pdfRunning: false,
  printed: [] as unknown[],
  /** `documents.getAt` reads said to be out of date. */
  stale: [] as unknown[],
  /** The window: `sm` and up, or a phone; `lg` and up. */
  wide: true,
  lg: true,
  /** Who follows its size. */
  resized: new Set<() => void>(),
  /** While set, going to a page waits, as Next's router does. */
  hold: null as ((to: Promise<void>) => void) | null,
  /** The body of the page's release; null when it has none. */
  released: null as string | null,
  body: "",
  /** What savePageTemplate refuses with, if anything. */
  keepRefused: null as string | null,
  source: { isError: false, data: undefined as unknown },
  refetched: 0,
  text: { isError: false } as { isError: boolean },
  templates: { isError: false, list: [] as unknown[] },
  kept: [] as unknown[],
  removed: [] as unknown[],
  toasts: [] as string[],
  /** `shares.publicCopy`'s answer, and what was asked and published. */
  publicCopy: {} as Record<string, unknown>,
  asked: [] as string[],
  published: [] as unknown[],
}));

vi.mock("../../../lib/trpc", async () => {
  const react = await import("react");
  const query = (data: unknown, isError = false) => ({
    data: isError ? undefined : data,
    error: isError ? new Error("x") : null,
    isError,
    isLoading: false,
    refetch: async () => {
      h.refetched += 1;
    },
  });
  const nothing = { invalidate: async () => {} };
  const { sharesTrpcDouble } =
    await import("../object/share/__tests__/shares-trpc-double");
  return {
    trpc: {
      useUtils: () => ({
        client: {},
        documents: {
          get: { ...nothing, fetch: async () => ({}) },
          pageSource: nothing,
          madePages: nothing,
          getAt: { invalidate: async (i: unknown) => void h.stale.push(i) },
          list: nothing,
        },
        shares: {
          publicCopy: nothing,
          listPageShares: nothing,
          pageSending: nothing,
        },
        preferences: { pageTemplates: { setData: () => {} } },
      }),
      shares: {
        ...sharesTrpcDouble(),
        publicCopy: {
          useQuery: (
            { resourceId }: { resourceId: string },
            { enabled }: { enabled: boolean }
          ) => {
            if (enabled) h.asked.push(resourceId);
            return query(enabled ? h.publicCopy : undefined);
          },
        },
        listPageShares: {
          useQuery: (_: unknown, { enabled }: { enabled: boolean }) => {
            const answer = () => ({
              data: {
                latestVersion: { id: "v1", number: 1 },
                allowed: true,
                people: h.people,
                truncated: false,
              },
              error: null,
            });
            return {
              ...query(undefined),
              ...(enabled ? answer() : {}),
              refetch: async () => answer(),
            };
          },
        },
        sharePage: {
          useMutation: () => ({
            mutateAsync: async (input: { email: string }) => ({
              status: "created",
              shareId: "new",
              email: input.email,
              expiresAt: null,
              person: {
                status: "invited",
                emailSent: false,
                token: "tok",
                expiresAt: new Date(2099, 0, 8),
              },
            }),
          }),
        },
        publish: {
          useMutation: () => ({
            mutateAsync: async (input: unknown) => {
              h.published.push(input);
              return {
                status: "published",
                token: "t",
                pageUrl: "https://pod.test/d/t",
              };
            },
          }),
        },
      },
      preferences: {
        pageTemplates: {
          useQuery: () =>
            query({ templates: h.templates.list }, h.templates.isError),
        },
        savePageTemplate: {
          useMutation: () => ({
            isPending: false,
            mutateAsync: async (input: unknown) => {
              if (h.keepRefused) throw { data: { code: h.keepRefused } };
              h.kept.push(input);
              return { templates: [] };
            },
          }),
        },
        removePageTemplate: {
          useMutation: () => ({
            mutateAsync: async (input: unknown) => {
              h.removed.push(input);
              return { templates: [] };
            },
          }),
        },
      },
      documents: {
        get: {
          useQuery: ({
            documentId,
            format,
          }: {
            documentId: string;
            format: string;
          }) =>
            query(
              {
                document: {
                  type: documentId === PAGE ? "html" : "markdown",
                  title: "Launch plan",
                  contentRevision: 1,
                },
                content: h.body,
                canShare: true,
              },
              format === "readable" && h.text.isError
            ),
        },
        getAt: {
          useQuery: (
            { at }: { at?: string },
            { enabled = true }: { enabled?: boolean }
          ) =>
            query(
              enabled
                ? {
                    document: {
                      title: "Launch plan",
                      releasedVersionId: h.released ? "v1" : null,
                    },
                    content: at === "released" ? h.released : h.body,
                  }
                : undefined
            ),
        },
        pageVariables: {
          useQuery: () =>
            query({ owner: "Camille Roy", date: "2026-12-26T10:00:00Z" }),
        },
        exportStatus: {
          useQuery: () => query({ pdfEngine: h.engine, keep: "ok" }),
        },
        saveVersion: { useMutation: () => ({}) },
        exportPdf: {
          useMutation: () => ({
            isPending: h.pdfRunning,
            mutateAsync: async (input: unknown) => {
              h.printed.push(input);
              return { status: "created", fileEntityId: "f1", title: "PDF" };
            },
          }),
        },
        pageSource: {
          useQuery: () => ({
            ...h.source,
            refetch: async () => {
              h.refetched += 1;
            },
          }),
        },
        madePages: {
          useQuery: () =>
            query(
              h.pages.loading
                ? undefined
                : { pages: h.pages.list, truncated: false },
              h.pages.isError
            ),
        },
        makePage: {
          useMutation: (opts?: { onSuccess?: (m: Made) => void }) => {
            const [error, setError] = react.useState<unknown>(null);
            return {
              isPending: false,
              isError: !!error,
              error,
              mutate: (
                input: Record<string, unknown>,
                o?: {
                  onSuccess?: (m: Made) => void;
                  onError?: (e: unknown) => void;
                }
              ) => {
                h.sent.push(input);
                const answer = (make: string) => {
                  // As the pod: said once, the changes are replaced.
                  const refuses =
                    make === "CONFLICT" ? !input.replaceEdits : make !== "ok";
                  if (refuses) {
                    const refusal = { data: { code: make } };
                    setError(refusal);
                    o?.onError?.(refusal);
                    return;
                  }
                  setError(null);
                  const made: Made = { pageId: PAGE, outcome: "created" };
                  opts?.onSuccess?.(made);
                  o?.onSuccess?.(made);
                };
                if (h.make === "waits") h.answer = answer;
                else answer(h.make);
              },
            };
          },
        },
      },
    },
  };
});

/** The address, followed as Next follows it: `pushState`, `replaceState`, Back. */
vi.mock("next/navigation", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  const heard = new Set<() => void>();
  const tell = () => heard.forEach((f) => f());
  for (const name of ["pushState", "replaceState"] as const) {
    const real = window.history[name].bind(window.history);
    window.history[name] = (...args) => {
      real(...args);
      tell();
    };
  }
  window.addEventListener("popstate", tell);
  // As the app's router: a new entry, or this one's place.
  const router = {
    push: (path: string) => {
      h.went.push(["push", path]);
      window.history.pushState(null, "", path);
    },
    replace: (path: string) => {
      h.went.push(["replace", path]);
      if (h.hold) return h.hold(new Promise(() => {}));
      window.history.replaceState(null, "", path);
    },
  };
  return {
    ...(await importOriginal<object>()),
    useRouter: () => router,
    useSearchParams: () =>
      new URLSearchParams(
        useSyncExternalStore(
          (f) => {
            heard.add(f);
            return () => heard.delete(f);
          },
          () => window.location.search
        )
      ),
  };
});

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode }) => (
    <a href={props.href}>{props.children}</a>
  ),
}));

vi.mock("../object/content/html-frame", () => ({
  HtmlFrame: (props: {
    html: string;
    anchor?: { kind: string; id: string };
    surface?: unknown;
  }) => (
    <div
      data-frame={props.html}
      data-brand-of={props.anchor?.id}
      data-reads={props.surface ? "yes" : "none"}
    />
  ),
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  type P = {
    children?: ReactNode;
    onPress?: () => unknown;
    [key: string]: unknown;
  };
  const Button = (p: P) =>
    p.as ? (
      <a href={p.href as string} data-color={(p.color as string) ?? "default"}>
        {p.children}
      </a>
    ) : (
      <button
        type={p.type === "submit" ? "submit" : "button"}
        data-color={(p.color as string) ?? "default"}
        aria-label={p["aria-label"] as string}
        className={p.className as string}
        aria-expanded={p["aria-expanded"] as boolean}
        disabled={(p.isDisabled as boolean) || undefined}
        onClick={() => void p.onPress?.()}
      >
        {p.children}
      </button>
    );
  const Pass = (p: P) => <>{p.children}</>;
  /** `Popover`: its trigger's button opens it; its content only while open. */
  const Pop = createContext<{ open: boolean; set: (v: boolean) => void }>({
    open: false,
    set: () => {},
  });
  const Popover = (p: P) => (
    <Pop.Provider
      value={{
        open: p.isOpen as boolean,
        set: p.onOpenChange as (v: boolean) => void,
      }}
    >
      {p.children}
    </Pop.Provider>
  );
  const PopoverTrigger = (p: P) => {
    const { open, set } = useContext(Pop);
    return (
      <span data-trigger="" onClick={() => set(!open)}>
        {p.children}
      </span>
    );
  };
  const PopoverContent = (p: P) => {
    const { open, set } = useContext(Pop);
    return open ? (
      <div
        role="dialog"
        onKeyDown={(e) => {
          if (e.key === "Escape") set(false);
        }}
      >
        {p.children}
      </div>
    ) : null;
  };
  /** `Modal`: drawn only while open; Esc asks it to close. */
  const Modal = (p: P) =>
    p.isOpen ? (
      <div
        role="dialog"
        data-full-page=""
        onKeyDown={(e) => {
          if (e.key === "Escape") (p.onClose as () => void)();
        }}
      >
        {p.children}
      </div>
    ) : null;
  /** One change handler shared by a group's options. */
  const Group = createContext<{ value: unknown; set: (v: string) => void }>({
    value: null,
    set: () => {},
  });
  const Tabs = (p: P) => (
    <Group.Provider
      value={{
        value: p.selectedKey,
        set: p.onSelectionChange as (v: string) => void,
      }}
    >
      <div role="tablist" aria-label={p["aria-label"] as string}>
        {(p.children as ReactElement<{ title: string }>[]).map((tab) => (
          <TabButton key={tab.key} name={tab.key!} title={tab.props.title} />
        ))}
      </div>
    </Group.Provider>
  );
  const TabButton = ({ name, title }: { name: string; title: string }) => {
    const { value, set } = useContext(Group);
    return (
      <button
        type="button"
        role="tab"
        aria-selected={value === name}
        onClick={() => set(name)}
      >
        {title}
      </button>
    );
  };
  const Select = (p: P) => (
    <label>
      {p.label as string}
      <select
        value={(p.selectedKeys as string[])[0]}
        onChange={(e) =>
          (p.onSelectionChange as (k: Set<string>) => void)(
            new Set([e.target.value])
          )
        }
      >
        {(p.children as ReactElement<{ children: string }>[]).map((o) => (
          <option key={o.key} value={o.key!}>
            {o.props.children}
          </option>
        ))}
      </select>
    </label>
  );
  const Checkbox = (p: P) => (
    <label>
      <input
        type="checkbox"
        checked={p.isSelected as boolean}
        onChange={(e) =>
          (p.onValueChange as (v: boolean) => void)(e.target.checked)
        }
      />
      {p.children}
    </label>
  );
  const RadioGroup = (p: P) => (
    <Group.Provider
      value={{
        value: p.value,
        set: p.onValueChange as (v: string) => void,
      }}
    >
      <div role="radiogroup" aria-label={p.label as string}>
        {p.children}
      </div>
    </Group.Provider>
  );
  const Radio = (p: P) => {
    const { value, set } = useContext(Group);
    return (
      <label>
        <input
          type="radio"
          value={p.value as string}
          checked={value === p.value}
          onChange={() => set(p.value as string)}
        />
        {p.children}
      </label>
    );
  };
  const Input = (p: P) => (
    <input
      type={(p.type as string) ?? "text"}
      aria-label={p["aria-label"] as string}
      value={p.value as string}
      onChange={(e) => (p.onValueChange as (v: string) => void)(e.target.value)}
    />
  );
  /** A closed menu: its items are there to press, and not on screen. */
  const DropdownMenu = (p: P) => <div hidden>{p.children}</div>;
  const Listbox = (p: P) => (
    <ul>
      {(p.children as ReactElement[]).map((item) => (
        <li key={item.key}>
          <button
            type="button"
            onClick={() => (p.onAction as (k: unknown) => void)(item.key)}
          >
            {item}
          </button>
        </li>
      ))}
    </ul>
  );
  return {
    ...real,
    Button,
    Popover,
    PopoverTrigger,
    PopoverContent,
    Modal,
    ModalContent: Pass,
    Tabs,
    Tab: () => null,
    Select,
    SelectItem: () => null,
    Checkbox,
    Switch: Checkbox,
    RadioGroup,
    Radio,
    Input,
    Dropdown: Pass,
    DropdownTrigger: Pass,
    DropdownMenu,
    DropdownItem: Button,
    Listbox,
    ListboxItem: Pass,
    Spinner: () => null,
    addToast: (t: { title: string }) => {
      h.toasts.push(t.title);
      return "";
    },
  };
});

import {
  DEFAULT_PAPER,
  defaultRecipe,
  sheetSize,
  type PageSettings,
} from "../object/content/made-page";
import { ShareLiveRegion, WithShare } from "../object/share/share-menu";
import { PageShare } from "./page-share";
import { PageMenu } from "./page-door";
import { addLeaveHold } from "../object/content/leave-holds";
import { SourceChangedNote } from "./source-changed-note";

let host: HTMLDivElement;
let root: Root;

const mount = (ui: ReactNode) => act(() => root.render(ui));
const click = (el: Element | null | undefined) => {
  expect(el, "the control to press").toBeTruthy();
  return act(async () => {
    (el as HTMLElement).click();
  });
};
const type = (el: HTMLInputElement | HTMLSelectElement, value: string) =>
  act(async () => {
    const proto =
      el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(
      new Event(el instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
  });

const panel = () => host.querySelector("[role=dialog]")!;
const visible = (el: Element) => !el.closest("[hidden]");
/** What the rule counts, on screen in the panel. */
const controls = () =>
  [
    ...panel().querySelectorAll(
      "button, a[href], input, select, textarea, [role=radio], summary"
    ),
  ].filter(visible) as HTMLElement[];
const filled = () =>
  controls()
    .filter((c) => c.dataset.color === "primary")
    .map((c) => c.textContent);
const named = (text: string, within: Element = host) =>
  [...within.querySelectorAll("button, a, [role=radio], label > input")].find(
    (c) =>
      (c.tagName === "INPUT" ? c.parentElement! : c).textContent?.trim() ===
        text || c.getAttribute("aria-label") === text
  );
const select = (label: string) =>
  [...panel().querySelectorAll("label")]
    .find((l) => l.textContent?.startsWith(label))!
    .querySelector("select")!;
const preview = () =>
  panel()
    .querySelector("[data-made-page-preview] [data-frame]")
    ?.getAttribute("data-frame") ?? null;
/** The templates' small pictures, each the HTML it would run. */
const cards = () =>
  [...panel().querySelectorAll("[role=radiogroup] [data-frame]")].map((f) =>
    f.getAttribute("data-frame")!
  );

/** Counted against the rule: at most 15, ONE filled. */
const count = () => controls().length;

/** The panel, on its first step. */
async function open() {
  mount(
    <PageMenu
      documentId={DOC}
      title="Launch plan"
      workspaceId={SPACE}
      spaceName="Menteo"
    />
  );
  await click(named("Page"));
}

beforeEach(() => {
  setAmbientCatalogLocale("en");
  window.history.replaceState(null, "", `/open/document/${DOC}`);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  h.sent = [];
  h.make = "ok";
  h.source = { isError: false, data: undefined };
  h.refetched = 0;
  h.text = { isError: false };
  h.pages = { isError: false, list: [], loading: false };
  h.went = [];
  h.engine = "ok";
  h.people = [];
  h.pdfRunning = false;
  h.printed = [];
  h.stale = [];
  h.wide = true;
  h.lg = true;
  h.hold = null;
  h.resized.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return query.includes("1024") ? h.lg : h.wide;
    },
    addEventListener: (_: string, f: () => void) => h.resized.add(f),
    removeEventListener: (_: string, f: () => void) => h.resized.delete(f),
  }));
  h.released = null;
  h.body = "Lead words.\n\n## Goals\n\nShip it.\n";
  h.keepRefused = null;
  h.templates = { isError: false, list: [] };
  h.kept = [];
  h.removed = [];
  h.toasts = [];
  h.asked = [];
  h.published = [];
  h.publicCopy = {
    availability: "allowed",
    workspaceId: SPACE,
    canAllowInSpace: true,
    publicPagesOn: true,
    publication: null,
  };
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** On to the preview, where the settings are. */
async function openPreview() {
  await open();
  await click(named("Preview"));
}

const held = (over: Record<string, unknown> = {}) => ({
  pageId: PAGE,
  recipe: defaultRecipe("page"),
  mine: true,
  public: "off",
  pdf: false,
  changedAt: new Date(2026, 11, 26, 10, 0),
  ...over,
});

describe("the button", () => {
  it("is ONE filled Page button; nothing is made or asked by opening it", async () => {
    mount(
      <PageMenu
        documentId={DOC}
        title="Launch plan"
        workspaceId={SPACE}
        spaceName="Menteo"
      />
    );
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.map((b) => [b.textContent, b.dataset.color])).toEqual([
      ["Page", "primary"],
    ]);
    await click(buttons[0]);
    expect(panel()).toBeTruthy();
    expect(h.sent).toEqual([]);
    expect(h.asked).toEqual([]);
  });

  it("says a PDF is being made while the panel is closed, as Share's does", () => {
    h.pdfRunning = true;
    mount(
      <PageMenu
        documentId={DOC}
        title="Launch plan"
        workspaceId={SPACE}
        spaceName="Menteo"
      />
    );
    expect(
      [...host.querySelectorAll("button")].map((b) => b.textContent)
    ).toEqual(["Making the PDF…"]);
  });
});

describe("your pages first, when you made some", () => {
  const rows = () => [...panel().querySelectorAll("[data-your-pages] li")];

  it("none: straight to choosing, with no Share of a page that does not exist", async () => {
    await open();
    expect(panel().textContent).toContain("Step 1 of 2");
    expect(named("Share", panel())).toBeUndefined();
    expect(named("Share…", panel())).toBeUndefined();
  });

  it("yours to update, or make another; none is opened from here: 6 controls, ONE filled", async () => {
    h.pages.list = [
      held({ public: "live" }),
      // Somebody else's: a save of yours would not renew it.
      held({ pageId: "p2", recipe: defaultRecipe("slides"), mine: false }),
      held({ pageId: "p3", pdf: true, public: "unknown" }),
      held({
        pageId: "p4",
        recipe: { ...defaultRecipe("page"), template: "memo" },
      }),
    ];
    await open();
    expect(filled()).toEqual(["Make another"]);
    expect(rows().map((r) => r.textContent)).toEqual([
      "Page · Report26 Dec 2026, 10:00 · Anyone with the linkUpdate",
      "Page · Report26 Dec 2026, 10:00 · Laid out as a PDF · Not checked: whether it is publicUpdate",
      "Page · Memo26 Dec 2026, 10:00Update",
    ]);
    // The document switch opens them (`document-switch.tsx`), never two ways.
    expect(panel().querySelector("a")).toBeNull();
    // Three to update, as it is, another, Close.
    expect(count()).toBe(6);
    expect(h.sent).toEqual([]);
  });

  it("only somebody else's: straight to choosing", async () => {
    h.pages.list = [held({ mine: false })];
    await open();
    expect(panel().textContent).toContain("Step 1 of 2");
    await click(named("Close", panel()));
    await click(named("Page"));
    expect(panel().textContent).toContain("Step 1 of 2");
  });

  it("three of your own and more: 7 controls, and Show all", async () => {
    h.pages.list = ["report", "update", "blank", "onepager"].map(
      (template, i) =>
        held({
          pageId: `p${i}`,
          recipe: { ...defaultRecipe("page"), template },
        })
    );
    await open();
    expect(count()).toBe(7);
    expect(filled()).toEqual(["Make another"]);
    await click(named("Show all 4"));
    expect(rows()).toHaveLength(4);
  });

  it("Update opens that page's own settings, and Save says it updates", async () => {
    h.pages.list = [
      held({
        recipe: {
          ...defaultRecipe("page"),
          template: "update",
          settings: { ...defaultRecipe("page").settings, width: "wide" },
        },
      }),
    ];
    await open();
    await click(named("Update", panel()));
    expect(select("Width").value).toBe("wide");
    expect(filled()).toEqual(["Update the page"]);
    expect(panel().querySelector("[data-page-exists]")?.textContent).toContain(
      "keeps the earlier version"
    );
    expect(h.sent).toEqual([]);
  });

  it("Update on a PDF of before renews that very page; making another does not", async () => {
    h.pages.list = [held({ pageId: "old", pdf: true }), held()];
    await open();
    await click(rows()[0]!.querySelector("button"));
    expect(filled()).toEqual(["Update the page"]);
    await click(named("Update the page"));
    expect(h.sent).toEqual([
      expect.objectContaining({ type: "page", pageId: "old" }),
    ]);
    h.pages.list = [held({ pageId: "old", pdf: true })];
    await click(named("Page"));
    await click(named("Make another"));
    expect(panel().querySelector("[data-page-exists]")).toBeNull();
    await click(named("Preview"));
    await click(named("Save"));
    expect(h.sent[1]).not.toHaveProperty("pageId");
  });

  it("the page to update is gone meanwhile: said, and its pages are read again", async () => {
    h.make = "NOT_FOUND";
    h.pages.list = [held()];
    await open();
    await click(named("Update", panel()));
    const before = h.refetched;
    await click(named("Update the page"));
    expect(panel().querySelector("[role=alert]")?.textContent).toContain(
      "no longer there"
    );
    expect(h.refetched).toBeGreaterThan(before);
  });

  it("another of the same type and template says it updates, before and at Save", async () => {
    h.pages.list = [held()];
    await open();
    await click(named("Make another"));
    expect(panel().querySelector("[data-page-exists]")).toBeTruthy();
    await click(named("Update", panel()));
    expect(panel().querySelector("[data-page-exists]")).toBeNull();
    await click(named("Preview"));
    expect(filled()).toEqual(["Save"]);
    await click(named("Back"));
    await click(named("Report", panel()));
    await click(named("Preview"));
    expect(filled()).toEqual(["Update the page"]);
  });

  it("not read yet: waits; not read at all: said, and a page can still be made", async () => {
    h.pages.loading = true;
    await open();
    expect(count()).toBe(1);
    act(() => root.unmount());
    root = createRoot(host);
    h.pages = { isError: true, list: [], loading: false };
    await open();
    expect(panel().textContent).toContain("Couldn’t check the pages");
    await click(named("Try again", panel()));
    expect(h.refetched).toBeGreaterThan(0);
    await click(named("Preview"));
    expect(panel().textContent).toContain("Couldn’t check the pages");
    expect(filled()).toEqual(["Save"]);
  });

  it("opened again: its pages when it has some, else where the person was", async () => {
    await openPreview();
    await type(select("Width"), "wide");
    await click(named("Close", panel()));
    await click(named("Page"));
    expect(select("Width").value).toBe("wide");
    h.pages.list = [held()];
    await click(named("Close", panel()));
    await click(named("Page"));
    expect(rows()).toHaveLength(1);
    // What was chosen is still there.
    await click(named("Make another"));
    await click(named("Preview"));
    expect(select("Width").value).toBe("wide");
  });
});

describe("1, choose", () => {
  it("is a page or slides; a PDF is made from one, on its Share", async () => {
    await open();
    expect(
      [...panel().querySelectorAll("[role=tab]")].map((x) => x.textContent)
    ).toEqual(["Page", "Slides"]);
    expect(panel().textContent).not.toContain("PDF");
    expect(
      [...panel().querySelectorAll("[role=radio]")].map((x) => x.textContent)
    ).toEqual([
      "Start blank",
      "Report",
      "Update",
      "One-pager",
      "Memo",
      "Brief",
    ]);
  });

  it.each([
    ["Page", 11],
    ["Slides", 9],
  ])(
    "%s: %i controls, ONE filled, which is Preview",
    async (name, controls) => {
      await open();
      await click(named(name, panel()));
      expect(count()).toBe(controls);
      expect(filled()).toEqual(["Preview"]);
      // Its settings, and what it will look like, are the next step's.
      expect(preview()).toBeNull();
      expect(panel().querySelector("select")).toBeNull();
    }
  );

  it("each template is the document itself in it, still while settings change", async () => {
    await open();
    const drawn = cards();
    expect(drawn).toHaveLength(6);
    expect(new Set(drawn).size).toBe(6);
    for (const card of drawn) expect(card).toContain("Launch plan");
    await click(named("Preview"));
    await type(select("Theme"), "ink");
    await click(named("Back"));
    expect(cards()).toEqual(drawn);
  });

  it("the document could not be read: a template is still chosen by name", async () => {
    h.text = { isError: true };
    await open();
    expect(cards()).toEqual([]);
    await click(named("Memo", panel()));
    expect(
      panel().querySelector("[role=radio][aria-checked=true]")?.textContent
    ).toBe("Memo");
  });

  it("with pages already, and templates of one's own: 13", async () => {
    h.pages.list = [held({ recipe: defaultRecipe("slides") })];
    h.templates.list = [
      { id: "m1", name: "Weekly", recipe: defaultRecipe("page") },
    ];
    await open();
    await click(named("Make another"));
    expect(count()).toBe(13);
    await click(named("Back"));
    expect(named("Make another")).toBeTruthy();
  });

  it("Back from the preview keeps every choice", async () => {
    await open();
    await click(named("Slides", panel()));
    await click(named("Recap", panel()));
    await click(named("Preview"));
    await type(select("Theme"), "ink");
    await click(named("Back"));
    expect(
      panel().querySelector("[role=tab][aria-selected=true]")?.textContent
    ).toBe("Slides");
    expect(
      panel().querySelector("[role=radio][aria-checked=true]")?.textContent
    ).toBe("Recap");
    await click(named("Preview"));
    expect(select("Theme").value).toBe("ink");
  });
});

describe("the document as it is", () => {
  it("one quiet button away, and makes no page", async () => {
    await open();
    await click(named("Share the document as it is"));
    expect(h.asked.at(-1)).toBe(DOC);
    expect(filled()).toEqual(["Copy link"]);
    expect(panel().querySelector("[data-share-who]")?.textContent).toContain(
      "People in Menteo"
    );
    expect(panel().textContent).toContain("Download a copy");
    expect(count()).toBeLessThanOrEqual(15);
    expect(h.sent).toEqual([]);
    await click(named("Back"));
    expect(panel().textContent).toContain("Step 1 of 2");
  });

  it("with pages already it is there too, and not once one is chosen", async () => {
    h.pages.list = [held()];
    await open();
    expect(named("Share the document as it is")).toBeTruthy();
    await click(named("Update", panel()));
    expect(named("Share the document as it is")).toBeUndefined();
  });
});

describe("2, preview", () => {
  it.each(["Page", "Slides"])(
    "%s: 9 controls, ONE filled, which is Save, and Enlarge in sight",
    async (name) => {
      await open();
      await click(named(name, panel()));
      await click(named("Preview"));
      expect(panel().textContent).toContain("Step 2 of 2");
      expect(count()).toBe(9);
      expect(filled()).toEqual(["Save"]);
      expect(named("Enlarge")!.closest("[hidden]")).toBeNull();
      expect(preview()).toContain("Launch plan");
      expect(h.sent).toEqual([]);
    }
  );

  it("the preview is the page the pod would store, in the document's brand, reading nothing", async () => {
    await openPreview();
    expect(preview()).toContain("<h1>Launch plan</h1>");
    // Nobody is named until the person asks for it.
    expect(preview()).not.toContain("Camille Roy");
    await type(select("Cover"), "byline");
    expect(preview()).toContain("Camille Roy · 26 Dec 2026");
    const frame = panel().querySelector("[data-frame]")!;
    expect(frame.getAttribute("data-brand-of")).toBe(DOC);
    expect(frame.getAttribute("data-reads")).toBe("none");
    expect(frame.closest("[inert]")).toBeTruthy();
  });

  it("a template and a setting change the preview, and are what is made", async () => {
    await openPreview();
    const before = preview();
    await click(named("Back"));
    await click(named("Update", panel()));
    await click(named("Preview"));
    const update = preview();
    expect(update).not.toBe(before);
    await type(select("Width"), "wide");
    expect(preview()).not.toBe(update);
    await type(select("Cover"), "none");
    expect(preview()).not.toContain('class="cover"');
    await click(named("Save"));
    expect(h.sent).toEqual([
      {
        documentId: DOC,
        type: "page",
        template: "update",
        settings: {
          theme: "paper",
          width: "wide",
          cover: "none",
          contents: false,
        },
        lang: "en",
        replaceEdits: false,
      },
    ]);
  });

  it("shows no code: the document's facts are the full page's", async () => {
    await openPreview();
    expect(panel().textContent).not.toContain("{{");
  });

  it("on a phone: a sheet, with the same step and Save", async () => {
    h.wide = false;
    await openPreview();
    // Not the popover beside the button.
    expect(host.querySelector("[data-trigger]")).toBeNull();
    expect(host.querySelectorAll("[role=dialog]")).toHaveLength(1);
    expect(count()).toBe(9);
    expect(filled()).toEqual(["Save"]);
    await click(named("Close", panel()));
    expect(host.querySelector("[role=dialog]")).toBeNull();
    await click(named("Page"));
    expect(panel().textContent).toContain("Step 2 of 2");
  });

  it("slides say what they leave out, until Speaker notes shows it", async () => {
    h.body = "## Goals\n\nNote: keep this.\n\nNotes: say it slowly.\n";
    await openPreview();
    expect(panel().querySelector("[data-notes-left-out]")).toBeNull();
    await click(named("Back"));
    await click(named("Slides", panel()));
    await click(named("Preview"));
    expect(
      panel().querySelector("[data-notes-left-out]")?.textContent
    ).toContain("A paragraph that starts with “Notes:” is left off");
    expect(preview()).toContain("Note: keep this.");
    await click(named("Speaker notes", panel()));
    expect(panel().querySelector("[data-notes-left-out]")).toBeNull();
    expect(preview()).toContain("say it slowly");
  });

  it("a document that could not be read is said, with Try again", async () => {
    h.text = { isError: true };
    await openPreview();
    expect(panel().textContent).toContain("Couldn’t read the document");
    expect(preview()).toBeNull();
    await click(named("Try again", panel()));
    expect(h.refetched).toBeGreaterThan(0);
  });
});

describe("my templates", () => {
  it("naming takes the foot: ONE filled, and it is kept with its recipe", async () => {
    await openPreview();
    await click(named("Save as my template"));
    expect(filled()).toEqual(["Save"]);
    expect(controls().length).toBeLessThanOrEqual(15);
    await type(
      panel().querySelector<HTMLInputElement>(
        "input[aria-label='Template name']"
      )!,
      " Weekly "
    );
    await click(named("Save", panel()));
    expect(h.kept).toEqual([{ name: "Weekly", ...defaultRecipe("page") }]);
    expect(h.toasts).toEqual(["Saved as your template: Weekly"]);
    expect(filled()).toEqual(["Save"]);
  });

  const wide = {
    ...defaultRecipe("page"),
    settings: { ...defaultRecipe("page").settings, width: "wide" },
  };

  it("one shows with its type only, brings its settings, and can be removed", async () => {
    h.templates.list = [
      { id: "m1", name: "Weekly", recipe: wide },
      { id: "m2", name: "Deck", recipe: defaultRecipe("slides") },
    ];
    await openPreview();
    expect(named("My template: Deck")).toBeUndefined();
    await click(named("My template: Weekly"));
    expect(select("Width").value).toBe("wide");
    await click(named("Remove my template “Weekly”"));
    expect(h.removed).toEqual([{ id: "m1" }]);
  });

  it("24 of them, or a failed read, add no control to the panel", async () => {
    h.templates.list = Array.from({ length: 24 }, (_, i) => ({
      id: `m${i}`,
      name: `T${i}`,
      recipe: wide,
    }));
    await openPreview();
    expect(count()).toBe(9);
    act(() => root.unmount());
    root = createRoot(host);
    h.templates = { isError: true, list: [] };
    await openPreview();
    expect(count()).toBe(9);
    // Said, never drawn as none.
    await click(named("Couldn’t read your own templates. Try again"));
    expect(h.refetched).toBeGreaterThan(0);
  });

  it("at the most they can keep: says to remove one, not that it broke", async () => {
    h.keepRefused = "PRECONDITION_FAILED";
    await openPreview();
    await click(named("Save as my template"));
    await type(
      panel().querySelector<HTMLInputElement>(
        "input[aria-label='Template name']"
      )!,
      "One more"
    );
    await click(named("Save", panel()));
    expect(h.toasts[0]).toContain("Remove one first");
    // The name is still there to keep once one is removed.
    expect(filled()).toEqual(["Save"]);
  });
});

describe("Ask AI", () => {
  it("hands over a request that names the document and what is being made", async () => {
    const copied: string[] = [];
    vi.stubGlobal("navigator", {
      clipboard: { writeText: async (s: string) => void copied.push(s) },
    });
    await openPreview();
    await click(named("Ask AI"));
    expect(copied[0]).toContain("“Launch plan”");
    expect(copied[0]).toContain(`/open/document/${DOC}`);
    expect(copied[0]).toContain("Report");
    expect(h.toasts).toEqual(["Request copied. Paste it to your AI."]);
  });
});

describe("the focus", () => {
  const focused = () => document.activeElement?.textContent;

  it("follows each step to its title, whose button is gone", async () => {
    await open();
    expect(focused()).toBe("ChooseStep 1 of 2");
    await click(named("Preview"));
    expect(focused()).toBe("Page · ReportStep 2 of 2");
    await click(named("Save as my template"));
    await click(named("Cancel", panel()));
    expect(focused()).toBe("Page · ReportStep 2 of 2");
    expect(panel().contains(document.activeElement)).toBe(true);
  });
});

describe("Save", () => {
  const back = () =>
    act(async () => {
      window.history.back();
      await new Promise((r) => setTimeout(r, 30));
    });
  const problem = () =>
    panel()
      .querySelector("[data-save-problem]")
      ?.getAttribute("data-save-problem") ?? null;

  it("opens the page itself; Back from it is the document, with no step left open", async () => {
    await openPreview();
    await click(named("Save"));
    expect(h.sent).toHaveLength(1);
    expect(h.went).toEqual([["push", `/open/document/${PAGE}`]]);
    expect(host.querySelector("[role=dialog]")).toBeNull();
    await back();
    expect(window.location.pathname).toBe(`/open/document/${DOC}`);
    expect(window.location.search).toBe("");
    expect(host.querySelector("[role=dialog]")).toBeNull();
    // Saving publishes nothing.
    expect(h.published).toEqual([]);
  });

  it("while it is saved: pressed once, and the settings wait", async () => {
    h.make = "waits";
    await openPreview();
    await click(named("Save"));
    expect(panel().querySelector("[role=status]")?.textContent).toContain(
      "Launch plan"
    );
    expect(select("Width").closest("[inert]")).toBeTruthy();
    const save = named("Save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    save.click();
    expect(h.sent).toHaveLength(1);
    expect(count()).toBe(9);
    await act(async () => h.answer("ok"));
    expect(h.went).toHaveLength(1);
    // The PDF step reads the page there: not the one of before.
    expect(h.stale).toEqual([{ documentId: PAGE }]);
  });

  it("the panel closed meanwhile: said, and nobody is taken anywhere", async () => {
    h.make = "waits";
    await openPreview();
    await click(named("Save"));
    await click(named("Close", panel()));
    await act(async () => h.answer("ok"));
    expect(h.went).toEqual([]);
    expect(h.toasts[0]).toContain("The page is saved");
  });

  it("another page picked before the answer: its yes is never for that one", async () => {
    h.make = "waits";
    h.pages.list = [held({ pageId: "a" }), held({ pageId: "b" })];
    await open();
    const update = (row: number) =>
      click(panel().querySelectorAll("[data-your-pages] li button")[row]);
    await update(0);
    await click(named("Update the page"));
    await click(named("Back"));
    await click(named("Back"));
    await update(1);
    await act(async () => h.answer("CONFLICT"));
    // Page a's edits: nothing here offers to replace page b's.
    expect(named("Replace the changes")).toBeUndefined();
    expect(filled()).toEqual(["Update the page"]);
    h.make = "ok";
    await click(named("Update the page"));
    expect(h.sent.map((m) => [m.pageId, m.replaceEdits])).toEqual([
      ["a", false],
      ["b", false],
    ]);
  });

  it("it failed meanwhile: said, and the panel reopens on the reason", async () => {
    h.make = "waits";
    h.pages.list = [held()];
    await open();
    await click(named("Update", panel()));
    await click(named("Update the page"));
    await click(named("Close", panel()));
    await act(async () => h.answer("FORBIDDEN"));
    expect(h.toasts).toEqual(["The page wasn’t saved. Open Page to see why."]);
    await click(named("Page"));
    expect(panel().textContent).toContain("Step 2 of 2");
    expect(panel().querySelector("[role=alert]")).toBeTruthy();
  });

  it("waits until the pod said which pages exist: none is overwritten unsaid", async () => {
    await openPreview();
    h.pages.loading = true;
    await type(select("Width"), "wide");
    expect((named("Save") as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    ["INTERNAL_SERVER_ERROR", "Nothing was changed"],
    ["FORBIDDEN", "can’t make a page in this document’s space"],
  ] as const)(
    "%s: stays on the preview, with the reason and the settings",
    async (code, reason) => {
      h.make = code;
      await openPreview();
      await type(select("Width"), "wide");
      await click(named("Save"));
      expect(h.went).toEqual([]);
      expect(panel().querySelector("[role=alert]")?.textContent).toContain(
        reason
      );
      expect(select("Width").value).toBe("wide");
      expect(count()).toBe(9);
      expect(filled()).toEqual(["Save"]);
      h.make = "ok";
      await click(named("Save"));
      expect(h.went).toHaveLength(1);
    }
  );

  it("changed by hand: warned about that page alone, and replaced only on that yes", async () => {
    h.make = "CONFLICT";
    h.pages.list = [held()];
    await open();
    await click(named("Update", panel()));
    await click(named("Update the page"));
    expect(problem()).toBe("replace");
    expect(panel().querySelector("[role=alert]")?.textContent).toContain(
      "replaces those changes"
    );
    expect(filled()).toEqual(["Replace the changes"]);
    expect(count()).toBe(9);
    // Other settings: the yes is gone, and that nothing was saved is said.
    await type(select("Width"), "wide");
    expect(problem()).toBe("moved");
    expect(filled()).toEqual(["Update the page"]);
    // Another template is another page.
    await click(named("Back"));
    await click(named("Update", panel()));
    await click(named("Preview"));
    expect(named("Replace the changes")).toBeUndefined();
    // Back on the very one: the same warning, and its yes.
    await click(named("Back"));
    await click(named("Report", panel()));
    await click(named("Preview"));
    await type(select("Width"), "narrow");
    expect(filled()).toEqual(["Replace the changes"]);
    await click(named("Replace the changes"));
    expect(h.sent.map((m) => [m.template, m.replaceEdits])).toEqual([
      ["report", false],
      ["report", true],
    ]);
    expect(h.went).toEqual([["push", `/open/document/${PAGE}`]]);
  });
});

describe("Share, on the page", () => {
  const LIVE = {
    live: true,
    publishedAt: "2026-12-20T10:00:00Z",
    hasToken: true,
  };
  const people = (n: number, over: Record<string, unknown> = {}) =>
    Array.from({ length: n }, (_, i) => ({
      shareId: `s${i}`,
      email: `p${i}@x.io`,
      name: null,
      status: "joined",
      ...over,
    }));
  const who = () => panel().querySelector("[data-share-who]")!;
  const openPageShare = async (
    recipe = defaultRecipe("page"),
    paper: PageSettings | null = null,
    views?: string[]
  ) => {
    mount(
      <WithShare documentId={PAGE} webPage>
        {(share) => (
          <>
            <ShareLiveRegion share={share} />
            <PageShare
              share={share}
              pageId={PAGE}
              made={{ sourceId: DOC, recipe, paper, views }}
              workspaceId={SPACE}
              spaceName="Menteo"
            />
          </>
        )}
      </WithShare>
    );
    await click(named("Share"));
  };

  it("is the page's ONE filled button, in sight at every width; opening it asks about this page", async () => {
    await openPageShare();
    const button = host.querySelector<HTMLElement>("[data-trigger] button")!;
    expect(button.dataset.color).toBe("primary");
    expect(button.className).not.toMatch(/hidden/);
    expect(h.asked.at(-1)).toBe(PAGE);
    expect(who().textContent).toContain("People in Menteo");
    expect(h.published).toEqual([]);
  });

  it("says which titles a reader sees of the page's Synap views", async () => {
    await openPageShare(undefined, null, ["Bookings", "Staff"]);
    expect(panel().querySelector("[data-shown-views]")!.textContent).toContain(
      "each Synap view or item: Bookings, Staff"
    );
  });

  it("says nothing of views on a page without any", async () => {
    await openPageShare();
    expect(panel().querySelector("[data-shown-views]")).toBeNull();
  });

  it("everything the panel's Share step did: link, one person, end date, public copy, PDF and the other files", async () => {
    await openPageShare();
    expect(named("Copy link", panel())).toBeTruthy();
    expect(named("Create a public link", panel())).toBeTruthy();
    expect(panel().textContent).toContain("Download a copy");
    expect(named("PDF", panel())).toBeTruthy();
    const email = panel().querySelector<HTMLInputElement>(
      "[aria-label='Email address']"
    )!;
    await type(email, "a@x.io");
    expect(panel().querySelector("input[type=date]")).toBeTruthy();
    expect(named("Invite", panel())).toBeTruthy();
    // On a phone too: nothing of it waits for a wider window.
    expect(panel().innerHTML).not.toMatch(
      /(?:max-)?(?:sm|md|lg):(?:hidden|flex|block)/
    );
  });

  const STORED =
    "<!doctype html><html><head></head><body><main><p>My own words</p></main></body></html>";

  it("PDF: the page as it is stored, on the paper chosen, looked at before it is made", async () => {
    h.body = STORED;
    await openPageShare();
    await click(named("PDF", panel()));
    expect(document.activeElement?.textContent).toBe("Make a PDF");
    // Back, Make, and three paper choices; the rest of Share waits.
    const shown = controls().filter((c) => !c.closest('[class~="hidden"]'));
    expect(shown).toHaveLength(5);
    expect(
      shown
        .filter((c) => c.dataset.color === "primary")
        .map((c) => c.textContent)
    ).toEqual(["Make the PDF"]);
    expect(preview()).toContain("My own words");
    expect(preview()).toContain("size:A4");
    await type(select("Paper"), "letter-landscape");
    await type(select("Header"), "numbers");
    expect(preview()).toContain("size:letter landscape");
    expect(h.printed).toEqual([]);
    await click(named("Make the PDF"));
    expect(h.printed).toEqual([
      {
        documentId: PAGE,
        paper: {
          paper: "letter-landscape",
          margins: "normal",
          header: "numbers",
        },
      },
    ]);
    // Back in Share, with the keyboard still in it.
    expect(panel().querySelector("[data-pdf-step]")).toBeNull();
    expect(panel().contains(document.activeElement)).toBe(true);
    expect(filled()).toEqual([]);
  });

  it.each(["a4", "a4-landscape", "letter", "letter-landscape"])(
    "%s: the whole sheet is in sight, on a phone too",
    async (size) => {
      h.body = STORED;
      await openPageShare();
      await click(named("PDF", panel()));
      await type(select("Paper"), size);
      const box = panel().querySelector<HTMLElement>(
        "[data-made-page-preview]"
      )!;
      const scale = Number(/scale\(([\d.]+)\)/.exec(box.innerHTML)![1]);
      const sheet = sheetSize({ ...DEFAULT_PAPER, paper: size });
      const drawn = box.firstElementChild as HTMLElement;
      // The whole sheet, and room for it beside its ground.
      expect(parseFloat(drawn.style.height) / scale).toBeCloseTo(sheet.height);
      expect(parseFloat(drawn.style.width) / scale).toBeCloseTo(sheet.width);
      expect(parseFloat(drawn.style.width)).toBeLessThanOrEqual(304);
    }
  );

  it("turning the phone keeps the paper chosen, and the sheet", async () => {
    h.wide = false;
    h.body = STORED;
    await openPageShare();
    await click(named("PDF", panel()));
    await type(select("Paper"), "letter");
    h.wide = true;
    await act(async () => h.resized.forEach((f) => f()));
    expect(host.querySelectorAll("[role=dialog]")).toHaveLength(1);
    expect(select("Paper").value).toBe("letter");
    // Opened again, it is where the window has room for it.
    await click(named("Close", panel()));
    expect(host.querySelector("[data-trigger]")).toBeTruthy();
  });

  it("on a phone: a sheet with its own Close, and every section", async () => {
    h.wide = false;
    await openPageShare();
    expect(named("Close", panel())).toBeTruthy();
    expect(named("Copy link", panel())).toBeTruthy();
    expect(filled()).toEqual([]);
    await click(named("PDF", panel()));
    expect(named("Make the PDF")).toBeTruthy();
    await click(named("Close", panel()));
    expect(host.querySelector("[role=dialog]")).toBeNull();
  });

  it("PDF of slides: one a page, no paper to choose", async () => {
    h.body = STORED;
    await openPageShare(defaultRecipe("slides"));
    await click(named("PDF", panel()));
    expect(panel().querySelector("select")).toBeNull();
    expect(panel().textContent).toContain("One slide a page.");
    expect(preview()).toContain("My own words");
    // As it prints: light, on white, whatever the console wears.
    expect(preview()).toContain("--synap-background:#fff");
    expect(preview()).not.toContain("@page");
    await click(named("Make the PDF"));
    expect(h.printed).toEqual([{ documentId: PAGE }]);
  });

  it("a PDF of before starts on the paper it was laid out for", async () => {
    h.body = STORED;
    await openPageShare(defaultRecipe("page"), {
      ...DEFAULT_PAPER,
      margins: "wide",
    });
    await click(named("PDF", panel()));
    expect(select("Margins").value).toBe("wide");
  });

  it("a page with a release: that is what is shown, and what is made is said", async () => {
    h.body = STORED;
    h.released = STORED.replace("My own words", "What was agreed");
    await openPageShare();
    await click(named("PDF", panel()));
    expect(preview()).toContain("What was agreed");
    expect(preview()).not.toContain("My own words");
    expect(panel().textContent).toContain("Made from its release");
  });

  it("no PDF can be made here: said in Share, with nothing to set", async () => {
    h.engine = "off";
    await openPageShare();
    expect(panel().textContent).toContain("PDFs aren’t made here");
    expect(named("PDF", panel())).toBeUndefined();
  });

  it("can be published, and the once-shown link outlives the popover", async () => {
    await openPageShare();
    h.publicCopy = { ...h.publicCopy, publication: LIVE };
    await click(named("Create a public link"));
    expect(h.published).toEqual([
      {
        resourceType: "document",
        resourceId: PAGE,
        shown: { versionId: "v1", pageFingerprint: "f1" },
      },
    ]);
    expect(who().getAttribute("data-share-who")).toBe("anyone");
    expect(named("Copy public link")).toBeTruthy();
    await click(host.querySelector("[data-trigger]"));
    expect(host.querySelector("[role=dialog]")).toBeNull();
    await click(named("Share"));
    expect(named("Copy public link")).toBeTruthy();
  });

  it("published before: said public, and can be stopped", async () => {
    h.publicCopy = { ...h.publicCopy, publication: LIVE };
    await openPageShare();
    expect(who().getAttribute("data-share-who")).toBe("anyone");
    expect(named("Stop sharing", panel())).toBeTruthy();
  });

  it("says who has it by name, and who is only invited", async () => {
    h.people = [
      { shareId: "s1", email: "a@x.io", name: "Ana", status: "joined" },
      { shareId: "s2", email: "b@x.io", name: null, status: "invited" },
      { shareId: "s3", email: "c@x.io", name: null, status: "expired" },
    ];
    await openPageShare();
    expect(who().textContent).toContain(
      "People in Menteo, and 1 person you shared it with"
    );
    expect(who().textContent).toContain("1 person is invited");
  });

  it.each([
    ["not published", null, 0, 5],
    ["not published, shared with two people", null, 2, 7],
    ["public, shared with two people", "live", 2, 8],
  ])(
    "%s: %i controls, none filled until somebody is named",
    async (_, live, n, expected) => {
      h.people = people(n);
      if (live) h.publicCopy = { ...h.publicCopy, publication: LIVE };
      await openPageShare();
      expect(count()).toBe(expected);
      expect(filled()).toEqual([]);
    }
  );

  it("the fullest: public, many people, six other public pages: 15 at most, whatever is under way", async () => {
    // The space's owner, who may also turn public links off.
    h.publicCopy = {
      ...h.publicCopy,
      publication: LIVE,
      canTurnOffInSpace: true,
    };
    h.people = people(5, { expiresAt: new Date(2099, 5, 1) });
    h.pages.list = Array.from({ length: 6 }, (_, i) =>
      held({ pageId: `o${i}`, mine: false, public: "live" })
    );
    await openPageShare();
    const email = () =>
      panel().querySelector<HTMLInputElement>("[aria-label='Email address']")!;
    const counts: Record<string, number> = { atRest: count() };
    expect(named("Turn them off", panel())).toBeTruthy();
    // A link just handed out has its own button, whatever comes after.
    await click(named("Update the copy", panel()));
    expect(named("Copy public link", panel())).toBeTruthy();
    counts.linkHeld = count();
    await type(email(), "p0@x.io");
    counts.inviting = count();
    expect(filled()).toEqual(["Invite"]);
    await click(named("Invite", panel()));
    counts.linkGiven = count();
    await click(named("Copy invite link", panel()));
    counts.linkByHand = count();
    await click(
      [...panel().querySelectorAll("[hidden] button")].find(
        (x) => x.textContent === "Stop sharing"
      )
    );
    counts.stopping = count();
    expect(counts).toEqual({
      atRest: 13,
      linkHeld: 14,
      inviting: 15,
      linkGiven: 15,
      linkByHand: 15,
      stopping: 15,
    });
    expect(filled()).toEqual([]);
  });

  it("names every other public page of the document, with a door to each, never this one", async () => {
    h.pages.list = [
      held({ public: "live" }),
      held({
        pageId: "p2",
        recipe: defaultRecipe("slides"),
        public: "live",
      }),
      held({ pageId: "p3", mine: false }),
      held({ pageId: "p4", mine: false, public: "unknown" }),
    ];
    await openPageShare();
    expect(
      [...panel().querySelectorAll("[data-other-public-pages] a")].map((x) => [
        x.getAttribute("href"),
        x.textContent,
      ])
    ).toEqual([["/open/document/p2", "Slides · Pitch"]]);
    // One the pod will not speak for is said, not passed over.
    expect(panel().textContent).toContain("couldn’t be checked");
  });

  it("the other pages could not be read: said, with Try again", async () => {
    h.pages.isError = true;
    await openPageShare();
    expect(panel().textContent).toContain("Couldn’t check the pages");
    await click(named("Try again", panel()));
    expect(h.refetched).toBe(1);
  });

  it("beside Publish: whether the writer's name and the date are in it", async () => {
    await openPageShare();
    expect(panel().textContent).toContain("name and the date are left out");
    act(() => root.unmount());
    root = createRoot(host);
    const recipe = defaultRecipe("page");
    await openPageShare({
      ...recipe,
      settings: { ...recipe.settings, cover: "byline" },
    });
    expect(panel().textContent).toContain("shows the writer’s name");
  });
});

describe("the full page", () => {
  const full = () => host.querySelector("[data-full-page]");
  /** The browser's history answers a moment later. */
  const settled = (go: () => void) =>
    act(async () => {
      go();
      await new Promise((r) => setTimeout(r, 30));
    });
  const press = (name: string) =>
    settled(() => (named(name) as HTMLElement).click());
  const mountDoor = () =>
    mount(
      <PageMenu
        documentId={DOC}
        title="Launch plan"
        workspaceId={SPACE}
        spaceName="Menteo"
      />
    );
  const openFull = async () => {
    await openPreview();
    await click(named("Enlarge"));
    expect(full()).toBeTruthy();
  };

  /** On a wide window, or a narrow one; a place in the list is a door, not a control. */
  const counted = (hiddenAt: "lg" | "max-lg") =>
    controls().filter(
      (c) =>
        c.getAttribute("role") !== "option" &&
        !c.closest(`[class~="${hiddenAt}:hidden"]`)
    );
  const wide = () => counted("lg");
  const narrow = () => counted("max-lg");
  const places = () => [
    ...panel().querySelectorAll<HTMLElement>("[role=option]"),
  ];
  const place = () =>
    places().find((o) => o.getAttribute("aria-selected") === "true")
      ?.textContent;

  it.each([
    ["Page", 15],
    ["Slides", 13],
  ])(
    "%s: %i controls, ONE filled, a preview to scroll",
    async (name, count) => {
      await openFull();
      await click(named(name, panel()));
      // Instead of the panel, never over it.
      expect(host.querySelectorAll("[role=dialog]")).toHaveLength(1);
      expect(wide()).toHaveLength(count);
      expect(filled()).toEqual(["Save"]);
      expect(preview()).toContain("Launch plan");
      expect(
        panel().querySelector("[data-frame]")!.closest("[inert]")
      ).toBeNull();
      expect(h.sent).toEqual([]);
      expect(h.asked).toEqual([]);
    }
  );

  it("is the panel's settings, both ways, and only Save makes anything", async () => {
    await open();
    await click(named("Update", panel()));
    await click(named("Preview"));
    await type(select("Width"), "wide");
    await click(named("Enlarge"));
    expect(full()).toBeTruthy();
    expect(select("Width").value).toBe("wide");
    expect(
      panel().querySelector("[role=radio][aria-checked=true]")?.textContent
    ).toBe("Update");
    await type(select("Cover"), "none");
    await press("Back to document");
    expect(full()).toBeNull();
    // The panel is there again, as the full page left it.
    expect(select("Cover").value).toBe("none");
    expect(h.sent).toEqual([]);
    await click(named("Save"));
    expect(h.sent).toEqual([
      expect.objectContaining({
        template: "update",
        settings: {
          theme: "paper",
          width: "wide",
          cover: "none",
          contents: false,
        },
      }),
    ]);
  });

  it("the address follows the settings in place, so one Back leaves it", async () => {
    await openPreview();
    const entries = window.history.length;
    await click(named("Enlarge"));
    expect(window.location.search).toBe("?make=page.report");
    const frame = panel().querySelector("[data-frame]")!;
    await type(select("Width"), "wide");
    // Another page is another frame: a frame handed new HTML may add an entry.
    expect(frame.isConnected).toBe(false);
    await click(named("Slides", panel()));
    await click(named("Recap", panel()));
    expect(window.location.search).toBe("?make=slides.recap");
    expect(window.history.length).toBeLessThanOrEqual(entries + 1);
    await settled(() => window.history.back());
    expect(full()).toBeNull();
    expect(window.location.search).toBe("");
    expect(panel().textContent).toContain("Slides · Recap");
  });

  const forward = () => settled(() => window.history.forward());

  it("Save there opens the page in its place: Back is the document, not the full page", async () => {
    await openFull();
    await type(select("Width"), "wide");
    await press("Save");
    expect(h.went).toEqual([["replace", `/open/document/${PAGE}`]]);
    await settled(() => window.history.back());
    expect(window.location.pathname).toBe(`/open/document/${DOC}`);
    expect(window.location.search).toBe("");
    expect(full()).toBeNull();
    expect(host.querySelector("[role=dialog]")).toBeNull();
  });

  it("while the page opens, Save cannot be pressed again", async () => {
    function Route() {
      const [to, go] = useState<Promise<void> | null>(null);
      h.hold = go;
      if (to) use(to);
      return null;
    }
    mount(
      <>
        <PageMenu
          documentId={DOC}
          title="Launch plan"
          workspaceId={SPACE}
          spaceName="Menteo"
        />
        <Suspense fallback={null}>
          <Route />
        </Suspense>
      </>
    );
    await click(named("Page"));
    await click(named("Preview"));
    await click(named("Enlarge"));
    await press("Save");
    expect(h.went).toHaveLength(1);
    expect((named("Save") as HTMLButtonElement).disabled).toBe(true);
    await press("Save");
    expect(h.sent).toHaveLength(1);
  });

  it("the same when the person came by its address", async () => {
    window.history.replaceState(
      null,
      "",
      `/open/document/${DOC}?make=page.memo`
    );
    mountDoor();
    await press("Save");
    expect(h.sent).toHaveLength(1);
    expect(h.went).toEqual([["push", `/open/document/${PAGE}`]]);
    await settled(() => window.history.back());
    expect(window.location.pathname).toBe(`/open/document/${DOC}`);
    expect(window.location.search).toBe("");
    expect(full()).toBeNull();
  });

  it("a save that failed there stays, with the reason, on a phone too", async () => {
    h.make = "INTERNAL_SERVER_ERROR";
    await openFull();
    await press("Save");
    expect(full()).toBeTruthy();
    expect(h.went).toEqual([]);
    const alert = panel().querySelector("[role=alert]")!;
    expect(alert.textContent).toContain("Nothing was changed");
    expect(alert.closest('[class~="max-lg:hidden"]')).toBeNull();
    expect(wide()).toHaveLength(15);
    expect(filled()).toEqual(["Save"]);
  });

  it("Forward over changed by hand: the yes is for that page alone", async () => {
    h.make = "CONFLICT";
    await openFull();
    await settled(() => window.history.back());
    await click(named("Save"));
    expect(named("Replace the changes")).toBeTruthy();
    await forward();
    expect(filled()).toEqual(["Replace the changes"]);
    await click(named("Update", panel()));
    await settled(() => window.history.back());
    expect(named("Replace the changes")).toBeUndefined();
    // The other page is asked about by itself, before anything is replaced.
    await click(named("Save"));
    expect(h.sent.map((m) => [m.template, m.replaceEdits])).toEqual([
      ["report", false],
      ["update", false],
    ]);
    expect(named("Replace the changes")).toBeTruthy();
  });

  it("a save refused while the settings move: both places say nothing was saved", async () => {
    const line = () => panel().textContent!.includes("Nothing was saved");
    h.make = "waits";
    await openFull();
    await settled(() => window.history.back());
    await click(named("Save"));
    await forward();
    await type(select("Width"), "wide");
    expect(line()).toBe(false);
    await act(async () => h.answer("CONFLICT"));
    expect(line()).toBe(true);
    // One line, no control.
    expect(wide()).toHaveLength(15);
    await settled(() => window.history.back());
    expect(line()).toBe(true);
    expect(count()).toBe(9);
    // The next try is a new one.
    h.make = "waits";
    await click(named("Save"));
    expect(line()).toBe(false);
  });

  it("two Escs before the browser went back leave the full page once", async () => {
    await openFull();
    const went = vi.spyOn(window.history, "back");
    const esc = () =>
      void select("Width").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    await settled(() => {
      esc();
      esc();
    });
    expect(went).toHaveBeenCalledTimes(1);
    expect(full()).toBeNull();
    // Opened again, it can be left again.
    await forward();
    await settled(esc);
    expect(went).toHaveBeenCalledTimes(2);
    expect(full()).toBeNull();
    went.mockRestore();
  });

  it("Forward over a closed panel: Back still leads to the preview", async () => {
    await openFull();
    await settled(() => window.history.back());
    await click(named("Close", panel()));
    expect(host.querySelector("[role=dialog]")).toBeNull();
    await forward();
    expect(full()).toBeTruthy();
    await press("Back to document");
    expect(full()).toBeNull();
    expect(panel().textContent).toContain("Step 2 of 2");
  });

  it("after a reload, Back to document leaves no second entry of it", async () => {
    await openFull();
    const entries = window.history.length;
    await type(select("Width"), "wide");
    // The page is gone and comes back; its history entry is the browser's.
    act(() => root.unmount());
    root = createRoot(host);
    mountDoor();
    expect(full()).toBeTruthy();
    const went = vi.spyOn(window.history, "back");
    await press("Back to document");
    expect(went).toHaveBeenCalledTimes(1);
    went.mockRestore();
    expect(full()).toBeNull();
    expect(window.location.search).toBe("");
    expect(window.history.length).toBe(entries);
  });

  it("nothing in the preview is a link, in the full page or the panel", async () => {
    h.body =
      "See [the plan](https://example.com/plan).\n\n## Goals\n\nA.\n\n## Next\n\nB.\n";
    await openPreview();
    expect(preview()).toContain("the plan</a>");
    expect(preview()).not.toMatch(/<a [^>]*href/);
    await click(named("Enlarge"));
    await click(named("Contents", panel()));
    // A report's contents are links in the made page.
    expect(preview()).toContain("Goals</a>");
    expect(preview()).not.toMatch(/<a [^>]*href/);
  });

  it("a reload opens it as it was, and Back to document still leaves it", async () => {
    window.history.replaceState(
      null,
      "",
      `/open/document/${DOC}?make=slides.recap.notes_true`
    );
    mountDoor();
    expect(full()).toBeTruthy();
    expect(
      panel().querySelector("[role=radio][aria-checked=true]")?.textContent
    ).toBe("Recap");
    expect(
      panel().querySelector<HTMLInputElement>("input[type=checkbox]")!.checked
    ).toBe(true);
    expect(h.sent).toEqual([]);
    await press("Back to document");
    expect(full()).toBeNull();
    expect(window.location.search).toBe("");
    expect(panel().textContent).toContain("Step 2 of 2");
  });

  it("a reload keeps the page that was picked to update, and never in the address", async () => {
    h.pages.list = [held({ pageId: "old", pdf: true })];
    await open();
    await click(named("Update", panel()));
    await click(named("Enlarge"));
    await type(select("Width"), "wide");
    expect(window.location.href).not.toContain("old");
    act(() => root.unmount());
    root = createRoot(host);
    mountDoor();
    expect(filled()).toEqual(["Update the page"]);
    await press("Update the page");
    expect(h.sent).toEqual([expect.objectContaining({ pageId: "old" })]);
  });

  it("an address that cannot be read opens on the defaults, and is put right", () => {
    window.history.replaceState(
      null,
      "",
      `/open/document/${DOC}?make=slides.recap.theme_plaid`
    );
    mountDoor();
    expect(
      panel().querySelector("[role=radio][aria-checked=true]")?.textContent
    ).toBe("Pitch");
    expect(window.location.search).toBe("?make=slides.pitch");
    expect(h.sent).toEqual([]);
  });

  it("a narrow window: the preview, and the settings behind one button", async () => {
    h.lg = false;
    await openFull();
    // Back, the two types, Settings, More, Save.
    expect(narrow()).toHaveLength(6);
    expect(named("Settings")?.getAttribute("aria-expanded")).toBe("false");
    await click(named("Settings"));
    expect(named("Settings")?.getAttribute("aria-expanded")).toBe("true");
    expect(narrow()).toHaveLength(10);
    // The templates are not there, not only out of sight: each runs a frame.
    expect(host.querySelectorAll("[data-frame]")).toHaveLength(1);
    await click(named("Settings"));
    // The name is typed there, so it is shown for that.
    await click(named("Save as my template"));
    expect(
      narrow().some((c) => c.getAttribute("aria-label") === "Template name")
    ).toBe(true);
    expect(narrow().length).toBeLessThanOrEqual(15);
  });

  /** A frame in the preview's box, as the mocked one is none. */
  const fakeFrame = () => {
    const frame = document.createElement("iframe");
    panel().querySelector("[data-made-page-preview]")!.append(frame);
    const asked: unknown[] = [];
    frame.contentWindow!.postMessage = ((m: unknown) =>
      void asked.push(m)) as typeof window.postMessage;
    const posts = (
      data: unknown,
      over: { origin?: string; source?: Window } = {}
    ) =>
      act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            source: frame.contentWindow,
            origin: "null",
            data,
            ...over,
          })
        );
      });
    const says = (id: string, first = false, origin = "null") =>
      posts({ type: "synap:preview:at", id, first }, { origin });
    return { frame, asked, says, posts };
  };

  it("lists the slides: a press shows one, and the list follows the page", async () => {
    h.body = "Lead.\n\n## Goals\n\nShip it.\n\n## Numbers\n\nTwo.\n";
    await openFull();
    await click(named("Slides", panel()));
    expect(places().map((o) => o.textContent)).toEqual([
      "1Launch plan",
      "2Goals",
      "3Numbers",
    ]);
    expect(place()).toBe("1Launch plan");
    const { frame, asked, says } = fakeFrame();
    const seen: (string | null)[] = [];
    for (const o of places())
      o.scrollIntoView = () => void seen.push(o.textContent);
    await click(places()[2]);
    expect(asked).toEqual([{ type: "synap:preview:show", id: "slide-3" }]);
    // The marked row stays in sight in a long list.
    expect(seen).toEqual(["3Numbers"]);
    expect(place()).toBe("3Numbers");
    await says("slide-2");
    expect(place()).toBe("2Goals");
    // Only its own frame, and only a place of this page.
    await says("slide-3", false, "https://evil.example");
    await says("slide-99");
    expect(place()).toBe("2Goals");
    // Drawn again, by a setting or the theme, it goes back to where the reader
    // was; scrolled there, it stays.
    asked.length = 0;
    await says("slide-1", true);
    expect(asked).toEqual([{ type: "synap:preview:show", id: "slide-2" }]);
    expect(place()).toBe("2Goals");
    await says("slide-1");
    expect(asked).toHaveLength(1);
    expect(place()).toBe("1Launch plan");
    frame.remove();
  });

  it("a heading with no words is numbered as what it is", async () => {
    // A picture is not drawn, so its heading says nothing.
    h.body = "## Goals\n\nA.\n\n## ![](x.png)\n\nB.\n";
    await openFull();
    expect(places().map((o) => o.textContent)).toEqual([
      "Launch plan",
      "Goals",
      "Section 2",
    ]);
    await click(named("Slides", panel()));
    expect(places().map((o) => o.textContent)).toEqual([
      "1Launch plan",
      "2Goals",
      "3Slide 3",
    ]);
  });

  it("lists a page's sections, one tab stop, the arrows move", async () => {
    h.body = "Lead.\n\n## Goals\n\nShip it.\n\n## Numbers\n\nTwo.\n";
    await openFull();
    expect(places().map((o) => o.textContent)).toEqual([
      "Launch plan",
      "Goals",
      "Numbers",
    ]);
    expect(places().map((o) => o.tabIndex)).toEqual([0, -1, -1]);
    const { frame, asked } = fakeFrame();
    await act(async () => {
      places()[0]!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    });
    expect(asked).toEqual([{ type: "synap:preview:show", id: "section-2" }]);
    expect(document.activeElement).toBe(places()[1]);
    frame.remove();
  });

  it("Esc leads back to the panel", async () => {
    await openFull();
    await settled(() =>
      select("Width").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      )
    );
    expect(full()).toBeNull();
    expect(panel().textContent).toContain("Step 2 of 2");
  });

  it("Esc inside the preview's frame leaves too, asked by that frame alone", async () => {
    await openFull();
    const { frame, posts } = fakeFrame();
    const leave = { type: "synap:preview:leave" };
    await posts(leave, { origin: "https://evil.example" });
    await posts(leave, { source: window });
    await settled(() => {});
    expect(full()).toBeTruthy();
    await posts(leave);
    await settled(() => {});
    expect(full()).toBeNull();
    frame.remove();
  });

  it("Esc while naming a template ends the naming only, in both places", async () => {
    const esc = (el: Element) =>
      settled(
        () =>
          void el.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
          )
      );
    const name = () =>
      panel().querySelector("input[aria-label='Template name']");
    await openFull();
    await click(named("Save as my template"));
    await esc(name()!);
    expect(name()).toBeNull();
    expect(full()).toBeTruthy();
    // The field is gone: the focus goes to the title, inside the page.
    expect(document.activeElement?.tagName).toBe("H1");
    // From another control, and from the frame.
    await click(named("Save as my template"));
    await esc(select("Width"));
    expect(name()).toBeNull();
    expect(full()).toBeTruthy();
    await click(named("Save as my template"));
    const { frame, posts } = fakeFrame();
    await posts({ type: "synap:preview:leave" });
    expect(name()).toBeNull();
    expect(full()).toBeTruthy();
    frame.remove();
    await press("Back to document");
    await click(named("Save as my template"));
    await esc(name()!);
    expect(name()).toBeNull();
    expect(panel().textContent).toContain("Step 2 of 2");
  });

  it("says the document's facts beside the settings, each with its value", async () => {
    await openFull();
    const facts = panel().querySelector("dl")!;
    expect([...facts.children].map((c) => c.textContent)).toEqual([
      "Title",
      "Launch plan",
      "Owner",
      "Camille Roy",
      "Date",
      "26 Dec 2026",
    ]);
    expect(panel().textContent).not.toContain("{{");
  });

  it("naming a template: the rest waits, ONE filled", async () => {
    await openFull();
    await click(named("Save as my template"));
    expect(filled()).toEqual(["Save"]);
    expect(wide().length).toBeLessThanOrEqual(15);
    await click(named("Cancel", panel()));
    expect(filled()).toEqual(["Save"]);
  });

  it("Undo and Redo are in the menu once there is something to walk", async () => {
    await openFull();
    expect(named("Undo")).toBeUndefined();
    await type(select("Width"), "wide");
    await click(named("Undo"));
    expect(select("Width").value).toBe("narrow");
    await click(named("Redo"));
    expect(select("Width").value).toBe("wide");
  });
});

describe("the note on a made page", () => {
  const recipe = defaultRecipe("slides");
  const made = (over: Record<string, unknown> = {}) => ({
    isError: false,
    data: {
      madeFrom: { documentId: DOC, revision: 2, recipe, lang: "fr" },
      source: { id: DOC, title: "Launch plan", revision: 2 },
      changed: false,
      mine: true,
      ...over,
    },
  });

  it("says nothing for a page that was not made from a document, or while it reads", () => {
    mount(<SourceChangedNote pageId={PAGE} />);
    expect(host.textContent).toBe("");
    h.source = { isError: false, data: { madeFrom: null } };
    mount(<SourceChangedNote pageId={PAGE} />);
    expect(host.textContent).toBe("");
  });

  it("says nothing while the page is current: the bar's switch leads to its document", () => {
    h.source = made();
    mount(<SourceChangedNote pageId={PAGE} />);
    expect(host.innerHTML).toBe("");
  });

  it("offers Regenerate only when the source moved, with the recipe it was made with", async () => {
    h.source = made({
      changed: true,
      source: { id: DOC, title: "Launch plan", revision: 5 },
    });
    mount(<SourceChangedNote pageId={PAGE} />);
    expect(host.textContent).toContain("changed since this page was made");
    await click(named("Regenerate"));
    expect(h.sent).toEqual([
      {
        documentId: DOC,
        ...recipe,
        lang: "fr",
        replaceEdits: false,
        pageId: PAGE,
      },
    ]);
    expect(h.toasts).toHaveLength(1);
  });

  it("somebody else's page: the change is said, and it is theirs to make again", () => {
    h.source = made({ changed: true, mine: false });
    mount(<SourceChangedNote pageId={PAGE} />);
    expect(host.textContent).toContain("changed since this page was made");
    expect(named("Regenerate")).toBeUndefined();
  });

  it("Regenerate waits while the page's editor holds changes not saved", async () => {
    h.source = made({ changed: true });
    const held: (() => void)[] = [];
    const letGo = addLeaveHold((go) => {
      held.push(go);
      return true;
    });
    try {
      mount(<SourceChangedNote pageId={PAGE} />);
      await click(named("Regenerate"));
      expect(held).toHaveLength(1);
      expect(h.sent).toEqual([]);
      await act(async () => held[0]!());
      expect(h.sent).toHaveLength(1);
    } finally {
      letGo();
    }
  });

  it("a page changed by hand: Regenerate asks before it replaces that", async () => {
    h.make = "CONFLICT";
    h.source = made({ changed: true });
    mount(<SourceChangedNote pageId={PAGE} />);
    await click(named("Regenerate"));
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "replaces those changes"
    );
    expect(h.toasts).toEqual([]);
    await click(named("Replace the changes"));
    expect(h.sent.map((s) => s.replaceEdits)).toEqual([false, true]);
    expect(h.toasts).toHaveLength(1);
  });

  it("a source you cannot open is said, with no Regenerate", () => {
    h.source = made({ source: null, changed: false });
    mount(<SourceChangedNote pageId={PAGE} />);
    expect(host.textContent).toContain("a document you can’t open");
    expect(host.textContent).not.toContain("Regenerate");
  });

  it("a failed read says so, with Try again", async () => {
    h.source = { isError: true, data: undefined };
    mount(<SourceChangedNote pageId={PAGE} />);
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "Couldn’t check"
    );
    await click(named("Try again"));
    expect(h.refetched).toBe(1);
  });
});
