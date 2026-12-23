// @vitest-environment jsdom
/**
 * A space's page with no Home chosen draws the default Home (founder,
 * 23 Dec 2026): the page itself, mounted in a real DOM over a fake tRPC. The
 * live map, the history and the identity mark are stand-ins. Nothing here
 * reaches a pod; every record named is invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { catalogProblems } from "@synap-core/types/i18n";

const SPACE = "22222222-2222-4222-8222-222222222222";
const MIX = "33333333-3333-4333-8333-333333333333";

type Answer = Record<string, unknown>;
const h = vi.hoisted(() => ({
  answers: {} as Record<string, Record<string, unknown>>,
  asked: [] as string[],
  refetched: [] as string[],
  sent: [] as Array<{ path: string; input: unknown; opts: unknown }>,
  renderer: null as unknown,
  pushed: [] as string[],
  search: "",
  market: null as null | { open: (r: unknown) => void; close: () => void },
  opened: [] as unknown[],
}));

vi.mock("../../../../../lib/trpc", () => {
  const node = (path: string): unknown =>
    new Proxy(() => {}, {
      get(_, key) {
        if (typeof key !== "string" || key === "then") return undefined;
        if (key === "useUtils") return () => node("utils");
        if (key === "invalidate") return async () => {};
        if (key === "useQuery" || key === "useInfiniteQuery")
          return (_input: unknown, opts?: { enabled?: boolean }) => {
            const on = opts?.enabled !== false;
            if (on) h.asked.push(path);
            return {
              data: undefined,
              error: null,
              isError: false,
              isLoading: false,
              isFetching: false,
              isSuccess: true,
              refetch: async () => void h.refetched.push(path),
              ...(on ? h.answers[path] : {}),
            };
          };
        if (key === "useMutation")
          return (opts: { onSuccess?: (out: unknown) => void }) => ({
            isPending: false,
            mutate: (input: unknown) => {
              h.sent.push({ path, input, opts });
              opts.onSuccess?.({ entity: { id: MIX } });
            },
            mutateAsync: async () => ({ status: "attached" }),
          });
        return node(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: node("") };
});
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: SPACE }),
  useSearchParams: () => new URLSearchParams(h.search),
  usePathname: () => `/workspaces/${SPACE}`,
  useRouter: () => ({
    push: (to: string) => void h.pushed.push(to),
    replace() {},
    refresh() {},
  }),
  redirect: () => {},
}));
vi.mock(
  "../../../../_lib/object/content/use-object-renderer",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useObjectRenderer: () => h.renderer,
  })
);
vi.mock("../../../../_lib/object/content/content-block", () => ({
  DocumentContentSection: () => <div data-chosen-home />,
}));
vi.mock("../../../../_lib/space-map/space-map", () => ({
  SpaceMap: () => <div data-live-map />,
}));
vi.mock("../../../../_lib/happened/happened-section", () => ({
  HappenedSection: () => null,
  HappenedHistory: () => null,
}));
vi.mock("../../../../_lib/identity-mark/editable-identity-mark", () => ({
  EditableIdentityMark: () => null,
}));
vi.mock("../../../marketplace/_lib/marketplace-modal", () => ({
  useMarketplaceModal: () => h.market,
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
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

import WorkspaceDetailPage from "../page";
import {
  ScopeHome,
  type HomeControl,
} from "../../../../_lib/scope-home/scope-home";
import { DEFAULT_HOME_CATALOGS } from "../../../../_lib/scope-home/default-home/copy";
import {
  drawsDefaultHome,
  upcoming,
  type DefaultHomeRead,
  type HomeExtension,
} from "../../../../_lib/scope-home/default-home/model";

const step = (type: string, typeName: string) => ({
  type,
  typeName,
  title: `Add your first ${typeName.toLowerCase()}`,
  body: `About a ${typeName.toLowerCase()}.`,
  button: `Add a ${typeName.toLowerCase()}`,
});
const type = (slug: string, name: string, count = 0) => ({
  slug,
  name,
  icon: null,
  count,
});
const ext = (over: Partial<HomeExtension>): HomeExtension => ({
  slug: "live",
  name: "Music Live",
  icon: null,
  state: "on",
  installedAt: new Date().toISOString(),
  firstStep: step("mix", "Mix"),
  types: [type("mix", "Mix"), type("transition", "Transition")],
  recent: [],
  ...over,
});
const CREATION = ext({
  slug: "creation",
  name: "Music Creation",
  installedAt: "2020-01-01T00:00:00.000Z",
  firstStep: step("music-project", "Music project"),
  types: [type("music-project", "Music project")],
});
const IN_USE = ext({
  types: [type("mix", "Mix", 4), type("transition", "Transition", 14)],
  recent: [
    {
      id: MIX,
      title: "Friday set",
      type: "mix",
      status: "preparing",
      date: "2099-01-08",
    },
    { id: "m2", title: "", type: "mix", status: null, date: null },
  ],
});
const FAILED = ext({ firstStep: null, types: [] });
const home = (over: Partial<DefaultHomeRead> = {}): DefaultHomeRead => ({
  extensions: [ext({}), CREATION],
  own: { types: [type("track", "Track")], firstStep: step("track", "Track") },
  available: { status: "ok", items: [] },
  ...over,
});
const addable = (n: number): DefaultHomeRead["available"] => ({
  status: "ok",
  items: Array.from({ length: n }, (_, i) => ({
    slug: `more-${i}`,
    name: `More ${i}`,
    description: `Adds ${i}.`,
  })),
});

const UNBOUND = {
  state: "ready",
  resolution: { kind: "none" },
  status: { installed: [], bundle: null, defaults: {} },
};
const CHOSEN = {
  ...UNBOUND,
  resolution: {
    kind: "surface",
    surface: { type: "document", id: "d1" },
    body: "document",
    title: "Our page",
  },
};

let root: Root | null = null;
let host: HTMLElement;

function draw(node: ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
}
function open(data: DefaultHomeRead | null, over: Answer = {}) {
  h.answers["workspaces.defaultHome"] = { data: data ?? undefined, ...over };
  draw(<WorkspaceDetailPage />);
}
const text = () => host.textContent ?? "";
const buttons = () => [...document.querySelectorAll<HTMLElement>("button, a")];
/** Every filled button of the page (HeroUI's solid primary). */
const filled = () =>
  buttons()
    .filter((b) => b.classList.contains("bg-primary"))
    .map((b) => b.textContent);
