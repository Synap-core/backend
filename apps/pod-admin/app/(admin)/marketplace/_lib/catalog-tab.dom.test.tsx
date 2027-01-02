// @vitest-environment jsdom
/**
 * The catalog past its first page: every page read is drawn, and "Load more"
 * asks for the next one while the pod has one (`nextCursor`).
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pod = vi.hoisted(() => ({
  pages: [] as unknown[],
  hasNextPage: false,
  fetchNextPage: vi.fn(),
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    marketplace: {
      list: {
        useInfiniteQuery: () => ({
          data: { pages: pod.pages },
          error: null,
          isLoading: false,
          isFetchingNextPage: false,
          isFetchNextPageError: false,
          hasNextPage: pod.hasNextPage,
          fetchNextPage: pod.fetchNextPage,
          refetch: () => undefined,
        }),
      },
    },
  },
}));
vi.mock("./sources-tab", () => ({ TrustChip: () => null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: () => undefined }),
  usePathname: () => "/marketplace",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    prefetch: _prefetch,
    children,
    ...rest
  }: {
    href: string;
    prefetch?: boolean;
    children: ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { CatalogTab } from "./catalog-tab";
import { en } from "./copy";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const page = (names: string[], nextCursor: number | null) => ({
  entries: names.map((name) => ({
    source: "synap",
    sourceName: "Synap",
    trust: "official",
    kind: "capability",
    objectKind: "capability",
    slug: name,
    name,
    description: null,
  })),
  total: 2,
  nextCursor,
  kinds: [],
  sources: [],
});

let root: Root;
let host: HTMLDivElement;
const loadMore = () =>
  [...host.querySelectorAll("button")].find(
    (b) => b.textContent === en.loadMore
  );
const mount = () => act(async () => root.render(<CatalogTab />));

beforeEach(() => {
  pod.fetchNextPage.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("the catalog past one page", () => {
  it("offers Load more while the pod has a next page, then draws both", async () => {
    pod.pages = [page(["Alpha"], 1)];
    pod.hasNextPage = true;
    await mount();
    await act(async () => loadMore()!.click());
    expect(pod.fetchNextPage).toHaveBeenCalledTimes(1);

    pod.pages = [page(["Alpha"], 1), page(["Beta"], null)];
    pod.hasNextPage = false;
    await mount();
    expect(host.textContent).toContain("Alpha");
    expect(host.textContent).toContain("Beta");
    expect(loadMore()).toBeUndefined();
  });
});
