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
const type = (slug: string, name: string, count = 0, role = false) => ({
  slug,
  name,
  plural: `${name}s`,
  icon: null as string | null,
  color: null as string | null,
  role,
  count,
});
const ext = (over: Partial<HomeExtension>): HomeExtension => ({
  slug: "live",
  name: "Music Live",
  icon: null,
  state: "on",
  installedAt: new Date().toISOString(),
  failed: false,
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
const FAILED = ext({
  slug: "failed",
  name: "Tapes",
  failed: true,
  firstStep: null,
  types: [],
});
/** Read in full: it brings no type. */
const TYPELESS = ext({
  slug: "typeless",
  name: "Routines",
  installedAt: "2020-01-01T00:00:00.000Z",
  firstStep: null,
  types: [],
});
/** A space with no type of its own: an extension leads it. */
const NO_OWN: DefaultHomeRead["own"] = {
  types: [],
  firstStep: null,
  recent: [],
  failed: false,
  incomplete: false,
};
const OWN_RECENT = [
  {
    id: MIX,
    title: "Night drive",
    type: "track",
    status: "preparing",
    date: "2099-01-08",
  },
  { id: "t2", title: "", type: "track", status: null, date: null },
];
const home = (over: Partial<DefaultHomeRead> = {}): DefaultHomeRead => ({
  extensions: [ext({}), CREATION],
  own: {
    types: [type("track", "Track")],
    firstStep: step("track", "Track"),
    recent: [],
    failed: false,
    incomplete: false,
  },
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
/** The section under this heading. */
const section = (label: string) => {
  const found = host.querySelector<HTMLElement>(
    `section[aria-label="${label}"]`
  );
  if (!found) throw new Error(`no section "${label}" in: ${text()}`);
  return found;
};
const tiles = () => [...section("In Music").querySelectorAll("a")];
const tile = (label: string) => {
  const found = tiles().find((a) => a.textContent === label);
  if (!found) throw new Error(`no tile "${label}" in: ${text()}`);
  return found;
};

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
    "documents.get": {
      data: {
        document: { type: "html", mimeType: "text/html", storageKey: "d1" },
        content: "<p>Our page</p>",
      },
    },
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
    expect(text()).toContain("Add your first track");
    expect(text()).not.toContain("Give this space a Home");
    expect(named("Choose a Home").classList.contains("bg-primary")).toBe(false);
    expect(host.querySelector("[data-live-map]")).toBeNull();
    expect(filled()).toEqual(["Add a track"]);
  });

  it("a chosen Home is the page: it alone, one button from the normal version", () => {
    h.renderer = CHOSEN;
    open(home());
    expect(host.querySelector("[data-chosen-home]")).not.toBeNull();
    expect(host.querySelector("header, [data-live-map]")).toBeNull();
    expect(h.asked).not.toContain("workspaces.defaultHome");
    const to = host.querySelector("[data-version-switch]");
    expect(to?.getAttribute("href")).toBe(
      `/workspaces/${SPACE}?version=normal`
    );
  });

  it("its normal version: the default Home, the live map once and Change Home, never the chosen one again", () => {
    h.renderer = CHOSEN;
    h.search = "version=normal";
    open(home());
    expect(host.querySelector("[data-chosen-home]")).toBeNull();
    expect(text()).toContain("Add your first track");
    expect(host.querySelectorAll("[data-live-map]")).toHaveLength(1);
    expect(text()).toContain("Change Home");
    expect(text()).not.toContain("Choose a Home");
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

describe("the space leads", () => {
  it("what it is for, in one sentence, then its own first step, never an extension's", () => {
    h.answers["workspaces.adminGet"] = {
      data: {
        ...(h.answers["workspaces.adminGet"]!.data as object),
        description: "Everything I play. And a second sentence.",
      },
    };
    open(home());
    expect(text()).toContain("Everything I play.");
    expect(text()).not.toContain("second sentence");
    expect(filled()).toEqual(["Add a track"]);
    expect(text()).not.toContain("Add a mix");
  });

  it("the first step opens the console's own sheet, in this space, and reads again", async () => {
    open(home());
    expect(h.asked).not.toContain("profiles.get");
    await act(async () => named("Add a track").click());
    const field = document.querySelector<HTMLInputElement>(
      '[role="dialog"] input'
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!.call(field, "Night drive");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => named("Create").click());
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({
      path: "entities.create",
      input: { profileSlug: "track", title: "Night drive" },
      opts: { trpc: { context: { workspaceId: SPACE } } },
    });
    expect(h.refetched).toContain("workspaces.defaultHome");
  });

  it("a first step on a role marks a record, it never makes one", async () => {
    h.answers["profiles.get"] = { data: { profile: { profileKind: "role" } } };
    open(home());
    await act(async () => named("Add a track").click());
    expect(document.body.textContent).toContain("Mark someone as a Track");
  });

  it("in use: Continue the next record by date, the recent ones, no first step", () => {
    open(
      home({
        own: {
          ...NO_OWN,
          types: [type("track", "Track", 214)],
          firstStep: step("track", "Track"),
          recent: OWN_RECENT,
        },
      })
    );
    expect(text()).toContain("Night drive is next, on 8 Jan 2099");
    expect(text()).toContain("Untitled");
    expect(text()).toContain("Preparing");
    expect(text()).not.toContain("Add your first track");
    expect(filled()).toEqual(["Continue Night drive"]);
    expect(named("Continue Night drive").getAttribute("href")).toBe(
      `/open/entity/${MIX}`
    );
  });

  it("with nothing at all, the Marketplace is the one way in", () => {
    open(home({ extensions: [], own: NO_OWN }));
    expect(text()).toContain("Music is empty");
    expect(text()).not.toContain("Add to Music");
    expect(filled()).toEqual(["Open the Marketplace"]);
    press("Open the Marketplace");
    expect(h.opened).toEqual([{ filter: { kind: "template" } }]);
  });

  it("a reader who cannot write here is told, with no button that would be refused", () => {
    h.answers["workspaces.list"] = {
      data: [{ id: SPACE, name: "Music", role: "viewer" }],
    };
    open(home());
    expect(filled()).toEqual([]);
    expect(text()).toContain("You can read this space.");
    press("Music Live");
    expect(text()).not.toContain("Add a mix");
  });
});

describe("a space with no type of its own", () => {
  it("is led by its newest extension, whose row is not repeated", () => {
    open(home({ own: NO_OWN }));
    expect(text()).toContain("Just added");
    expect(filled()).toEqual(["Add a mix"]);
    expect(section("Extensions").textContent).toContain("Music Creation");
    expect(section("Extensions").textContent).not.toContain("Music Live");
  });

  it("a role alone is not a type of its own", () => {
    open(home({ own: { ...NO_OWN, types: [type("fan", "Fan", 3, true)] } }));
    expect(filled()).toEqual(["Add a mix"]);
  });

  it("the extension in use leads with its next record", () => {
    open(home({ own: NO_OWN, extensions: [IN_USE] }));
    expect(filled()).toEqual(["Continue Friday set"]);
  });

  it("one that could not be read never leads: another does, else the space says so", () => {
    open(home({ own: NO_OWN, extensions: [FAILED, CREATION] }));
    expect(filled()).toEqual(["Add a music project"]);
    act(() => root!.unmount());
    // Its types were read, its latest records were not.
    open(
      home({
        own: NO_OWN,
        extensions: [{ ...FAILED, types: [type("tape", "Tape", 40)] }],
      })
    );
    expect(text()).toContain("What Music holds couldn’t be read.");
    expect(section("Extensions").textContent).toContain(
      "What Tapes holds couldn’t be read."
    );
    expect(section("Extensions").textContent).not.toContain("40");
    expect(text()).not.toMatch(/Add your first|Just added|is empty/);
    expect(filled()).toEqual([]);
    press("Try again");
    expect(h.refetched).toEqual(["workspaces.defaultHome"]);
  });

  it("one that brings no type is not a failure", () => {
    open(home({ own: NO_OWN, extensions: [TYPELESS] }));
    expect(text()).toContain("It adds no types of its own.");
    expect(text()).not.toContain("couldn’t be read");
    expect(filled()).toEqual(["See it in Extensions"]);
  });
});

describe("a read that failed is never drawn as empty", () => {
  it("the space's own records: one sentence with Try again, no first step", () => {
    open(
      home({
        extensions: [],
        own: { ...home().own, firstStep: null, failed: true },
      })
    );
    expect(text()).toContain("The latest records of Music couldn’t be read.");
    expect(text()).not.toMatch(/Add your first|is empty/);
    expect(filled()).toEqual([]);
    press("Try again");
    expect(h.refetched).toEqual(["workspaces.defaultHome"]);
  });

  it("an unread extension: its row says so, and the types may be incomplete", () => {
    open(
      home({
        extensions: [FAILED, CREATION],
        own: { ...home().own, incomplete: true },
      })
    );
    expect(section("In Music").textContent).toContain(
      "Some types may be missing"
    );
    expect(section("Extensions").textContent).toContain(
      "What Tapes holds couldn’t be read."
    );
    expect(filled()).toEqual(["Add a track"]);
  });

  it("no type is known to be the space's: never called empty", () => {
    open(
      home({
        extensions: [{ ...FAILED, state: "off" }],
        own: { ...NO_OWN, incomplete: true },
      })
    );
    expect(text()).toContain("What Music holds couldn’t be read.");
    expect(text()).not.toContain("is empty");
    expect(filled()).toEqual([]);
  });
});

describe("In the space: its types", () => {
  it("own then extensions', the used first, by plural name, a count only above zero", () => {
    open(home({ extensions: [IN_USE, CREATION] }));
    expect(tiles().map((a) => a.textContent)).toEqual([
      "Transitions14",
      "Mixs4",
      "Tracks",
      "Music projects",
    ]);
    expect(text()).not.toContain("Nothing yet");
    expect(tile("Tracks").getAttribute("href")).toBe(
      `/kinds/track?scope=workspace%3A${SPACE}`
    );
  });

  it("each draws its stored icon in its stored colour, not the cube", () => {
    const looks = { icon: "list-music", color: "rgb(1, 2, 3)" };
    open(
      home({
        own: {
          ...NO_OWN,
          types: [{ ...type("track", "Track"), ...looks }],
          firstStep: step("track", "Track"),
        },
      })
    );
    const chip = tile("Tracks").querySelector<HTMLElement>("[style]")!;
    expect(chip.style.color).toBe("rgb(1, 2, 3)");
    expect(chip.querySelector("svg.lucide-list-music")).not.toBeNull();
    expect(chip.querySelector("svg.lucide-box")).toBeNull();
  });

  it("no role, and a type two extensions bring once", () => {
    open(
      home({
        extensions: [
          ext({ types: [type("mix", "Mix"), type("dj", "DJ", 9, true)] }),
          { ...CREATION, types: [type("mix", "Mix")] },
        ],
      })
    );
    expect(tiles().map((a) => a.textContent)).toEqual(["Tracks", "Mixs"]);
  });

  it("eight at most, then Show all", () => {
    const many = Array.from({ length: 10 }, (_, i) => type(`t${i}`, `T${i}`));
    open(
      home({
        extensions: [],
        own: { ...NO_OWN, types: many, firstStep: step("t0", "T0") },
      })
    );
    expect(tiles()).toHaveLength(8);
    press("Show all 10");
    expect(tiles()).toHaveLength(10);
  });
});

describe("Extensions", () => {
  it("one row each: just added, what it holds in words, or what is not started", () => {
    const held = ext({
      slug: "studio",
      name: "Studio",
      types: [type("plugin", "Audio plugin", 18), type("pack", "Pack", 1)],
    });
    open(home({ extensions: [ext({}), held, CREATION, TYPELESS] }));
    const rows = section("Extensions").textContent;
    expect(rows).toContain("Music LiveJust added");
    expect(rows).toContain("Studio18 audio plugins, 1 pack");
    expect(rows).toContain("Not started: Add your first music project");
    expect(rows).toContain("RoutinesIt adds no types of its own.");
  });

  it("opens in place on its own quiet first step and Manage; one at a time", () => {
    open(home());
    press("Music Creation");
    expect(named("Music Creation").getAttribute("aria-expanded")).toBe("true");
    expect(filled()).toEqual(["Add a track"]);
    expect(named("Add a music project")).toBeTruthy();
    expect(named("Manage").getAttribute("href")).toBe(
      `/workspaces/${SPACE}?tab=extensions`
    );
    press("Music Live");
    expect(named("Add a mix")).toBeTruthy();
    expect(text()).not.toContain("Add a music project");
    press("Music Live");
    expect(text()).not.toContain("Manage");
  });

  it("off: one line and the way back on, and none of its types", () => {
    open(home({ extensions: [ext({ state: "off" }), CREATION] }));
    expect(text()).toContain("Music Live is off. Its records are kept.");
    expect(named("Switch back on in Extensions").getAttribute("href")).toBe(
      `/workspaces/${SPACE}?tab=extensions`
    );
    expect(tiles().map((a) => a.textContent)).toEqual([
      "Tracks",
      "Music projects",
    ]);
  });
});

describe("the whole Home", () => {
  it("lead, types, extensions, what it could add, then the map", () => {
    open(home({ extensions: [IN_USE], available: addable(1) }));
    const at = [
      "Add your first track",
      "In Music",
      "Music Live",
      "Add to Music",
      "Open the map",
    ].map((w) => text().indexOf(w));
    expect(at.every((i) => i > -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const map = [...host.querySelectorAll("a")].filter((a) =>
      a.textContent?.includes("Open the map")
    );
    expect(map.map((a) => a.getAttribute("href"))).toEqual([
      `/workspaces/${SPACE}/map`,
    ]);
  });

  it("no map before there are records", () => {
    open(home());
    expect(text()).not.toContain("Map");
  });

  it("one filled button and at most 15 controls at rest, a list's rows aside", () => {
    const many = Array.from({ length: 10 }, (_, i) => type(`t${i}`, `T${i}`));
    open(
      home({
        extensions: [IN_USE, CREATION],
        own: { ...NO_OWN, types: many, firstStep: step("t0", "T0") },
        available: addable(5),
      })
    );
    const rows = tiles().length + 2 + 3;
    expect(filled()).toHaveLength(1);
    expect(
      host.querySelectorAll("button, a[href], input, [role=tab]").length - rows
    ).toBeLessThanOrEqual(15);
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
    expect(filled()).toEqual(["Add a track"]);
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
    expect(text()).toContain("Add your first track");
  });
});

describe("its words and dates", () => {
  it("speaks through its catalog, French included, and says types", () => {
    expect(catalogProblems(DEFAULT_HOME_CATALOGS)).toEqual([]);
    expect(Object.values(DEFAULT_HOME_CATALOGS.en).join(" ")).not.toMatch(
      /\bkinds?\b/i
    );
  });

  it("a day is upcoming until it ends where the reader is", () => {
    // 23 December in Los Angeles, already the 24th in UTC and in Paris.
    const now = new Date("2026-12-24T03:00:00.000Z");
    expect(upcoming("2026-12-23", now, "America/Los_Angeles")).toBe(
      "2026-12-23"
    );
    expect(upcoming("2026-12-23", now, "Europe/Paris")).toBeNull();
    expect(upcoming(null, now)).toBeNull();
  });

  it("a date with a time is upcoming by its instant, never by its UTC day", () => {
    // 00:30 today in Paris is written on yesterday's UTC day.
    const paris = "2026-12-22T23:30:00.000Z";
    expect(
      upcoming(paris, new Date("2026-12-23T09:00:00.000Z"), "Europe/Paris")
    ).toBe(paris);
    // 17:00 yesterday in Los Angeles is written on today's UTC day.
    expect(
      upcoming(
        "2026-12-23T01:00:00.000Z",
        new Date("2026-12-23T18:00:00.000Z"),
        "America/Los_Angeles"
      )
    ).toBeNull();
  });
});
