/**
 * Display opened inside a space or a project filters to it (founder, 15 Dec
 * 2026): every place, every read and every count goes through ONE rule
 * (`console/display-where.ts`). Measured live before this: Views and boards
 * ignored a space; a project was ignored by every place; the sidebar's counts
 * and "N views are not drawn here" were the whole pod's everywhere.
 *
 * Drawn through the real places and hooks, with a tRPC stand-in that records
 * what each read is asked and answers per input: a place asks the pod for its
 * scope (`workspaceId` / `projectId`), the lists the page filters itself
 * (Looks, Cells) keep what lives in the scope's spaces, and the counts follow
 * the scope.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WIDGET_DEFINITIONS } from "@synap-core/types/renderables";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";
const C = "cccccccc-0000-4000-8000-000000000003";
const P = "dddddddd-0000-4000-8000-000000000004";

type Answer = unknown | ((input: unknown) => unknown);

const h = vi.hoisted(() => {
  const calls: { path: string; input: unknown }[] = [];
  const answers: Record<string, unknown> = {};
  const failing = new Set<string>();
  const result = (
    path: string,
    input: unknown,
    opts?: { enabled?: boolean }
  ) => {
    // A disabled query asks the pod nothing: not a read.
    if (opts?.enabled !== false) calls.push({ path, input });
    const a = answers[path];
    const data =
      typeof a === "function" ? (a as (i: unknown) => unknown)(input) : a;
    const isError = failing.has(path);
    return {
      data: isError ? undefined : data,
      isLoading: !isError && data === undefined,
      isSuccess: !isError && data !== undefined,
      isError,
      error: null,
      refetch: () => {},
      hasNextPage: false,
      isFetchingNextPage: false,
      isFetchNextPageError: false,
      fetchNextPage: () => {},
    };
  };
  // Any `trpc.<a>.<b>.useQuery(input)` records and answers; a mutation is
  // idle; `useUtils()` and its doors are no-ops.
  const node = (path: string[]): unknown =>
    new Proxy(function () {}, {
      get(_t, key) {
        if (typeof key === "symbol" || key === "then") return undefined;
        const p = path.join(".");
        if (key === "useQuery" || key === "useInfiniteQuery")
          return (input: unknown, opts?: { enabled?: boolean }) =>
            result(p, input, opts);
        if (key === "useMutation")
          return () => ({
            mutate: () => {},
            reset: () => {},
            isPending: false,
            error: null,
          });
        if (key === "useUtils") return () => node(["utils"]);
        if (key === "useQueries")
          return (build: (q: unknown) => { path: string; input: unknown }[]) =>
            build(describer([])).map((d) => result(d.path, d.input));
        return node([...path, key]);
      },
      apply: () => undefined,
    });
  const describer = (path: string[]): unknown =>
    new Proxy(function () {}, {
      get(_t, key) {
        if (typeof key === "symbol" || key === "then") return undefined;
        return describer([...path, key]);
      },
      apply: (_t, _this, args: unknown[]) => ({
        path: path.join("."),
        input: args[0],
      }),
    });
  return {
    calls,
    answers,
    failing,
    trpc: node([]),
    search: "",
    /** The project's census has not answered yet. */
    projectUnread: false,
  };
});

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  usePathname: () => "/display/views",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("../../../../lib/trpc", () => ({ trpc: h.trpc }));

import { useCells } from "../blocks/cells/_lib/use-cells";
import { usePages } from "../pages/_lib/use-pages";
import { AttachedSurfacesTab } from "./attached/attached-tab";
import { useKindLooks } from "./kind-looks/use-kind-looks";
import { useDisplayCounts } from "./use-display-counts";
import { ViewsTab } from "../views/_lib/views-tab";
import { useUndrawnViews } from "../views/_lib/use-views-attention";
import type { CountRead } from "./display-counts";
import type { DisplayTabKey } from "./display-tabs";

const builtIns = WIDGET_DEFINITIONS.filter((d) => !d.aliasOf).length;

function answer(path: string, a: Answer) {
  h.answers[path] = a;
}
function asked(path: string): Record<string, unknown>[] {
  return h.calls
    .filter((c) => c.path === path)
    .map((c) => (c.input ?? {}) as Record<string, unknown>);
}
/** The place part of what a door was asked. */
function place(input: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  if ("workspaceId" in input) out.workspaceId = input.workspaceId;
  if ("projectId" in input) out.projectId = input.projectId;
  return out;
}

