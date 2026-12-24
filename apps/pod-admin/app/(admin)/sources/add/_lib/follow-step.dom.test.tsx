// @vitest-environment jsdom
/**
 * "Follow events" of "Add a source", mounted over a fake tRPC: on the GitHub
 * grid a pod admin is offered Follow events and a member is told who sets it
 * up (no button); the follow step creates an inbound source MARKED as GitHub's
 * through `adminCreateInboundSource`, then shows the address, the secret once
 * and the exact steps to paste them into GitHub.
 *
 * Not covered: the look, the real address/secret (a stand-in is minted).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const SPACE = "11111111-1111-4111-8111-111111111111";

const h = vi.hoisted(() => ({
  search: "",
  role: "admin",
  create: [] as unknown[],
  pushed: [] as string[],
}));

vi.mock("../../../../../lib/trpc", () => {
  const node = (path: string): unknown =>
    new Proxy(() => {}, {
      get(_, key) {
        if (typeof key !== "string" || key === "then") return undefined;
        if (key === "useUtils") return () => node("utils");
        if (key === "invalidate") return async () => {};
        if (key === "useMutation")
          return (opts: { onSuccess?: (r: unknown, i: unknown) => void }) => ({
            isPending: false,
            error: null,
            mutate: (input: unknown) => {
              h.create.push(input);
              opts.onSuccess?.(
                {
                  source: {
                    id: "src-1",
                    name: "GitHub events",
                    inboundUrl: "https://pod.example/hook/abc",
                  },
                  secret: "s3cret-once",
                },
                input
              );
            },
          });
        if (key === "useQuery")
          return () => ({
            data:
              path === "workspaces.list"
                ? [{ id: SPACE, name: "Builder" }]
                : undefined,
            error: null,
            isError: false,
            isLoading: path !== "workspaces.list",
            isFetching: false,
            refetch: async () => {},
          });
        return node(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: node("") };
});
// The query key of a real tRPC client; the fake one has no path to read.
vi.mock("@trpc/react-query", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getQueryKey: () => [],
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(h.search),
  usePathname: () => "/sources/add",
  useRouter: () => ({
    push: (to: string) => void h.pushed.push(to),
    replace() {},
    refresh() {},
  }),
}));
vi.mock("../../../components/side-nav-role", () => ({
  useConsoleRole: () => h.role,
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
function open(search: string, role = "admin") {
  h.search = search;
  h.role = role;
  h.create = [];
  h.pushed = [];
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

const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === label
  );

describe("Follow events on the GitHub grid", () => {
  it("a pod admin is offered Follow events, which opens the follow step", () => {
    open("service=github");
    expect(
      host.querySelector("[data-grid-follow]")?.getAttribute("data-grid-follow")
    ).toBe("admin");
    act(() => button("Follow events")!.click());
    expect(h.pushed).toEqual(["/sources/add?step=follow&service=github"]);
  });

  it("a member is told a pod admin sets it up: no button", () => {
    open("service=github", "member");
    const block = host.querySelector("[data-grid-follow]")!;
    expect(block.getAttribute("data-grid-follow")).toBe("refused");
    expect(block.textContent).toContain("A pod admin sets up event following");
    expect(block.querySelector("button")).toBeNull();
  });

  it("another service has no Follow events", () => {
    open("service=slack");
    expect(host.querySelector("[data-grid-follow]")).toBeNull();
  });
});

describe("the follow step", () => {
  it("creates the source marked as GitHub's, then shows address, secret and the GitHub steps", () => {
    open("step=follow&service=github");
    act(() => button("Create the address")!.click());
    expect(h.create).toEqual([
      { workspaceId: SPACE, name: "GitHub events", service: "github" },
    ]);
    expect(host.textContent).toContain("https://pod.example/hook/abc");
    expect(host.textContent).toContain("s3cret-once");
    const steps = host.querySelector("[data-minted-steps]")!;
    expect(steps.textContent).toContain("Payload URL");
    expect(steps.textContent).toContain("application/json");
    expect(steps.textContent).toContain("Secret");
  });

  it("a member's address to the follow step reads as the grid", () => {
    open("step=follow&service=github", "member");
    expect(
      host.querySelector("[data-add-source]")?.getAttribute("data-add-source")
    ).toBe("grid");
  });
});
