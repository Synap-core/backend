// @vitest-environment jsdom
/**
 * The Page button, its panel in each state, and the note on a made page, as
 * the document page mounts them, against a fake tRPC. HeroUI's controls are
 * drawn plain so a press is a click; the frame is replaced by what it is
 * handed, so the preview is read as the HTML it would run.
 *
 * Every state is COUNTED (rule ui-composition §0.3): at most 15 controls,
 * exactly ONE filled button.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  createContext,
  useContext,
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
  make: "ok" as "ok" | "FORBIDDEN" | "INTERNAL_SERVER_ERROR" | "waits",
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
          list: nothing,
        },
        shares: { publicCopy: nothing },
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
                },
                content: "Lead words.\n\n## Goals\n\nShip it.\n",
                canShare: true,
              },
              format === "readable" && h.text.isError
            ),
        },
        pageVariables: {
          useQuery: () =>
            query({ owner: "Camille Roy", date: "2026-12-26T10:00:00Z" }),
        },
        exportStatus: {
          useQuery: () => query({ pdfEngine: "ok", keep: "ok" }),
        },
        exportPdf: {
          useMutation: () => ({
            isPending: false,
            mutateAsync: async () => ({}),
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
        makePage: {
          useMutation: (opts?: { onSuccess?: (m: Made) => void }) => {
            const [error, setError] = react.useState<unknown>(null);
            return {
              isPending: false,
              isError: !!error,
              error,
              mutate: (
                input: Record<string, unknown>,
                o?: { onSuccess?: (m: Made) => void; onError?: () => void }
              ) => {
                h.sent.push(input);
                if (h.make === "waits") return;
                if (h.make !== "ok") {
                  setError({ data: { code: h.make } });
                  o?.onError?.();
                  return;
                }
                setError(null);
                const made: Made = { pageId: PAGE, outcome: "created" };
                opts?.onSuccess?.(made);
                o?.onSuccess?.(made);
              },
            };
          },
        },
      },
    },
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
  const PopoverContent = (p: P) =>
    useContext(Pop).open ? <div role="dialog">{p.children}</div> : null;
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
      type="text"
      aria-label={p["aria-label"] as string}
      value={p.value as string}
      onChange={(e) => (p.onValueChange as (v: string) => void)(e.target.value)}
    />
  );
  /** A closed menu: its items are there to press, and not on screen. */
  const DropdownMenu = (p: P) => <div hidden>{p.children}</div>;
  const Listbox = (p: P) => <ul>{p.children}</ul>;
  const ListboxItem = (p: P) => (
    <li>
      <button type="button">{p.children}</button>
    </li>
  );
  return {
    ...real,
    Button,
    Popover,
    PopoverTrigger,
    PopoverContent,
    Tabs,
    Tab: () => null,
    Select,
    SelectItem: () => null,
    Checkbox,
    RadioGroup,
    Radio,
    Input,
    Dropdown: Pass,
    DropdownTrigger: Pass,
    DropdownMenu,
    DropdownItem: Button,
    Listbox,
    ListboxItem,
    Spinner: () => null,
    addToast: (t: { title: string }) => {
      h.toasts.push(t.title);
      return "";
    },
  };
});

import { defaultRecipe } from "../object/content/made-page";
import { PageMenu } from "./page-door";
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
  panel().querySelector("[data-frame]")?.getAttribute("data-frame") ?? null;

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
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  h.sent = [];
  h.make = "ok";
  h.source = { isError: false, data: undefined };
  h.refetched = 0;
  h.text = { isError: false };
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
});

