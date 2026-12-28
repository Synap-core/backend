// @vitest-environment jsdom
/**
 * The page of a kind with no records, mounted in a real DOM over a fake tRPC:
 * ONE card and ONE filled button, which makes a record in the space the page
 * was opened in; the side panel tells what works on the kind from what makes
 * it. Every name is invented.
 *
 * Not covered: the look, and the choosers "How it looks" opens.
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SPACE = "22222222-2222-4222-8222-222222222222";

const h = vi.hoisted(() => ({
  search: "",
  answers: {} as Record<string, unknown>,
  sent: [] as Array<{ path: string; input: unknown; opts: unknown }>,
}));

vi.mock("../../../../lib/trpc", () => {
  const node = (path: string): unknown =>
    new Proxy(() => {}, {
      get(_, key) {
        if (typeof key !== "string" || key === "then") return undefined;
        if (key === "useUtils") return () => node("utils");
        if (key === "invalidate") return async () => {};
        if (key === "useQuery")
          return () => ({
            data: h.answers[path],
            error: null,
            isError: false,
            isLoading: false,
            isFetching: false,
            isSuccess: path in h.answers,
            refetch: async () => {},
          });
        if (key === "useMutation")
          return (opts: unknown) => ({
            isPending: false,
            mutate: (input: unknown) => void h.sent.push({ path, input, opts }),
            mutateAsync: async () => ({}),
          });
        return node(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: node("") };
});
vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "setlist" }),
  useSearchParams: () => new URLSearchParams(h.search),
  usePathname: () => "/kinds/setlist",
  useRouter: () => ({ push() {}, replace() {}, refresh() {} }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children?: ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));
vi.mock("../../../_lib/scope-home/scope-home", () => ({
  HomePicker: () => null,
  ScopeHome: ({ unbound }: { unbound: ReactNode }) => unbound,
  useKindHomeControl: () => ({ open() {}, close() {}, picking: false }),
  useHomeState: () => ({ state: "unbound" }),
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

import { KindPage } from "./kind-page";

let root: Root | null = null;
let host: HTMLElement;
function open({ records = 0, name = "Setlist" } = {}) {
  h.answers = {
    "profiles.get": {
      profile: {
        id: "p1",
        slug: "setlist",
        displayName: name,
        plural: "running orders",
        workspaceId: null,
        profileKind: "kind",
        uiHints: { icon: "list-music", description: "Songs in order." },
      },
      effectiveProperties: [{ slug: "venue", valueType: "string" }],
    },
    "entities.adminListProfiles": [{ profileSlug: "setlist", count: records }],
    "profiles.adminKindsOverview": [
      {
        profileId: "p1",
        slug: "setlist",
        lifecycle: null,
        links: [],
        spaceIds: [],
        processes: [{ id: "b1", name: "Tidy a setlist", status: "active" }],
        madeBy: [{ id: "b2", name: "Plan a show", status: "active" }],
      },
    ],
    "workspaces.adminListAll": [],
    "entities.adminList": { items: [], total: 0 },
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<KindPage />));
}
const text = () => host.textContent ?? "";
const controls = () => [...host.querySelectorAll<HTMLElement>("button, a")];
const filled = () =>
  controls()
    .filter((b) => b.classList.contains("bg-primary"))
    .map((b) => b.textContent);
const named = (label: string) => {
  const found = [...document.querySelectorAll<HTMLElement>("button, a")].find(
    (b) => b.textContent === label
  );
  if (!found) throw new Error(`no "${label}" in: ${text()}`);
  return found;
};
const group = (label: string) =>
  host.querySelector(`section[aria-label="${label}"]`)?.textContent;

beforeEach(() => {
  h.search = "";
  h.sent.length = 0;
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("a kind with no records", () => {
  it("one card: what it is, one filled Create, a quiet way to connect a source", () => {
    open();
    expect(host.querySelector("h1")?.textContent).toBe("Running orders");
    expect(text()).toContain("Create your first setlist");
    expect(text().split("Songs in order.")).toHaveLength(2);
    // The header holds no second Create.
    expect(filled()).toEqual(["Create a setlist"]);
    expect(named("Connect a source").getAttribute("href")).toBe("/sources");
    expect(text()).not.toMatch(/nothing makes|will come from|What a/);
    expect(text()).not.toContain("How it looks");
    expect(text()).not.toContain("Ask the AI");
    expect(controls().length).toBeLessThanOrEqual(15);
  });

  it("takes the article its name needs", () => {
    open({ name: "Audio plugin" });
    expect(filled()).toEqual(["Create an audio plugin"]);
  });

  it("a record is made in the space the page was opened in", async () => {
    h.search = `scope=workspace:${SPACE}`;
    open();
    expect(named("Connect a source").getAttribute("href")).toBe(
      `/sources?space=${SPACE}`
    );
    await act(async () => named("Create a setlist").click());
    const field = document.querySelector<HTMLInputElement>(
      '[role="dialog"] input'
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!.call(field, "Friday");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => named("Create").click());
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({
      path: "entities.create",
      input: { profileSlug: "setlist", title: "Friday" },
      opts: { trpc: { context: { workspaceId: SPACE } } },
    });
  });

  it("what works on it is never said to make it", () => {
    open();
    expect(group("Works on it")).toBe("Works on itTidy a setlist");
    expect(group("Made by")).toBe("Made byPlan a show");
  });

  it("one side at a time: a record open beside the page replaces the kind's panel", () => {
    open();
    expect(group("Works on it")).toBeDefined();
    act(() => root!.unmount());
    document.body.innerHTML = "";
    h.search = `beside=entity:${SPACE}`;
    open();
    expect(group("Works on it")).toBeUndefined();
    expect(host.querySelector("aside")).toBeNull();
  });

  it("its ⋯ menu holds How it looks and Ask the AI to set it up", async () => {
    open();
    const more = host.querySelector<HTMLElement>(
      '[aria-label="More about this kind"]'
    )!;
    await act(async () => more.click());
    const items = [...document.querySelectorAll('[role="menuitem"]')].map(
      (i) => i.textContent
    );
    expect(items).toEqual([
      "How it looks…",
      "Ask the AI to set it up",
      "Ask the AI to change its fields or stages",
    ]);
  });
});

it("a kind with records keeps its Create in the header", () => {
  open({ records: 3 });
  expect(filled()).toEqual(["New Setlist"]);
  expect(text()).not.toContain("Create your first");
});
