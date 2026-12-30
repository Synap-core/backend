// @vitest-environment jsdom
/**
 * An object's two versions, on a playbook: the page chosen for it takes the
 * whole view, its normal version is one link away, and that link's address
 * opens it again. The REAL `ProcessObject` and `ObjectVersions` over the REAL
 * React Query (a stubbed `useQuery` cannot show a page that goes back to
 * waiting for ever); the frame a cell runs in and a view or a document stand
 * in as one marked element.
 *
 * Not seen here: a browser's layout (what the button covers), and what a real
 * cell draws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import type { ProcessNeed } from "@synap-core/types/processes";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const PLAYBOOK = "11111111-1111-4111-8111-111111111111";
const SPACE = "44444444-4444-4444-8444-444444444444";
const PAGE = "55555555-5555-4555-8555-555555555555";
const LOOKS = "profiles.getEffectiveRenderers";

const h = vi.hoisted(() => ({
  /** By door; a function answers by what it is asked. */
  answers: {} as Record<string, unknown>,
  /** Reads that never answer, and reads that fail. */
  held: new Set<string>(),
  failing: new Set<string>(),
  asked: {} as Record<string, number>,
  /** Reads on their way (a held one never lands, so it is not counted). */
  underWay: 0,
  /** The chosen page cannot be drawn: it draws the fallback it was handed. */
  pageFails: false,
  identity: undefined as unknown,
  place: undefined as unknown,
  /** The page's address query. */
  search: "",
  pushed: [] as string[],
  picking: false,
  /** What the chosen page draws. */
  inside: null as unknown,
}));