describe("personalize", () => {
  it.each([
    ["Page", 15],
    ["Slides", 15],
    ["PDF", 15],
  ])("%s: %i controls, ONE filled", async (name, count) => {
    await open();
    await click(named(name, panel()));
    expect(controls()).toHaveLength(count);
    expect(filled()).toEqual(["Share…"]);
  });

  it("the preview is the page the pod would store, in the document's brand, reading nothing", async () => {
    await open();
    const frame = panel().querySelector("[data-frame]")!;
    expect(preview()).toContain("<h1>Launch plan</h1>");
    // Nobody is named until the person asks for it.
    expect(preview()).not.toContain("Camille Roy");
    await type(select("Cover"), "byline");
    expect(preview()).toContain("Camille Roy · 26 Dec 2026");
    expect(frame.getAttribute("data-brand-of")).toBe(DOC);
    expect(frame.getAttribute("data-reads")).toBe("none");
    expect(frame.closest("[inert]")).toBeTruthy();
  });

  it("a template and a setting change the preview, and are what is made", async () => {
    await open();
    const before = preview();
    await click(named("Update", panel()));
    const update = preview();
    expect(update).not.toBe(before);
    await type(select("Width"), "wide");
    expect(preview()).not.toBe(update);
    await type(select("Cover"), "none");
    expect(preview()).not.toContain('class="cover"');
    await click(named("Just save"));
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
      },
    ]);
  });

  it("names the document's facts a text may use", async () => {
    await open();
    expect(panel().textContent).toContain("{{title}}{{owner}}{{date}}");
  });

  it("a document that could not be read is said, with Try again", async () => {
    h.text = { isError: true };
    await open();
    expect(panel().textContent).toContain("Couldn’t read the document");
    expect(preview()).toBeNull();
    await click(named("Try again", panel()));
    expect(h.refetched).toBeGreaterThan(0);
  });

  it("settings outlive a closed panel", async () => {
    await open();
    await click(named("Slides", panel()));
    await click(named("Close", panel()));
    expect(host.querySelector("[role=dialog]")).toBeNull();
    await click(named("Page"));
    expect(
      panel().querySelector("[role=tab][aria-selected=true]")?.textContent
    ).toBe("Slides");
  });
});

describe("my templates", () => {
  it("naming takes the foot: ONE filled, and it is kept with its recipe", async () => {
    await open();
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
    expect(filled()).toEqual(["Share…"]);
  });

  it("one shows with its type only, brings its settings, and can be removed", async () => {
    const recipe = {
      ...defaultRecipe("page"),
      settings: { ...defaultRecipe("page").settings, width: "wide" },
    };
    h.templates.list = [
      { id: "m1", name: "Weekly", recipe },
      { id: "m2", name: "Deck", recipe: defaultRecipe("slides") },
    ];
    await open();
    expect(named("Deck", panel())).toBeUndefined();
    await click(named("Weekly", panel()));
    expect(select("Width").value).toBe("wide");
    expect(
      [...panel().querySelectorAll("[role=radio][aria-checked=true]")].map(
        (r) => r.textContent
      )
    ).toEqual(["Weekly"]);
    await click(named("Remove my template “Weekly”"));
    expect(h.removed).toEqual([{ id: "m1" }]);
  });

  it("a failed read is said, never drawn as none", async () => {
    h.templates.isError = true;
    await open();
    expect(panel().textContent).toContain("Couldn’t read your own templates");
  });
});

describe("Ask AI", () => {
  it("hands over a request that names the document and what is being made", async () => {
    const copied: string[] = [];
    vi.stubGlobal("navigator", {
      clipboard: { writeText: async (s: string) => void copied.push(s) },
    });
    await open();
    await click(named("Ask AI"));
    expect(copied[0]).toContain("“Launch plan”");
    expect(copied[0]).toContain(`/open/document/${DOC}`);
    expect(copied[0]).toContain("Report");
    expect(h.toasts).toEqual(["Request copied. Paste it to your AI."]);
  });
});

describe("making", () => {
  it("while it is made: only Close, and no promise of steps", async () => {
    h.make = "waits";
    await open();
    await click(named("Just save"));
    expect(controls()).toHaveLength(1);
    expect(panel().querySelector("[role=status]")?.textContent).toContain(
      "Launch plan"
    );
  });

  it("failed: says nothing changed, ONE filled Try again, the settings one press away", async () => {
    h.make = "INTERNAL_SERVER_ERROR";
    await open();
    await click(named("Just save"));
    expect(panel().querySelector("[role=alert]")?.textContent).toContain(
      "Nothing was changed"
    );
    expect(controls()).toHaveLength(3);
    expect(filled()).toEqual(["Try again"]);
    h.make = "ok";
    await click(named("Try again"));
    expect(h.sent).toHaveLength(2);
    expect(named("Edit settings")).toBeTruthy();
  });

  it("refused: says the space refuses, not that it broke", async () => {
    h.make = "FORBIDDEN";
    await open();
    await click(named("Just save"));
    expect(panel().querySelector("[role=alert]")?.textContent).toContain(
      "can’t make a page in this document’s space"
    );
  });

  it("saved: 5 controls with the source's door, ONE filled, nothing published", async () => {
    h.source = {
      isError: false,
      data: {
        madeFrom: {
          documentId: DOC,
          revision: 2,
          recipe: defaultRecipe("page"),
        },
        source: { id: DOC, title: "Launch plan", revision: 2 },
        changed: false,
      },
    };
    await open();
    await click(named("Just save"));
    expect(controls().map((c) => c.textContent || "Close")).toEqual([
      "Close",
      "Launch plan",
      "Open",
      "Edit settings",
      "Share…",
    ]);
    expect(named("Open")?.getAttribute("href")).toBe(`/open/document/${PAGE}`);
    expect(filled()).toEqual(["Share…"]);
    expect(h.published).toEqual([]);
  });
});