/** The census per place: a space's views, a project's, the pod's. */
const VIEWS_BY_PLACE: Record<string, number> = { [A]: 3, [P]: 7, pod: 20 };
function viewsAnswer(input: unknown) {
  const i = (input ?? {}) as { workspaceId?: string; projectId?: string };
  const n = VIEWS_BY_PLACE[i.workspaceId ?? i.projectId ?? "pod"] ?? 0;
  if (i.projectId && h.projectUnread) return undefined;
  return {
    items: [],
    total: n,
    typeCounts: [{ type: "whiteboard", count: n }],
    layoutCounts: [{ type: "whiteboard", render: null, count: n }],
    // The project's spaces the pod read (the census names them).
    projectSpaceIds: i.projectId === P ? [A, B] : null,
  };
}

beforeEach(() => {
  h.calls.length = 0;
  h.failing.clear();
  for (const k of Object.keys(h.answers)) delete h.answers[k];
  h.search = "";
  h.projectUnread = false;
  answer("views.adminList", viewsAnswer);
  answer("renderers.status", { installed: [] });
  answer("documents.adminListPages", (input: unknown) => ({
    items: [],
    total: (input as { projectId?: string }).projectId ? 4 : 9,
  }));
  answer("workspaces.adminListAll", [
    { id: A, name: "Sales" },
    { id: B, name: "Ops" },
    { id: C, name: "Brand" },
  ]);
  answer("widgetDefinitions.listMeta", [
    { typeKey: "cell:a", name: "In A", description: null, workspaceId: A },
    { typeKey: "cell:b", name: "In B", description: null, workspaceId: B },
    { typeKey: "cell:c", name: "In C", description: null, workspaceId: C },
    { typeKey: "cell:pod", name: "Pod", description: null, workspaceId: null },
  ]);
  answer("surfaces.usageHealth", { usage: [] });
  answer("profiles.list", {
    profiles: [
      { id: "1", slug: "deal", displayName: "Deal", workspaceId: A },
      { id: "2", slug: "ticket", displayName: "Ticket", workspaceId: B },
      { id: "3", slug: "post", displayName: "Post", workspaceId: C },
      { id: "4", slug: "person", displayName: "Person", workspaceId: null },
    ],
  });
});