const named = (label: string) => {
  const found = buttons().find((b) => b.textContent === label);
  if (!found) throw new Error(`no "${label}" in: ${text()}`);
  return found;
};
const press = (label: string) => act(() => named(label).click());

beforeEach(() => {
  h.answers = {
    "workspaces.adminGet": {
      data: {
        id: SPACE,
        name: "Music",
        settings: {},
        updatedAt: new Date().toISOString(),
      },
    },
    "workspaces.list": { data: [{ id: SPACE, name: "Music", role: "editor" }] },
    "profiles.get": { data: { profile: { profileKind: "kind" } } },
  };
  h.renderer = UNBOUND;
  h.search = "";
  h.asked.length = h.refetched.length = h.sent.length = 0;
  h.pushed.length = h.opened.length = 0;
  h.market = { open: (r) => void h.opened.push(r), close() {} };
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("which Home a space's page draws", () => {
  it("nothing chosen: the default Home, a quiet Choose a Home, no invitation, no live map", () => {
    open(home());
    expect(text()).toContain("Add your first mix");
    expect(text()).not.toContain("Give this space a Home");
    expect(named("Choose a Home").classList.contains("bg-primary")).toBe(false);
    expect(host.querySelector("[data-live-map]")).toBeNull();
    expect(filled()).toEqual(["Add a mix"]);
  });

  it("a chosen Home wins: it, the live map, Change Home, and the read is never made", () => {
    h.renderer = CHOSEN;
    open(home());
    expect(host.querySelector("[data-chosen-home]")).not.toBeNull();
    expect(host.querySelectorAll("[data-live-map]")).toHaveLength(1);
    expect(text()).toContain("Change Home");
    expect(text()).not.toContain("Choose a Home");
    expect(text()).not.toContain("Add your first mix");
    expect(h.asked).not.toContain("workspaces.defaultHome");
  });

  it("a map link draws the live map once, and no picture of it", () => {
    h.search = "layer=data";
    open(home({ extensions: [IN_USE] }));
    expect(host.querySelectorAll("[data-live-map]")).toHaveLength(1);
    expect(text()).not.toContain("Open the map");
  });

  it("a project keeps its invitation", () => {
    const control = {
      picking: false,
      open() {},
      close() {},
      write: { state: { kind: "idle" }, mySpaces: { isLoading: true } },
    } as unknown as HomeControl;
    draw(
      <ScopeHome
        scope={{ of: "project", id: "p1", name: "Tour", workspaceId: SPACE }}
        control={control}
        read={{ state: "unbound" }}
      />
    );
    expect(text()).toContain("Give this project a Home");
    expect(h.asked).not.toContain("workspaces.defaultHome");
  });

  it("only an unbound Home with no choice waiting for review", () => {
    expect(drawsDefaultHome({ state: "unbound" }, false)).toBe(true);
    expect(drawsDefaultHome({ state: "unbound" }, true)).toBe(false);
    for (const state of [
      "loading",
      "failed",
      "hidden",
      "undrawable",
      "cell",
      "surface",
    ] as const)
      expect(drawsDefaultHome({ state }, false), state).toBe(false);
  });
});

describe("the open extension", () => {
  it("just added: says so, its first step, what it adds, and a quiet row for the map", () => {
    open(home());
    expect(text()).toContain("Just added");
    expect(text()).toContain("It addsMixTransition");
    expect(text()).toContain("Appears here once there are records");
    expect(text()).not.toContain("Open the map");
    press("Map");
    expect(h.pushed).toEqual([`/workspaces/${SPACE}/map`]);
  });

  it("the first step opens the console's own sheet, in this space, and reads again", async () => {
    open(home());
    expect(h.asked).not.toContain("profiles.get");
    await act(async () => named("Add a mix").click());
    const field = document.querySelector<HTMLInputElement>(
      '[role="dialog"] input'
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!.call(field, "Friday set");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => named("Create").click());
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({
      path: "entities.create",
      input: { profileSlug: "mix", title: "Friday set" },
      opts: { trpc: { context: { workspaceId: SPACE } } },
    });
    expect(h.refetched).toContain("workspaces.defaultHome");
  });

  it("a first step on a role marks a record, it never makes one", async () => {
    h.answers["profiles.get"] = { data: { profile: { profileKind: "role" } } };
    open(home());
    await act(async () => named("Add a mix").click());
    expect(document.body.textContent).toContain("Mark someone as a Mix");
  });

  it("in use: the next record by date leads, its button opens the record, the map is one picture", () => {
    open(home({ extensions: [IN_USE] }));
    expect(text()).toContain("Friday set is next, on 8 Jan 2099");
    expect(text()).toContain("Untitled");
    expect(text()).toContain("Preparing");
    expect(filled()).toEqual(["Continue Friday set"]);
    expect(named("Continue Friday set").getAttribute("href")).toBe(
      `/open/entity/${MIX}`
    );
    expect(named("Transition 14").getAttribute("href")).toBe(
      `/kinds/transition?scope=workspace%3A${SPACE}`
    );
    const map = [...host.querySelectorAll("a")].filter((a) =>
      a.textContent?.includes("Open the map")
    );
    expect(map).toHaveLength(1);
    expect(map[0]!.getAttribute("href")).toBe(`/workspaces/${SPACE}/map`);
    expect(text()).not.toMatch(/issue/i);
  });

  it("several: one is open, another opens in its place, still one filled button", () => {
    open(home());
    expect(text()).toContain("Not started: Add your first music project");
    press("Music Creation");
    expect(filled()).toEqual(["Add a music project"]);
    expect(text()).toContain("Not started: Add your first mix");
    expect(host.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.textContent).toContain("Music Creation");
  });

  it("one that could not be read never leads one that could, and is never called empty", () => {
    open(home({ extensions: [FAILED, CREATION] }));
    expect(filled()).toEqual(["Add a music project"]);
    expect(text()).toContain("Its types couldn’t be listed here.");
    press("Music Live");
    expect(filled()).toEqual(["See it in Extensions"]);
  });

  it("off: one line and the way back on; the next extension leads", () => {
    open(home({ extensions: [ext({ state: "off" }), CREATION] }));
    expect(text()).toContain("Music Live is off. Its records are kept.");
    expect(named("Switch back on in Extensions").getAttribute("href")).toBe(
      `/workspaces/${SPACE}?tab=extensions`
    );
    expect(filled()).toEqual(["Add a music project"]);
  });

  it("a reader who cannot write here is told, with no button that would be refused", () => {
    h.answers["workspaces.list"] = {
      data: [{ id: SPACE, name: "Music", role: "viewer" }],
    };
    open(home());
    expect(filled()).toEqual([]);
    expect(text()).toContain("You can read this space.");
  });
});

describe("a space with no extension on", () => {
  it("leads with its own first step", () => {
    open(home({ extensions: [] }));
    expect(text()).toContain("Add your first track");
    expect(filled()).toEqual(["Add a track"]);
  });

  it("with records, never says first", () => {
    open(
      home({
        extensions: [],
        own: {
          types: [type("track", "Track", 214)],
          firstStep: step("track", "Track"),
        },
      })
    );
    expect(text()).toContain("Keep adding to Music");
    expect(text()).not.toContain("Add your first track");
    expect(text()).toContain("214 records");
    press("Track");
    expect(h.pushed).toEqual([`/kinds/track?scope=workspace%3A${SPACE}`]);
    expect(filled()).toEqual(["Add a track"]);
  });

  it("with nothing at all, the Marketplace is the one way in", () => {
    open(home({ extensions: [], own: { types: [], firstStep: null } }));
    expect(text()).toContain("Music is empty");
    expect(text()).not.toContain("Add to Music");
    expect(filled()).toEqual(["Open the Marketplace"]);
    press("Open the Marketplace");
    expect(h.opened).toEqual([{ filter: { kind: "template" } }]);
  });
});

describe("Add to the space", () => {
  it("at most three rows, each to its Marketplace page, then Show all", () => {
    open(home({ available: addable(5) }));
    expect(text()).toContain("Add to Music");
    expect(text()).toContain("Adds 2.");
    expect(text()).not.toContain("More 3");
    expect(filled()).toHaveLength(1);
    press("More 1");
    expect(h.opened).toEqual([{ entry: { kind: "template", slug: "more-1" } }]);
    press("Show all 5");
    expect(text()).toContain("More 4");
    expect(text()).not.toContain("Show all 5");
  });

  it("three or fewer offer no Show all; none draws nothing", () => {
    open(home({ available: addable(3) }));
    expect(text()).not.toContain("Show all");
    act(() => root!.unmount());
    open(home());
    expect(text()).not.toContain("Add to Music");
  });

  it("a list that could not be read is said, with Try again", () => {
    open(home({ available: { status: "unavailable" } }));
    expect(text()).toContain("couldn’t be listed");
    press("Try again");
    expect(h.refetched).toEqual(["workspaces.defaultHome"]);
    expect(filled()).toEqual(["Add a mix"]);
  });
});

describe("the read", () => {
  it("in flight: a skeleton, never an empty Home", () => {
    open(null, { isLoading: true });
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(text()).not.toContain("is empty");
  });

  it("failed: an error with Try again; a failed refresh keeps the Home shown", () => {
    open(null, { isError: true });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "This space’s Home couldn’t be loaded."
    );
    press("Try again");
    expect(h.refetched).toEqual(["workspaces.defaultHome"]);
    act(() => root!.unmount());
    open(home(), { isError: true });
    expect(text()).toContain("Add your first mix");
  });
});

describe("its words and dates", () => {
  it("speaks through its catalog, French included, and says types", () => {
    expect(catalogProblems(DEFAULT_HOME_CATALOGS)).toEqual([]);
    expect(Object.values(DEFAULT_HOME_CATALOGS.en).join(" ")).not.toMatch(
      /\bkinds?\b/i
    );
  });

  it("today is upcoming, yesterday is not", () => {
    const now = new Date(2026, 11, 23, 12);
    expect(upcoming("2026-12-23", now)).toBe("2026-12-23");
    expect(upcoming("2026-12-22", now)).toBeNull();
    expect(upcoming(null, now)).toBeNull();
  });
});
