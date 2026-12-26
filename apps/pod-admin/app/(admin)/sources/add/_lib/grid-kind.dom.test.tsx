// @vitest-environment jsdom
/**
 * "Add a source" opened on ONE record kind, mounted over a fake tRPC: the
 * offers are asked for that kind's key and the grid names the kind by its
 * profile's plural. Every name is invented.
 *
 * Not covered: the filtering itself (the pod's, and `add-source-model`).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  search: "",
  asked: [] as unknown[],
}));

vi.mock("../../../../../lib/trpc", () => {
  const node = (path: string): unknown =>
    new Proxy(() => {}, {
      get(_, key) {
        if (typeof key !== "string" || key === "then") return undefined;
        if (key === "_def") return () => ({ path: path.split(".") });
        if (key === "useUtils") return () => node("utils");
        if (key === "useMutation")
          return () => ({ isPending: false, isError: false, mutate() {} });
        if (key === "useQuery")
          return (input: unknown) => {
            if (path === "connectors.intakeOffers") h.asked.push(input);
            return {
              data:
                path === "connectors.intakeOffers"
                  ? { offers: [], unavailable: [] }
                  : path === "profiles.list"
                    ? {
                        profiles: [
                          {
                            slug: "mixtape",
                            displayName: "Mixtape",
                            plural: "mixtapes",
                          },
                        ],
                      }
                    : undefined,
              error: null,
              isError: false,
              isLoading: false,
              isFetching: false,
              refetch: async () => {},
            };
          };
        return node(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: node("") };
});
vi.mock("@trpc/react-query", () => ({ getQueryKey: () => [] }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(h.search),
  usePathname: () => "/sources/add",
  useRouter: () => ({ push() {}, replace() {}, refresh() {} }),
}));
vi.mock("../../../components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));
vi.mock("../../../marketplace/_lib/marketplace-modal", () => ({
  useMarketplaceModal: () => null,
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

import { AddSource } from "./add-source";

let root: Root | null = null;
let host: HTMLElement;
function open(search: string) {
  h.search = search;
  h.asked = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(<AddSource />);
  });
}
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
});

describe("Add a source on one record kind", () => {
  it("asks for that kind's bringers and names the kind", () => {
    open("intake=record.mixtape");
    expect(h.asked.at(-1)).toEqual({ intake: "record.mixtape" });
    expect(host.querySelector("[data-grid-kind]")?.textContent).toContain(
      "Mixtapes"
    );
    expect(host.textContent).toContain("No tool brings Mixtapes yet.");
  });

  it("the bare address asks for every offer and names no kind", () => {
    open("");
    expect(h.asked.at(-1)).toEqual({});
    expect(host.querySelector("[data-grid-kind]")).toBeNull();
  });
});
