// @vitest-environment jsdom
/**
 * A space's Extensions tab in a real DOM (jsdom), tRPC stubbed. Switching
 * off always asks first and sends nothing until it is confirmed; switching on
 * is direct; every answer of the pod is shown in its own words. Nothing here
 * reaches a pod.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { catalogProblems } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  read: {} as Record<string, unknown>,
  refetched: 0,
  sent: [] as unknown[],
  answer: null as unknown,
  refuse: null as unknown,
  /** Holds the answer until the test lets it go. */
  gate: null as Promise<void> | null,
  invalidated: [] as string[],
}));

vi.mock("../../../../../lib/trpc", () => {
  const router = (name: string) => ({
    invalidate: async () => void h.invalidated.push(name),
  });
  return {
    trpc: {
      useUtils: () => ({
        workspaces: {
          ...router("workspaces"),
          extensions: router("workspaces.extensions"),
        },
        views: router("views"),
        profiles: router("profiles"),
        playbooks: router("playbooks"),
        automations: router("automations"),
        surfaces: router("surfaces"),
        proposals: router("proposals"),
      }),
      workspaces: {
        extensions: {
          useQuery: () => ({
            isError: false,
            error: null,
            data: undefined,
            refetch: () => (h.refetched += 1),
            ...h.read,
          }),
        },
        setExtension: {
          useMutation: () => ({
            mutateAsync: async (input: unknown) => {
              h.sent.push(input);
              if (h.gate) await h.gate;
              if (h.refuse) throw h.refuse;
              return h.answer;
            },
          }),
        },
      },
    },
  };
});

import { ExtensionsTab } from "./extensions-tab";
import { EXTENSIONS_CATALOGS } from "./extensions-copy";
import type { SpaceExtension } from "./extensions-model";

const { en } = EXTENSIONS_CATALOGS;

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

const LIVE: SpaceExtension = {
  slug: "live-shows",
  name: "Live shows",
  state: "on",
  offAt: null,
  adds: {
    types: [
      { slug: "concert", name: "Concert" },
      { slug: "venue", name: "Venue" },
    ],
    views: [{ id: "v1", name: "Tour calendar" }],
    processes: [
      { id: "p1", name: "Book a venue", willPause: true },
      { id: "p2", name: "Old checklist", willPause: false },
    ],
    automations: [{ id: "a1", name: "Remind the crew", willPause: true }],
    homeBlocks: 1,
    sidebarItems: 0,
    actionButtons: 0,
    unseen: { views: 0, processes: 0, automations: 0 },
  },
  stays: { records: 12, note: "Its rules stay as they are." },
  openSessions: 2,
  requiredBy: [
    { slug: "tour", name: "Tour kit", space: { id: "s2", name: "Touring" } },
  ],
  refusal: null,
  notAdded: null,
};
const OFF: SpaceExtension = {
  ...LIVE,
  state: "off",
  offAt: "2025-03-05T10:00:00.000Z",
};

let root: Root | null = null;
function mount(...extensions: SpaceExtension[]) {
  if (extensions.length > 0) h.read = { data: { extensions } };
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(<ExtensionsTab workspaceId="w1" />);
  });
}
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  h.read = {};
  h.refetched = 0;
  h.sent = [];
  h.answer = null;
  h.refuse = null;
  h.gate = null;
  h.invalidated = [];
});

const text = () => document.body.textContent ?? "";
const toggles = () => [
  ...document.querySelectorAll<HTMLInputElement>('input[role="switch"]'),
];
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === label
  )!;
const press = (el: HTMLElement) =>
  act(async () => {
    el.click();
  });
const confirmOff = async () => {
  await press(toggles()[0]);
  await press(button(en["off.confirm"]));
};