describe("share, in the same panel", () => {
  const who = () => panel().querySelector("[data-share-who]")!;

  it("a page not made yet: nobody sees it, and it is made only when asked", async () => {
    await open();
    await click(named("Share…"));
    expect(h.sent).toEqual([]);
    expect(who().getAttribute("data-share-who")).toBe("nobody");
    expect(filled()).toEqual(["Make it"]);
    expect(controls()).toHaveLength(5);
    await click(named("Make it"));
    expect(h.sent).toHaveLength(1);
    // Straight on to its ways to share, asked about THE PAGE.
    expect(filled()).toEqual(["Copy link"]);
    expect(h.asked.at(-1)).toBe(PAGE);
    expect(who().textContent).toContain("People in Menteo");
    expect(controls().length).toBeLessThanOrEqual(15);
  });

  it("a made page can be published, and its once-shown link outlives the panel", async () => {
    await open();
    await click(named("Share…"));
    await click(named("Make it"));
    h.publicCopy = {
      ...h.publicCopy,
      publication: {
        live: true,
        publishedAt: "2026-12-26T10:00:00Z",
        hasToken: true,
      },
    };
    await click(named("Publish a copy"));
    expect(h.published).toEqual([
      { resourceType: "document", resourceId: PAGE },
    ]);
    expect(who().getAttribute("data-share-who")).toBe("anyone");
    expect(named("Copy public link")).toBeTruthy();
    expect(controls().length).toBeLessThanOrEqual(15);
    await click(named("Close", panel()));
    await click(named("Page"));
    expect(named("Copy public link")).toBeTruthy();
  });

  it("says one person by email is not possible yet, and offers no field for it", async () => {
    await open();
    await click(named("Share…"));
    await click(named("Make it"));
    expect(panel().textContent).toContain("one person by email isn’t possible");
    expect(panel().querySelector("input[type=email]")).toBeNull();
  });

  it("the document as it is: Share's own sections, no page made", async () => {
    await open();
    await click(named("Share…"));
    await click(named("The document as it is", panel()));
    expect(h.sent).toEqual([]);
    expect(h.asked.at(-1)).toBe(DOC);
    expect(filled()).toEqual(["Copy link"]);
    expect(panel().textContent).toContain("Download a copy");
    expect(controls().length).toBeLessThanOrEqual(15);
  });

  it("settings changed after it was made: the old page is not offered as this one", async () => {
    await open();
    await click(named("Just save"));
    await click(named("Edit settings"));
    await type(select("Cover"), "none");
    await click(named("Share…"));
    expect(filled()).toEqual(["Make it"]);
    expect(who().getAttribute("data-share-who")).toBe("nobody");
  });
});

describe("the note on a made page", () => {
  const recipe = defaultRecipe("slides");
  const made = (over: Record<string, unknown> = {}) => ({
    isError: false,
    data: {
      madeFrom: { documentId: DOC, revision: 2, recipe },
      source: { id: DOC, title: "Launch plan", revision: 2 },
      changed: false,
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

  it("names the source with a door and no Regenerate while it is current", () => {
    h.source = made();
    mount(<SourceChangedNote pageId={PAGE} />);
    expect(
      host.querySelector(`a[href="/open/document/${DOC}"]`)?.textContent
    ).toBe("Launch plan");
    expect(host.textContent).not.toContain("Regenerate");
  });

  it("offers Regenerate only when the source moved, with the recipe it was made with", async () => {
    h.source = made({
      changed: true,
      source: { id: DOC, title: "Launch plan", revision: 5 },
    });
    mount(<SourceChangedNote pageId={PAGE} />);
    expect(host.textContent).toContain("changed since this page was made");
    await click(named("Regenerate"));
    expect(h.sent).toEqual([{ documentId: DOC, ...recipe }]);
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