vi.mock("../../../../lib/trpc", () => {
  const door = (path: string): unknown =>
    new Proxy(() => undefined, {
      get: (_t, key) => {
        if (key === "useUtils") return () => door("utils");
        if (key === "useMutation")
          return () => ({
            mutate: () => undefined,
            mutateAsync: async () => ({}),
            isPending: false,
            error: null,
          });
        if (key === "useQuery")
          return (input: unknown, opts?: { enabled?: boolean }) =>
            useQuery({
              queryKey: [path, input],
              enabled: opts?.enabled,
              retry: false,
              queryFn: async () => {
                h.asked[path] = (h.asked[path] ?? 0) + 1;
                if (h.held.has(path)) await new Promise(() => undefined);
                h.underWay++;
                await new Promise((r) => setTimeout(r, 2));
                h.underWay--;
                if (h.failing.has(path)) throw new Error("sample failure");
                const answer = h.answers[path] ?? null;
                return typeof answer === "function" ? answer(input) : answer;
              },
            });
        return door(path ? `${path}.${String(key)}` : String(key));
      },
    });
  return { trpc: door("") };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: (href: string) => void h.pushed.push(href),
    replace: vi.fn(),
  }),
  usePathname: () => "/processes/x",
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("../../../../lib/exit-link", () => ({
  ExitLink: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("../use-reauth", () => ({ useReauthOnUnauthorized: () => undefined }));
vi.mock("../content/rendered-object", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../content/rendered-object")>();
  const { useDrawnRenderer } = await import("../content/renderer-pick");
  return {
    ...real,
    // The normal version's body: which cell the REAL resolution gives it.
    RenderedObject: (p: {
      subject: Parameters<typeof useDrawnRenderer>[0];
      workspaceId: string | null;
      fallback: ReactNode;
    }) => {
      const { drawn } = useDrawnRenderer(p.subject, p);
      return <div data-normal-body={drawn.cellKey ?? ""}>{p.fallback}</div>;
    },
    CellByKey: (p: {
      cellKey: string;
      identity: unknown;
      page?: unknown;
      fallback: ReactNode;
    }) => {
      h.identity = p.identity;
      h.place = p.page;
      return h.pageFails ? (
        <>{p.fallback}</>
      ) : (
        <div data-own-cell={p.cellKey}>{h.inside as ReactNode}</div>
      );
    },
  };
});
vi.mock("../../scope-home/scope-home", () => ({
  HomeView: (p: { viewId: string }) => <div data-own-view={p.viewId} />,
  HomePage: (p: { documentId: string; failed?: ReactNode }) =>
    h.pageFails ? <>{p.failed}</> : <div data-own-document={p.documentId} />,
  useHomeControl: () => ({ open: () => void (h.picking = true) }),
  HomePicker: () => null,
}));

import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { ObjectPage } from "../object-page";
import { CreateItsPage } from "./create-its-page";
import type { ObjectFrame } from "./object-frame";
import { ProcessObject } from "./process-object";

const FRAME: ObjectFrame = {
  full: "console",
  loading: (label) => <p>{label}</p>,
  failure: ({ failure }) => <p>{failure.title}</p>,
  object: (props) => <ObjectPage {...props} />,
};

const need = (slug: string, kind: ProcessNeed["kind"]): ProcessNeed => ({
  slug,
  kind,
  source: "tools",
  state: "empty",
  providers: [],
  steps: [],
  label: null,
});

const playbookRead = (needs: ProcessNeed[] = [], status = "active") => ({
  playbook: {
    id: PLAYBOOK,
    name: "Make a surface",
    description: "Find, choose, create.",
    workspaceId: SPACE,
    status,
    version: 4,
    executor: "is-agent",
    runner: null,
    scope: "session",
    subjectProfileSlug: null,
    preApprovedVersion: null,
    installedFrom: null,
    updateAvailable: null,
  },
  when: { automations: [], workers: [], manualStart: true },
  steps: [],
  checks: { criteria: [], gates: [] },
  moves: null,
  needs,
  skills: [],
  runs: {
    counts: {
      open: 0,
      needsYou: 0,
      doneThisWeek: 0,
      failedThisWeek: 0,
      total: 0,
    },
    recent: [],
  },
  health: { state: "healthy", reason: "healthy", runId: null },
  unavailable: [],
});

const DEFAULT_CELL = "cell:synap:flow";
const KIND_CELL = "cell:crm:playbook";
/** The pod's cells: its pack, which draws a playbook by default, and one more. */
const STATUS = {
  bundle: { slug: "synap", version: "1", setSha256: "s", reactVersion: "19" },
  defaults: { playbook: "flow" },
  packs: [
    {
      slug: "synap",
      version: "1",
      setSha256: "s",
      source: "synap",
      defaults: { playbook: "flow" },
      cells: [DEFAULT_CELL],
    },
  ],
  choices: { default: null, types: {} },
  installed: [DEFAULT_CELL, KIND_CELL].map((key) => ({
    key,
    runtime: "frame",
    contentKind: "entity-detail",
    viewTypes: [],
  })),
};

/** The pod's answer: this look attached to the playbook, or bound to its kind. */
const looks = (attached: unknown, bound: string | null = null) => ({
  "entity-detail": bound && { kind: "cell", cellKey: bound },
  sources: { "entity-detail": bound ? "workspace" : null },
  attached: { "entity-detail": attached, "entity-card": null },
});
// A cell that lives in one space: the pod-wide list does not name it.
const OWN_CELL = {
  surface: { type: "cell_instance", id: PAGE },
  body: "cell",
  cellKey: "generated:make-something",
};
const OWN_DOCUMENT = {
  surface: { type: "document", id: PAGE },
  body: "html",
};

let root: Root;
let host: HTMLDivElement;
/** Until nothing is read for a while: a fixed wait is too short on a busy machine. */
async function settle() {
  for (let quiet = 0, turns = 0; quiet < 6 && turns < 250; turns++) {
    await act(() => new Promise<void>((r) => setTimeout(r, 20)));
    quiet = h.underWay === 0 ? quiet + 1 : 0;
  }
}
/** Opens the playbook afresh, as a new visit does. */
const open = (frame: ObjectFrame = FRAME) =>
  show(<ProcessObject id={PLAYBOOK} frame={frame} viewerIsPodAdmin={false} />);
async function show(page: ReactNode) {
  act(() => root?.unmount());
  root = createRoot(host);
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        {page}
      </QueryClientProvider>
    )
  );
  await settle();
}
const words = () => host.textContent ?? "";
const page = () => host.querySelector<HTMLElement>("[data-own-cell]");
const body = () => host.querySelector<HTMLElement>("[data-normal-body]");
const link = () =>
  host.querySelector<HTMLAnchorElement>("[data-version-switch]");
/** What only the normal version says. */
const NORMAL = ["Who may run it", "Version", "Installed from", "Pause"];

beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.held.clear();
  h.failing.clear();
  h.asked = {};
  h.pageFails = false;
  h.identity = undefined;
  h.place = undefined;
  h.search = "";
  h.pushed = [];
  h.picking = false;
  h.inside = null;
  h.answers = {
    "playbooks.process": playbookRead(),
    "workspaces.list": [{ id: SPACE, name: "Builder" }],
    "renderers.status": STATUS,
    [LOOKS]: looks(OWN_CELL),
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

describe("a playbook a page was chosen for", () => {
  it("is that page alone: no header, no facts, one named link", async () => {
    await open();
    expect(page()?.dataset.ownCell).toBe("generated:make-something");
    // The cell is told which playbook it is the page of.
    expect(h.identity).toEqual({ anchor: { kind: "playbook", id: PLAYBOOK } });
    expect(host.querySelector("header")).toBeNull();
    // Its name is there for a screen reader only.
    expect(words()).toBe("Make a surface");
    expect(host.querySelector("h1")?.className).toContain("sr-only");
    expect([...host.querySelectorAll("button, a[href]")]).toEqual([link()]);
    expect(link()?.getAttribute("aria-label")).toBe("Normal version");
    expect(link()?.getAttribute("href")).toBe("/processes/x?version=normal");
    // Before the page, so Tab reaches it first.
    expect(
      link()!.compareDocumentPosition(page()!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("has its normal version at its own address, drawn by default, with the way back", async () => {
    h.search = "version=normal";
    await open();
    for (const said of NORMAL) expect(words()).toContain(said);
    expect(page()).toBeNull();
    expect(body()?.dataset.normalBody).toBe(DEFAULT_CELL);
    expect(link()?.getAttribute("aria-label")).toBe("Back to its page");
    expect(link()?.getAttribute("href")).toBe("/processes/x");
  });

  it("opens the normal version for a link that points into it, not for one beside it", async () => {
    window.history.replaceState(null, "", "/processes/x?tab=runs");
    h.search = "tab=runs";
    await open();
    expect(words()).toContain("Who may run it");
    // Its own address from now on: leaving that tab stays in this version.
    expect(window.location.search).toBe("?tab=runs&version=normal");
    h.search = "beside=entity%3Aabc";
    await open();
    expect(page()).not.toBeNull();
    // The switch keeps what is open beside.
    expect(link()?.getAttribute("href")).toBe(
      "/processes/x?beside=entity%3Aabc&version=normal"
    );
  });

  it("chosen for every playbook counts too, and is not drawn again in the normal version", async () => {
    h.answers[LOOKS] = looks(null, KIND_CELL);
    await open();
    expect(page()?.dataset.ownCell).toBe(KIND_CELL);
    h.search = "version=normal";
    await open();
    expect(body()?.dataset.normalBody).toBe(DEFAULT_CELL);
  });

  it("a page its space's template gave the kind opens the same way: that cell lives in the space", async () => {
    const TEMPLATE_CELL = "cell:sales:playbook-page";
    h.answers[LOOKS] = looks(null, TEMPLATE_CELL);
    h.answers["renderers.status"] = (asked?: { workspaceId?: string }) => ({
      ...STATUS,
      installed:
        asked?.workspaceId === SPACE
          ? [
              ...STATUS.installed,
              { ...STATUS.installed[1]!, key: TEMPLATE_CELL },
            ]
          : STATUS.installed,
    });
    await open();
    expect(page()?.dataset.ownCell).toBe(TEMPLATE_CELL);
    expect(host.querySelector("header")).toBeNull();
    expect(link()?.getAttribute("href")).toBe("/processes/x?version=normal");
    // A reader who is not told of that cell: the normal version, which says
    // a page was chosen and nothing of what it is.
    h.answers["renderers.status"] = STATUS;
    await open();
    expect(page()).toBeNull();
    expect(words()).toContain("You can’t open the page chosen for this");
    expect(words()).toContain("Who may run it");
    expect(host.innerHTML).not.toContain(TEMPLATE_CELL);
    // A name only the desktop app draws is no page here, and no news.
    h.answers[LOOKS] = looks(null, "entity-detail-task");
    await open();
    expect(words()).not.toContain("page chosen");
  });

  it("a link of the page to this same playbook goes to the normal version, any other as it is", async () => {
    const went = vi.fn((e: Event) => e.preventDefault());
    host.addEventListener("click", went);
    h.inside = (
      <>
        <a href={`/open/playbook/${PLAYBOOK}`}>itself</a>
        <a href={`/open/playbook/${SPACE}`}>another</a>
      </>
    );
    await open();
    const [itself, another] = page()!.querySelectorAll("a");
    act(() => itself!.click());
    expect(h.pushed).toEqual(["/processes/x?version=normal"]);
    expect(went).not.toHaveBeenCalled();
    act(() => another!.click());
    expect(h.pushed).toHaveLength(1);
    expect(went).toHaveBeenCalledTimes(1);
  });

  it("a cell made in its space and attached to it opens, though no list names it", async () => {
    // As the pod lists them to a reader of no space: `OWN_CELL` is not there.
    expect(STATUS.installed.map((c) => c.key)).not.toContain(OWN_CELL.cellKey);
    await open();
    expect(page()?.dataset.ownCell).toBe(OWN_CELL.cellKey);
    expect(host.querySelector("header")).toBeNull();
  });

  it("holds its button to the foot of what is in sight, in both versions", async () => {
    for (const search of ["", "version=normal"]) {
      h.search = search;
      await open();
      const holder = link()!.parentElement!;
      // What a banner over the page, or a scroll, needs (seen as classes: no
      // layout here). Last of a column, so it sits at the foot.
      for (const c of ["sticky", "bottom-0", "order-last"])
        expect(holder.classList.contains(c), c).toBe(true);
      expect(holder.parentElement!.classList.contains("flex-col")).toBe(true);
    }
  });

  it("the pack's own default cell is no choice, even bound to the kind", async () => {
    h.answers[LOOKS] = looks(null, DEFAULT_CELL);
    await open();
    expect(page()).toBeNull();
    expect(body()?.dataset.normalBody).toBe(DEFAULT_CELL);
    expect(link()).toBeNull();
  });

  it("opens a document chosen as its page the same way", async () => {
    h.answers[LOOKS] = looks(OWN_DOCUMENT);
    await open();
    expect(host.querySelector(`[data-own-document="${PAGE}"]`)).not.toBeNull();
    expect(words()).not.toContain("Who may run it");
  });

  it("marks the button when a connection is missing or it is paused, with the words", async () => {
    await open();
    expect(host.querySelector("[data-version-mark]")).toBeNull();
    for (const [read, said] of [
      [playbookRead([need("need:code-host", "need")]), "isn’t connected yet"],
      [playbookRead([], "paused"), "Paused"],
    ] as const) {
      h.answers["playbooks.process"] = read;
      await open();
      expect(host.querySelector("[data-version-mark]")).not.toBeNull();
      expect(link()?.getAttribute("aria-label")).toContain(said);
      // Never a line over the page.
      expect(words()).toBe("Make a surface");
    }
  });
});

describe("a frame that is not the object's full page (beside, a card)", () => {
  const CARD: ObjectFrame = { ...FRAME, full: undefined };
  const BESIDE: ObjectFrame = {
    ...CARD,
    page: ({ kind, id, title, cell }) => (
      <main data-page-of={`${kind}:${id}`} aria-label={title}>
        {cell({ placement: "side", hostInset: { start: 0, end: 72 } })}
      </main>
    ),
  };
  const PAGE_CELL = "widgetDefinitions.get";

  it("draws it as before: one version, the chosen look in its body", async () => {
    h.answers[LOOKS] = looks(null, KIND_CELL);
    for (const frame of [CARD, BESIDE]) {
      await open(frame);
      expect(body()?.dataset.normalBody).toBe(KIND_CELL);
      expect(host.querySelector("[data-page-of]")).toBeNull();
      expect(link()).toBeNull();
    }
  });

  it("a chosen cell made to be a page takes the panel, told its place, with no switch", async () => {
    h.answers[PAGE_CELL] = { defaultConfig: { presentation: "page" } };
    await open(BESIDE);
    const panel = host.querySelector(`[data-page-of="playbook:${PLAYBOOK}"]`);
    expect(panel?.contains(page())).toBe(true);
    expect(h.place).toEqual({
      placement: "side",
      hostInset: { start: 0, end: 72 },
    });
    expect(words()).toBe("");
    expect(link()).toBeNull();
  });

  it("the same cell on the full page keeps its window controls, and has the switch", async () => {
    h.answers[PAGE_CELL] = { defaultConfig: { presentation: "page" } };
    await open({ ...BESIDE, full: "window" });
    expect(host.querySelector("[data-page-of]")?.contains(page())).toBe(true);
    expect(link()?.getAttribute("href")).toBe("/processes/x?version=normal");
  });

  it("the address of the page it sits beside never opens its normal version", async () => {
    h.answers[PAGE_CELL] = { defaultConfig: { presentation: "page" } };
    h.search = "tab=runs";
    await open(BESIDE);
    expect(page()).not.toBeNull();
  });
});

describe("while it is not known whether a page was chosen", () => {
  it("waits: the normal version is never shown first", async () => {
    h.held.add(LOOKS);
    await open();
    expect(words()).toBe("Loading process…");
  });
});

describe("a playbook no page was chosen for", () => {
  it("is its normal version, with no switch", async () => {
    h.answers[LOOKS] = looks(null);
    await open();
    for (const said of NORMAL) expect(words()).toContain(said);
    expect(link()).toBeNull();
    expect(words()).not.toContain("Its page");
  });
});

describe("a chosen page that cannot be shown", () => {
  it.each([
    ["a cell", OWN_CELL],
    ["a document", OWN_DOCUMENT],
  ])("%s: the normal version, one line, and Try again", async (_n, look) => {
    h.answers[LOOKS] = looks(look);
    h.pageFails = true;
    await open();
    expect(words()).toContain("Its page couldn’t be shown");
    for (const said of NORMAL) expect(words()).toContain(said);
    expect(body()?.dataset.normalBody).toBe(DEFAULT_CELL);
    h.pageFails = false;
    const again = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Try again"
    );
    act(() => again!.click());
    await settle();
    expect(words()).not.toContain("Who may run it");
    expect(
      host.querySelector("[data-own-cell], [data-own-document]")
    ).not.toBeNull();
  });

  it("is said when it is one this reader cannot open", async () => {
    h.answers[LOOKS] = looks({ surface: null, body: "hidden", hidden: true });
    await open();
    expect(words()).toContain("You can’t open the page chosen for this");
    expect(words()).toContain("Who may run it");
    expect(link()).toBeNull();
  });

  it("a read that fails settles on the normal version, never waits for ever", async () => {
    h.failing.add(LOOKS);
    await open();
    await settle();
    expect(words()).toContain("Who may run it");
    // Said, once: never as if no page had been chosen.
    expect(words().match(/couldn’t be read/g)).toHaveLength(1);
    // Once for the page, once for its body: not a loop.
    expect(h.asked[LOOKS]).toBeLessThanOrEqual(2);
  });
});

describe("the page of a playbook opened for an object", () => {
  const DEAL = "66666666-6666-4666-8666-666666666666";
  beforeEach(() => {
    h.answers["entities.get"] = { entity: { title: "Acme renewal" } };
  });

  it("is told which one, by name, once it can say it", async () => {
    h.search = `subject=entity:${DEAL}`;
    h.held.add("entities.get");
    await open();
    expect(page()).toBeNull();
    h.held.clear();
    await open();
    expect(h.identity).toEqual({
      anchor: { kind: "playbook", id: PLAYBOOK },
      filters: { subject: { kind: "entity", id: DEAL, title: "Acme renewal" } },
    });
    // The normal version is one press away, and keeps it for the way back.
    expect(link()?.getAttribute("href")).toContain("subject=entity");
  });

  it("is told of an object this reader cannot read without a name, and of nothing malformed", async () => {
    h.search = `subject=entity:${DEAL}`;
    h.failing.add("entities.get");
    await open();
    expect(h.identity).toMatchObject({
      filters: { subject: { kind: "entity", id: DEAL } },
    });
    h.search = "subject=entity:not-an-id";
    await open();
    expect(h.identity).toEqual({ anchor: { kind: "playbook", id: PLAYBOOK } });
  });
});

describe("a playbook no page was chosen for", () => {
  const MAKER = "77777777-7777-4777-8777-777777777777";
  const invite = () =>
    host.querySelector<HTMLButtonElement>("[data-create-page]");
  beforeEach(() => {
    h.answers[LOOKS] = looks(null);
    h.answers["workspaces.list"] = [
      { id: SPACE, name: "Builder", role: "editor" },
    ];
    h.answers["playbooks.listAllPage"] = { playbooks: [{ id: MAKER }] };
  });

  it("invites to make one, for this playbook, through the pod's own playbook", async () => {
    await open();
    expect(link()).toBeNull();
    expect(invite()?.getAttribute("aria-label")).toBe("Create its page");
    // First for the keyboard, before anything the page draws.
    expect(host.querySelector("button, a[href]")).toBe(invite());
    act(() => invite()!.click());
    await settle();
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ];
    // No picker of pages serves a playbook: one row, never one that does nothing.
    expect(rows.map((r) => r.textContent)).toEqual(["Make a page"]);
    act(() => rows[0]!.click());
    await settle();
    expect(h.pushed).toEqual([
      `/open/playbook/${MAKER}?subject=playbook%3A${PLAYBOOK}`,
    ]);
  });

  it("does not, for a reader who could not give it one, on a pod that cannot make one, or beside a page", async () => {
    h.answers["workspaces.list"] = [
      { id: SPACE, name: "Builder", role: "viewer" },
    ];
    await open();
    expect(words()).toContain("Who may run it");
    expect(invite()).toBeNull();
    expect(h.asked["playbooks.listAllPage"]).toBeUndefined();

    h.answers["workspaces.list"] = [
      { id: SPACE, name: "Builder", role: "editor" },
    ];
    h.answers["playbooks.listAllPage"] = { playbooks: [] };
    await open();
    expect(h.asked["playbooks.listAllPage"]).toBe(1);
    expect(invite()).toBeNull();

    h.answers["playbooks.listAllPage"] = { playbooks: [{ id: MAKER }] };
    await open({ ...FRAME, full: undefined });
    expect(invite()).toBeNull();
  });

  it("offers the pages there are where a picker serves them, and nothing where nothing can be", async () => {
    const at = (kind: string) =>
      show(
        <CreateItsPage kind={kind} id={PAGE} title="Acme" workspaceId={SPACE} />
      );
    const rows = async () => {
      act(() => invite()!.click());
      await settle();
      return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    };
    await at("project");
    expect((await rows()).map((r) => r.textContent)).toEqual([
      "Make a page",
      "Use an existing one",
    ]);
    // A pod that cannot make one still has the pages it has.
    h.answers["playbooks.listAllPage"] = { playbooks: [] };
    await at("track");
    const [existing, ...more] = await rows();
    expect(existing?.textContent).toBe("Use an existing one");
    expect(more).toEqual([]);
    act(() => existing!.click());
    expect(h.picking).toBe(true);
    // Nothing can be attached to these, and they pick no look themselves.
    h.answers["playbooks.listAllPage"] = { playbooks: [{ id: MAKER }] };
    for (const kind of ["automation", "run", "capability", "document"]) {
      await at(kind);
      expect(invite(), kind).toBeNull();
    }
  });

  it("opens an object's own way to pick its look (a document, a view), for who may write there", async () => {
    const at = () =>
      show(
        <CreateItsPage
          kind="view"
          id={PAGE}
          title="Acme"
          workspaceId={SPACE}
          pickLook={(button) => <div data-own-picker>{button}</div>}
        />
      );
    await at();
    expect(host.querySelector("[data-own-picker]")?.contains(invite())).toBe(
      true
    );
    expect(invite()?.getAttribute("aria-label")).toBe("Create its page");
    // Its own picker, not the pod's playbook: that is not even asked for.
    expect(h.asked["playbooks.listAllPage"]).toBeUndefined();
    h.answers["workspaces.list"] = [
      { id: SPACE, name: "Builder", role: "viewer" },
    ];
    await at();
    expect(invite()).toBeNull();
  });

  it("does not while its page is known, unread or hidden", async () => {
    for (const look of [
      OWN_CELL,
      { surface: null, body: "hidden", hidden: true },
    ]) {
      h.answers[LOOKS] = looks(look);
      h.search = "version=normal";
      await open();
      expect(words()).toContain("Who may run it");
      expect(invite()).toBeNull();
    }
    h.failing.add(LOOKS);
    await open();
    expect(invite()).toBeNull();
  });
});