function probe<T>(use: () => T): T {
  let out: T | undefined;
  function Probe() {
    out = use();
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return out as T;
}

describe("Views and boards follows the scope", () => {
  it("in a space: the list and its census ask for that space", () => {
    h.search = `scope=workspace:${A}&space=${A}`;
    renderToStaticMarkup(<ViewsTab />);
    const reads = asked("views.adminList");
    expect(reads.length).toBeGreaterThan(0);
    for (const input of reads) expect(place(input)).toEqual({ workspaceId: A });
  });

  it("in a project: the list and its census ask for the project", () => {
    h.search = `scope=project:${P}`;
    renderToStaticMarkup(<ViewsTab />);
    const reads = asked("views.adminList");
    expect(reads.length).toBeGreaterThan(0);
    for (const input of reads) expect(place(input)).toEqual({ projectId: P });
  });

  it("in a project, the chip narrows the list to one of its spaces; the census stays the project's", () => {
    h.search = `scope=project:${P}&space=${B}`;
    renderToStaticMarkup(<ViewsTab />);
    const places = asked("views.adminList").map(place);
    expect(places).toContainEqual({ workspaceId: B });
    expect(places).toContainEqual({ projectId: P });
  });

  it("on the whole pod: no place asked", () => {
    renderToStaticMarkup(<ViewsTab />);
    for (const input of asked("views.adminList"))
      expect(place(input)).toEqual({});
  });

  it('"N views are not drawn here" counts the scope\'s views', () => {
    h.search = `scope=workspace:${A}`;
    const inSpace = probe(useUndrawnViews);
    expect(inSpace.state === "ready" && inSpace.summary.count).toBe(3);
    h.search = `scope=project:${P}`;
    const inProject = probe(useUndrawnViews);
    expect(inProject.state === "ready" && inProject.summary.count).toBe(7);
    h.search = "";
    const pod = probe(useUndrawnViews);
    expect(pod.state === "ready" && pod.summary.count).toBe(20);
  });
});

describe("Pages follows the scope", () => {
  it("asks for the space, the project, or one of the project's spaces", () => {
    h.search = `scope=workspace:${A}&space=${A}`;
    probe(() => usePages());
    expect(place(asked("documents.adminListPages").at(-1)!)).toEqual({
      workspaceId: A,
    });
    h.search = `scope=project:${P}`;
    probe(() => usePages());
    expect(place(asked("documents.adminListPages").at(-1)!)).toEqual({
      projectId: P,
    });
    h.search = `scope=project:${P}&space=${B}`;
    probe(() => usePages());
    expect(place(asked("documents.adminListPages").at(-1)!)).toEqual({
      workspaceId: B,
    });
  });
});

describe("Single objects follows the scope", () => {
  it("asks for the space or the project", () => {
    h.search = `scope=workspace:${A}`;
    renderToStaticMarkup(<AttachedSurfacesTab />);
    expect(place(asked("surfaces.listAttached").at(-1)!)).toEqual({
      workspaceId: A,
    });
    h.search = `scope=project:${P}`;
    renderToStaticMarkup(<AttachedSurfacesTab />);
    expect(place(asked("surfaces.listAttached").at(-1)!)).toEqual({
      projectId: P,
    });
    h.search = "space=pod";
    renderToStaticMarkup(<AttachedSurfacesTab />);
    expect(place(asked("surfaces.listAttached").at(-1)!)).toEqual({
      workspaceId: null,
    });
  });
});

describe("Looks and Cells keep what lives in the scope", () => {
  it("Looks: the kinds of the space, of the project's spaces, of the pod", () => {
    const slugs = () =>
      probe(useKindLooks)
        .shown.map((r) => r.slug)
        .sort();
    h.search = `scope=workspace:${A}`;
    expect(slugs()).toEqual(["deal"]);
    h.search = `scope=project:${P}`;
    expect(slugs()).toEqual(["deal", "ticket"]);
    h.search = "";
    expect(slugs()).toEqual(["deal", "person", "post", "ticket"]);
  });

  it("Cells: the custom cells of the project's spaces, no built-in or pod-wide one", () => {
    h.search = `scope=project:${P}`;
    expect(
      probe(useCells)
        .shown.map((r) => r.key)
        .sort()
    ).toEqual(["cell:a", "cell:b"]);
    h.search = `scope=workspace:${C}`;
    expect(probe(useCells).shown.map((r) => r.key)).toEqual(["cell:c"]);
  });

  it("a project whose spaces are not read yet lists nothing and says it is loading; a failed read says so", () => {
    h.projectUnread = true;
    h.search = `scope=project:${P}`;
    const reading = probe(useCells);
    expect(reading.shown).toEqual([]);
    expect(reading.whereState).toBe("loading");
    h.failing.add("views.adminList");
    const failed = probe(useKindLooks);
    expect(failed.shown).toEqual([]);
    expect(failed.whereState).toBe("failed");
  });
});

describe("the sidebar's counts follow the scope", () => {
  const counts = (): Record<DisplayTabKey, CountRead> =>
    probe(useDisplayCounts);

  it("in a space: the space's views, pages and cells", () => {
    h.search = `scope=workspace:${A}&space=${A}`;
    const read = counts();
    expect(read.views).toEqual({ state: "counted", n: 3 });
    expect(place(asked("documents.adminListPages").at(-1)!)).toEqual({
      workspaceId: A,
    });
    // One custom cell lives in Sales; built-ins are pod-wide.
    expect(read.blocks).toEqual({ state: "counted", n: 1 });
  });

  it("in a project: the project's", () => {
    h.search = `scope=project:${P}`;
    const read = counts();
    expect(read.views).toEqual({ state: "counted", n: 7 });
    expect(read.pages).toEqual({ state: "counted", n: 4 });
    expect(read.blocks).toEqual({ state: "counted", n: 2 });
  });

  it("the chip never moves a count: a project narrowed to one space still counts the project", () => {
    h.search = `scope=project:${P}&space=${B}`;
    const read = counts();
    expect(read.views).toEqual({ state: "counted", n: 7 });
    expect(read.blocks).toEqual({ state: "counted", n: 2 });
  });

  it("on the whole pod: every view, page and cell", () => {
    const read = counts();
    expect(read.views).toEqual({ state: "counted", n: 20 });
    expect(read.pages).toEqual({ state: "counted", n: 9 });
    expect(read.blocks).toEqual({ state: "counted", n: builtIns + 4 });
  });

  it("a project whose spaces are not read keeps the cells count loading, never 0", () => {
    h.projectUnread = true;
    h.search = `scope=project:${P}`;
    expect(counts().blocks).toEqual({ state: "loading" });
  });
});