describe("the tab at rest", () => {
  it("a row is its name, one line of counts and a switch; details on demand", async () => {
    mount(LIVE);
    expect(toggles()).toHaveLength(1);
    expect(toggles()[0].checked).toBe(true);
    expect(toggles()[0].getAttribute("aria-label")).toBe("Live shows");
    expect(text()).toContain(
      "2 types · 1 view · 2 processes · 1 automation · 1 home block"
    );
    expect(text()).not.toContain("Concert");

    const row = button("Live shows");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await press(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(text()).toContain("2 types: Concert, Venue");
    expect(text()).toContain("12 records and their links stay.");
    expect(text()).toContain("Its rules stay as they are.");
    expect(h.sent).toEqual([]);
  });

  it("what its install could not add is there at rest: which, why, what to do", async () => {
    const why = (n: number) => ({ name: `Item ${n}`, why: `Reason ${n}` });
    mount({
      ...LIVE,
      notAdded: {
        count: 4,
        items: [
          why(1),
          { name: "Mailbox", why: "No account is connected", setup: true },
          why(3),
          why(4),
        ],
        canRetry: true,
      },
    });
    expect(text()).toContain("4 parts were not added");
    expect(text()).toContain("Item 1: Reason 1");
    expect(text()).toContain("Mailbox: No account is connected");
    expect(text()).toContain(en["notAdded.fix"]);
    expect(text()).toContain(en["notAdded.setup"]);
    expect(
      document.querySelector('a[href="/marketplace/updates/live-shows"]')
        ?.textContent
    ).toBe(en["notAdded.door"]);
    expect(text()).not.toContain("Item 4");
    await press(button(en["notAdded.all"]));
    expect(text()).toContain("Item 4: Reason 4");
  });

  it("another member reads how many, never which; and one the catalog lost still says it", () => {
    mount({
      ...LIVE,
      adds: null,
      stays: null,
      refusal: "The template cannot be read.",
      notAdded: { count: 1, items: null, canRetry: false },
    });
    expect(text()).toContain("1 part was not added");
    expect(text()).toContain(en["notAdded.others"]);
    expect(text()).toContain(en["notAdded.reinstall"]);
    expect(
      document.querySelector('a[href^="/marketplace/updates"]')
    ).toBeNull();
  });

  it("one that is off says since when", () => {
    mount(OFF);
    expect(toggles()[0].checked).toBe(false);
    expect(text()).toContain("Off since 5 Mar 2025");
  });

  it("with an extension already there, the door to add another stays", () => {
    mount(LIVE);
    const door = document.querySelector('a[href="/marketplace"]');
    expect(door?.textContent).toBe(en["ext.add"]);
  });

  it("one the pod cannot switch: its reason and its state, no switch", () => {
    mount({
      ...LIVE,
      adds: null,
      stays: null,
      openSessions: null,
      refusal: "Its definition cannot be read now.",
    });
    expect(text()).toContain("Its definition cannot be read now.");
    expect(text()).toContain(en["state.on"]);
    expect(toggles()).toHaveLength(0);
  });
});

describe("what the read answers", () => {
  it("loading is a skeleton, never “no extensions”", () => {
    mount();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(text()).not.toContain(en["ext.none"]);
  });

  it("a failed read is an error with a way to try again, never an empty list", async () => {
    h.read = {
      isError: true,
      error: { data: { code: "INTERNAL_SERVER_ERROR" } },
    };
    mount();
    expect(text()).toContain(en["ext.failed"]);
    expect(text()).not.toContain(en["ext.none"]);
    await press(button("Try again"));
    expect(h.refetched).toBe(1);
  });

  it("no access says so, with no button that cannot help", () => {
    h.read = { isError: true, error: { data: { code: "NOT_FOUND" } } };
    mount();
    expect(text()).toContain(en["ext.noAccess"]);
    expect(button("Try again")).toBeUndefined();
  });

  it("none: what an extension is, and the door to add one", () => {
    h.read = { data: { extensions: [] } };
    mount();
    expect(text()).toContain(en["ext.none"]);
    expect(document.querySelector('a[href="/marketplace"]')).not.toBeNull();
  });
});

describe("switching off asks first", () => {
  it("sends nothing, and says what is hidden, paused, kept and needed", async () => {
    mount({
      ...LIVE,
      adds: {
        ...LIVE.adds!,
        views: [
          ...LIVE.adds!.views,
          { id: "v2", name: "Old calendar", matchedByName: true },
        ],
      },
    });
    await press(toggles()[0]);
    expect(h.sent).toEqual([]);
    const said = dialog()?.textContent ?? "";
    expect(said).toContain("Switch off Live shows?");
    expect(said).toContain(
      `${en["part.hides"]}2 types: Concert, Venue1 view: Tour calendar1 home block`
    );
    // Only what runs now is paused; the rest is named apart.
    expect(said).toContain(
      `${en["part.pauses"]}1 process: Book a venue1 automation: Remind the crew`
    );
    expect(said).toContain(`${en["part.idle"]}1 process: Old checklist`);
    expect(said).toContain("12 records and their links stay.");
    expect(said).toContain("2 open sessions continue.");
    expect(said).toContain("Tour kit (in Touring)");
    expect(said).toContain(`${en["byName.why"]} Old calendar`);
  });

  it("a view matched by its name only is listed apart and not among what is hidden", async () => {
    mount({
      ...LIVE,
      adds: {
        ...LIVE.adds!,
        views: [{ id: "v2", name: "Old calendar", matchedByName: true }],
      },
    });
    await press(toggles()[0]);
    const said = dialog()?.textContent ?? "";
    expect(said).toContain(`${en["byName.why"]} Old calendar`);
    expect(said.split(en["part.byName"])[0]).not.toContain("Old calendar");
  });

  it("says nothing of a name match or a requirement there is not", async () => {
    mount({
      ...LIVE,
      requiredBy: [],
      openSessions: 0,
      adds: { ...LIVE.adds!, views: [{ id: "v1", name: "Tour calendar" }] },
    });
    await press(toggles()[0]);
    const said = dialog()?.textContent ?? "";
    expect(said).toContain("Tour calendar");
    expect(said).not.toContain(en["part.byName"]);
    expect(said).not.toContain(en["part.unseen"]);
    expect(said).not.toContain(en["part.requiredBy"]);
    expect(said).not.toContain(en["part.sessions"]);
  });

  it("counts what the reader's access does not name, never drops it", async () => {
    mount({
      ...LIVE,
      adds: {
        ...LIVE.adds!,
        unseen: { views: 2, processes: 1, automations: 0 },
      },
    });
    expect(text()).toContain("3 views · 3 processes · 1 automation");
    await press(toggles()[0]);
    const said = dialog()?.textContent ?? "";
    expect(said).toContain("3 views: Tour calendar and 2 more");
    // Whether it runs now is not known: never said to be paused for sure.
    expect(said).toContain(`${en["part.pauses"]}1 process: Book a venue`);
    expect(said).toContain(`${en["part.unseen"]}1 process`);
  });

  it("Cancel sends nothing and leaves it on", async () => {
    mount(LIVE);
    await press(toggles()[0]);
    await press(button(en["off.cancel"]));
    expect(h.sent).toEqual([]);
    expect(toggles()[0].checked).toBe(true);
  });

  it("confirming sends it once, for this space", async () => {
    let release = () => {};
    h.gate = new Promise((done) => (release = done));
    h.answer = {
      status: "updated",
      message: "Done.",
      warnings: [],
      skipped: [],
    };
    mount(LIVE);
    await confirmOff();
    // While it runs the confirm stays, busy: a second press sends nothing.
    await press(button(en["off.confirm"]));
    expect(h.sent).toEqual([
      { workspaceId: "w1", slug: "live-shows", on: false },
    ]);
    await act(async () => release());
    expect(text()).toContain("Done.");
  });
});

describe("switching on, and the pod's answers", () => {
  it("on is direct; updated: the pod's words, warnings and what was skipped", async () => {
    h.answer = {
      status: "updated",
      message: "Live shows is on in Music. Not put back: 1 view deleted since.",
      warnings: ["Its clock starts from now."],
      skipped: ["1 view deleted since", "A block changed since"],
    };
    mount(OFF);
    await press(toggles()[0]);
    expect(dialog()).toBeNull();
    expect(h.sent).toEqual([
      { workspaceId: "w1", slug: "live-shows", on: true },
    ]);
    const said = document.querySelector('[role="status"]')?.textContent ?? "";
    expect(said).toContain("Live shows is on in Music.");
    expect(said).toContain("Its clock starts from now.");
    expect(said).toContain("A block changed since");
    // Already in the message: said once.
    expect(said.split("1 view deleted since")).toHaveLength(2);
    // Everything that draws what it brought back is read again.
    expect(h.invalidated).toEqual(
      expect.arrayContaining([
        "workspaces",
        "views",
        "profiles",
        "playbooks",
        "automations",
        "surfaces",
      ])
    );
  });

  it("unchanged: says so and reads the space again", async () => {
    h.answer = {
      status: "unchanged",
      message: "Live shows is already on.",
      warnings: [],
      skipped: [],
    };
    mount(OFF);
    await press(toggles()[0]);
    expect(text()).toContain("Live shows is already on.");
    expect(h.invalidated).toContain("workspaces");
  });

  it("proposed: waits for approval, a door to the request, no second one", async () => {
    h.answer = {
      status: "proposed",
      proposalId: "r1",
      message: "Switching an extension requires approval.",
      warnings: ["Tour kit requires it."],
      skipped: [],
    };
    mount(LIVE);
    await confirmOff();
    expect(text()).toContain("Live shows: your request waits for approval.");
    expect(text()).toContain("Tour kit requires it.");
    expect(document.querySelector('a[href="/proposal/r1"]')).not.toBeNull();
    // Nothing failed, and nothing changed yet.
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(h.invalidated).toEqual(["proposals"]);
    expect(toggles()[0].checked).toBe(true);
    expect(toggles()[0].disabled).toBe(true);
  });

  it("refused: an alert with the pod's reason, and the list is read again", async () => {
    h.refuse = Object.assign(new Error("Its definition moved since."), {
      data: { code: "BAD_REQUEST" },
    });
    mount(LIVE);
    await confirmOff();
    const said = document.querySelector('[role="alert"]')?.textContent ?? "";
    expect(said).toContain("Couldn’t switch off Live shows.");
    expect(said).toContain("Its definition moved since.");
    expect(h.invalidated).toEqual(["workspaces.extensions"]);
  });

  it("no permission is said as such", async () => {
    h.refuse = Object.assign(new Error("Admins only here."), {
      data: { code: "FORBIDDEN" },
    });
    mount(OFF);
    await press(toggles()[0]);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "You don’t have permission to switch Live shows here."
    );
  });
});

describe("the words", () => {
  it("every English key has its French, with the same arguments", () => {
    expect(catalogProblems(EXTENSIONS_CATALOGS)).toEqual([]);
  });
});
