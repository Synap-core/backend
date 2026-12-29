// @vitest-environment jsdom
/**
 * The Kinds page opened inside a space (`?scope=workspace:<id>`) shows that
 * space's own and used types and folds the rest behind "All types (n)"; on
 * the whole pod it lists every kind and asks for no labels. The fold's rule
 * alone is `_lib/space-types/model.test.ts`.
 *
 * Not covered: the look (a person's), and the map view (the bundle's cell).
 */
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const SPACE_A = "aaaaaaaa-0000-4000-8000-000000000001";
const SPACE_B = "bbbbbbbb-0000-4000-8000-000000000002";

type Row = { id: string; relevance?: "own" | "used" | "other" };
const pod = vi.hoisted(() => ({
  search: "",
  /** What the pod answers `profiles.list` with, by space. */
  inSpace: {} as Record<string, unknown>,
  asked: [] as Array<{ input: unknown; workspaceId: unknown }>,
  /** Whether the pod's health check names a kind to tidy. */
  tidy: false,
  /** Whether the health check has not answered yet. */
  diagnoseLoading: false,
}));

const profile = (slug: string) => ({
  id: slug,
  slug,
  displayName: slug.toUpperCase(),
  scope: "shared",
  workspaceId: null,
  profileKind: "kind",
  uiHints: null,
});
const SLUGS = ["deal", "note", "recipe", "workout"];

vi.mock("../../../../lib/trpc", () => {
  const answers: Record<string, unknown> = {
    "profiles.list": () => ({ profiles: SLUGS.map(profile) }),
    "entities.countByProfileAll": () => ({ counts: {} }),
    "diagnose.global": () => ({
      sections: pod.tidy
        ? [
            {
              key: "schema_hygiene",
              detail: { zeroEntityKinds: [{ profileId: "recipe" }] },
            },
          ]
        : [],
    }),
    "workspaces.adminListAll": () => [],
    "profiles.adminKindsOverview": () => [],
  };
  const cache = new Map<string, unknown>();
  const node = (path: string[]): unknown =>
    new Proxy(
      {},
      {
        get(_t, prop) {
          if (typeof prop !== "string") return undefined;
          if (prop === "useQuery")
            return () => {
              const key = path.join(".");
              // The health check is asked fresh: a test sets what it names.
              if (!cache.has(key) || key === "diagnose.global")
                cache.set(key, (answers[key] as () => unknown)());
              const waiting = key === "diagnose.global" && pod.diagnoseLoading;
              return {
                data: waiting ? undefined : cache.get(key),
                isSuccess: !waiting,
                isLoading: waiting,
                isError: false,
                error: null,
                refetch: () => undefined,
              };
            };
          return node([...path, prop]);
        },
      }
    );
  const utils = {
    client: {
      profiles: {
        list: {
          query: async (
            input: unknown,
            opts: { context: { workspaceId: string } }
          ) => {
            const { workspaceId } = opts.context;
            pod.asked.push({ input, workspaceId });
            const answer = pod.inSpace[workspaceId];
            if (!answer) throw new Error("the pod did not answer");
            return { profiles: answer };
          },
        },
      },
    },
  };
  return {
    trpc: new Proxy(
      {},
      {
        get: (_t, prop) =>
          prop === "useUtils" ? () => utils : node([String(prop)]),
      }
    ),
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push() {}, replace() {}, refresh() {} }),
  useSearchParams: () => new URLSearchParams(pod.search),
  usePathname: () => "/kinds",
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("../../../_lib/graph-cell/graph-cell", () => ({
  GraphMap: () => <div data-map />,
}));

import { KindsPage } from "./kinds-page";

let root: Root | null = null;
let client: QueryClient;
beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  })) as unknown as typeof window.matchMedia;
  pod.asked = [];
  pod.inSpace = {
    [SPACE_A]: [
      { id: "deal", relevance: "own" },
      { id: "note", relevance: "used" },
      { id: "recipe", relevance: "other" },
      { id: "workout", relevance: "other" },
    ] satisfies Row[],
    [SPACE_B]: [
      { id: "deal", relevance: "other" },
      { id: "note", relevance: "other" },
      { id: "recipe", relevance: "own" },
      { id: "workout" },
    ] satisfies Row[],
  };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  pod.tidy = false;
  pod.diagnoseLoading = false;
  act(() => root?.unmount());
  root = null;
  client.clear();
  document.body.innerHTML = "";
});

/** Draws the page at `?<search>` and lets the space's answer land. */
async function open(search: string) {
  pod.search = search;
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client}>
        <KindsPage />
      </QueryClientProvider>
    );
  });
  for (let i = 0; i < 5; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
}
const cards = () =>
  [...document.querySelectorAll("[data-row-id]")].map((e) =>
    e.getAttribute("data-row-id")
  );
const foldButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.startsWith("All types")
  );
function type(text: string) {
  const input = document.querySelector<HTMLInputElement>(
    'input[aria-label="Search kinds"]'
  )!;
  const set = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )!.set!;
  act(() => {
    set.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const inside = (id: string) => `scope=workspace:${id}`;

describe("the Kinds page inside a space", () => {
  it("shows its own and used types; All types opens the rest, in place", async () => {
    await open(inside(SPACE_A));
    expect(cards()).toEqual(["deal", "note"]);
    const button = foldButton()!;
    expect(button.textContent).toBe("All types (4)");
    expect(button.getAttribute("aria-expanded")).toBe("false");

    act(() => button.focus());
    act(() => button.click());
    expect(cards()).toEqual(SLUGS);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(button);
  });

  it("asks the pod in that space, and never reuses another space's answer", async () => {
    await open(inside(SPACE_A));
    await open(inside(SPACE_B));
    expect(pod.asked).toEqual([
      { input: { relevance: true }, workspaceId: SPACE_A },
      { input: { relevance: true }, workspaceId: SPACE_B },
    ]);
    // `workout` came with no label there: cannot tell, so it is not folded.
    expect(cards()).toEqual(["recipe", "workout"]);
  });

  it("a search covers all types, folded ones included", async () => {
    await open(inside(SPACE_A));
    type("work");
    expect(cards()).toEqual(["workout"]);
    expect(foldButton()).toBeUndefined();
  });

  it("the type the address points at is shown even when the space does not use it", async () => {
    await open(`${inside(SPACE_A)}&focus=recipe`);
    expect(cards()).toEqual(["deal", "note", "recipe"]);
    expect(foldButton()?.textContent).toBe("All types (4)");
  });

  it("a failed read says so and shows every type", async () => {
    pod.inSpace = {};
    await open(inside(SPACE_A));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "which types this space uses"
    );
    expect(cards()).toEqual(SLUGS);
    expect(foldButton()).toBeUndefined();
  });
});

describe("the Kinds page elsewhere", () => {
  it.each(["", `scope=project:${SPACE_A}`])(
    "at ?%s lists every kind and asks for no labels",
    async (search) => {
      await open(search);
      expect(cards()).toEqual(SLUGS);
      expect(foldButton()).toBeUndefined();
      expect(pod.asked).toEqual([]);
    }
  );
});

describe("Needs tidying sits beside the kinds", () => {
  // Founder, 22 Dec 2026: the tidying block above the list took too much room.
  it("is a side panel next to the list, not a block over it", async () => {
    pod.tidy = true;
    await open("");
    const aside = document.querySelector('aside[aria-label="Needs tidying"]');
    expect(aside).not.toBeNull();
    expect(aside!.textContent).toContain("RECIPE");
    const list = document.querySelector('section[aria-label="Every kind"]')!;
    expect(aside!.contains(list)).toBe(false);
    expect(list.contains(aside)).toBe(false);
  });

  it("comes after the list in the page when the layout stacks, never first", async () => {
    pod.tidy = true;
    await open("");
    const aside = document.querySelector('aside[aria-label="Needs tidying"]')!;
    const list = document.querySelector('section[aria-label="Every kind"]')!;
    expect(
      list.compareDocumentPosition(aside) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(aside.className).not.toMatch(/order-/);
  });

  it("is absent while its read is loading: nothing appears and then goes", async () => {
    pod.tidy = true;
    pod.diagnoseLoading = true;
    await open("");
    expect(
      document.querySelector('aside[aria-label="Needs tidying"]')
    ).toBeNull();
    expect(document.body.textContent).not.toContain("Needs tidying");
  });

  it("a kind with no records says it once: its pill, not also “0 records”", async () => {
    pod.tidy = true;
    await open("");
    const recipe = document.querySelector('[data-row-id="recipe"]')!;
    expect(recipe.textContent).toContain("No records");
    expect(recipe.textContent).not.toContain("0 records");
    expect(
      document.querySelector('[data-row-id="deal"]')!.textContent
    ).toContain("0 records");
  });

  it("is left out inside a space: its list and Retire are the whole pod's", async () => {
    pod.tidy = true;
    await open(inside(SPACE_A));
    expect(cards()).toEqual(["deal", "note"]);
    expect(
      document.querySelector('aside[aria-label="Needs tidying"]')
    ).toBeNull();
  });

  it("is omitted when nothing needs tidying", async () => {
    await open("");
    expect(
      document.querySelector('aside[aria-label="Needs tidying"]')
    ).toBeNull();
  });
});
