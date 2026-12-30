// @vitest-environment jsdom
/**
 * A playbook with its OWN page (a look attached to it) opens on that page:
 * its name and the look, whole, everything else one "Details" away. The REAL
 * `ProcessObject` and `ObjectOwnPage` over the REAL React Query (a stubbed
 * `useQuery` cannot show a page that goes back to waiting for ever); the
 * frame a cell runs in and a Home's view or page stand in as one marked
 * element.
 *
 * Not seen here: a browser's layout, and what a real cell draws.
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
  answers: {} as Record<string, unknown>,
  /** Reads that never answer, and reads that fail. */
  held: new Set<string>(),
  failing: new Set<string>(),
  asked: {} as Record<string, number>,
  /** The cell cannot run: it draws the fallback it was handed. */
  cellFails: false,
  identity: undefined as unknown,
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
          return (_input: unknown, opts?: { enabled?: boolean }) =>
            useQuery({
              queryKey: [path],
              enabled: opts?.enabled,
              retry: false,
              queryFn: async () => {
                h.asked[path] = (h.asked[path] ?? 0) + 1;
                if (h.held.has(path)) await new Promise(() => undefined);
                await new Promise((r) => setTimeout(r, 2));
                if (h.failing.has(path)) throw new Error("sample failure");
                return h.answers[path] ?? null;
              },
            });
        return door(path ? `${path}.${String(key)}` : String(key));
      },
    });
  return { trpc: door("") };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/processes/x",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../../lib/exit-link", () => ({
  ExitLink: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("../use-reauth", () => ({ useReauthOnUnauthorized: () => undefined }));
vi.mock("../content/rendered-object", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../content/rendered-object")>();
  const { trpc } = await import("../../../../lib/trpc");
  return {
    ...real,
    // The basic page's body: it reads the same looks, as the real one does.
    RenderedObject: ({ fallback }: { fallback: ReactNode }) => {
      trpc.profiles.getEffectiveRenderers.useQuery({} as never, {
        retry: false,
      });
      return <div data-basic-body="">{fallback}</div>;
    },
    CellByKey: (p: {
      cellKey: string;
      identity: unknown;
      fallback: ReactNode;
    }) => {
      h.identity = p.identity;
      return h.cellFails ? (
        <>{p.fallback}</>
      ) : (
        <div data-own-cell={p.cellKey} />
      );
    },
  };
});
vi.mock("../../scope-home/scope-home", () => ({
  HomeView: (p: { viewId: string }) => <div data-own-view={p.viewId} />,
  HomePage: (p: { documentId: string }) => (
    <div data-own-document={p.documentId} />
  ),
}));

import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { ObjectPage } from "../object-page";
import type { ObjectFrame } from "./object-frame";
import { ProcessObject } from "./process-object";

const FRAME: ObjectFrame = {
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

const playbookRead = (needs: ProcessNeed[] = []) => ({
  playbook: {
    id: PLAYBOOK,
    name: "Make a surface",
    description: "Find, choose, create.",
    workspaceId: SPACE,
    status: "active",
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

/** The pod's answer: this look attached to the playbook, or none. */
const looks = (detail: unknown) => ({
  "entity-detail": null,
  sources: {},
  attached: { "entity-detail": detail, "entity-card": null },
});
const OWN_CELL = {
  surface: { type: "cell_instance", id: PAGE },
  body: "cell",
  cellKey: "generated:make-something",
};

let root: Root;
let host: HTMLDivElement;
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 120));
  });
async function open() {
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ProcessObject id={PLAYBOOK} frame={FRAME} viewerIsPodAdmin={false} />
      </QueryClientProvider>
    )
  );
  await settle();
}
const words = () => host.textContent ?? "";
const button = (within: ParentNode, name: string) =>
  [...within.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === name
  );
const press = async (b: HTMLButtonElement | undefined) => {
  expect(b).toBeDefined();
  act(() => b!.click());
  await settle();
};
const sheet = () => document.querySelector('[role="dialog"]');
/** What only the basic page says. */
const BASIC = ["Who may run it", "Version", "Installed from"];

beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.held.clear();
  h.failing.clear();
  h.asked = {};
  h.cellFails = false;
  h.identity = undefined;
  h.answers = {
    "playbooks.process": playbookRead(),
    "workspaces.list": [{ id: SPACE, name: "Builder" }],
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

describe("a playbook with its own page", () => {
  it("shows its name and that page, with Details as the only control", async () => {
    await open();
    expect(host.querySelector("h1")?.textContent).toBe("Make a surface");
    expect(
      host.querySelector('[data-own-cell="generated:make-something"]')
    ).not.toBeNull();
    // The cell is told which playbook it is the page of.
    expect(h.identity).toEqual({ anchor: { kind: "playbook", id: PLAYBOOK } });
    for (const said of [...BASIC, "Pause", "Find, choose, create."])
      expect(words()).not.toContain(said);
    const controls = [...host.querySelectorAll("button, a[href]")];
    expect(controls.map((c) => c.textContent?.trim())).toEqual(["Details"]);
  });

  it("keeps all the rest one Details away, the page still under it", async () => {
    await open();
    expect(sheet()).toBeNull();
    await press(button(host, "Details"));
    const said = sheet()?.textContent ?? "";
    for (const part of [...BASIC, "Pause", "Technical details"])
      expect(said).toContain(part);
    // Its own page is not drawn a second time in there.
    expect(sheet()!.querySelector("[data-own-cell]")).toBeNull();
    expect(host.querySelector("[data-own-cell]")).not.toBeNull();
  });

  it("opens a view or a document attached as its page the same way", async () => {
    h.answers[LOOKS] = looks({
      surface: { type: "document", id: PAGE },
      body: "html",
    });
    await open();
    expect(host.querySelector(`[data-own-document="${PAGE}"]`)).not.toBeNull();
    expect(words()).not.toContain("Who may run it");
  });

  it("keeps a missing connection in sight, and it opens Details", async () => {
    h.answers["playbooks.process"] = playbookRead([
      need("need:code-host", "need"),
    ]);
    await open();
    const line = host.querySelector<HTMLButtonElement>(
      "[data-own-page-blocked]"
    );
    expect(line?.textContent).toContain("isn’t connected yet");
    await press(line ?? undefined);
    expect(sheet()?.textContent).toContain("Who may run it");
  });

  it("says nothing of a tool the playbook only lists: an agent brings its own", async () => {
    h.answers["playbooks.process"] = playbookRead([
      need("synap_ask", "capability"),
    ]);
    await open();
    expect(host.querySelector("[data-own-cell]")).not.toBeNull();
    expect(host.querySelector("[data-own-page-blocked]")).toBeNull();
  });
});

describe("while it is not known whether it has its own page", () => {
  it("waits: the basic page is never shown first", async () => {
    h.held.add(LOOKS);
    await open();
    expect(words()).toBe("Loading process…");
  });
});

describe("a playbook with no page of its own", () => {
  it("is the basic page: a look of every playbook is not its own", async () => {
    h.answers[LOOKS] = {
      ...looks(null),
      "entity-detail": { kind: "cell", cellKey: "cell:acme:playbook" },
      sources: { "entity-detail": "workspace" },
    };
    await open();
    expect(host.querySelector("[data-basic-body]")).not.toBeNull();
    for (const said of [...BASIC, "Pause"]) expect(words()).toContain(said);
    expect(host.querySelector('[aria-haspopup="dialog"]')).toBeNull();
    expect(words()).not.toContain("Its own page");
  });
});

describe("an own page that cannot be shown", () => {
  it("gives way to the basic page with one line, and Try again draws it", async () => {
    h.cellFails = true;
    await open();
    expect(words()).toContain("Its own page couldn’t be shown.");
    for (const said of BASIC) expect(words()).toContain(said);
    // Not asked to a renderer again: it could draw the same failure.
    expect(host.querySelector("[data-basic-body]")).toBeNull();
    h.cellFails = false;
    await press(button(host, "Try again"));
    expect(host.querySelector("[data-own-cell]")).not.toBeNull();
    expect(words()).not.toContain("Who may run it");
  });

  it("is said when it is one this reader cannot open", async () => {
    h.answers[LOOKS] = looks({ surface: null, body: "hidden", hidden: true });
    await open();
    expect(words()).toContain("Its own page couldn’t be shown.");
    expect(words()).toContain("Who may run it");
    expect(button(host, "Try again")).toBeUndefined();
  });

  it("a read that fails settles on the basic page, never waits for ever", async () => {
    h.failing.add(LOOKS);
    await open();
    await settle();
    expect(host.querySelector("[data-basic-body]")).not.toBeNull();
    expect(words()).toContain("Who may run it");
    // Once for the page, once for its body: not a loop.
    expect(h.asked[LOOKS]).toBeLessThanOrEqual(2);
  });
});
