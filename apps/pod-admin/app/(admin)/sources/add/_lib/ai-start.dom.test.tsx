// @vitest-environment jsdom
/**
 * "Implement with AI" on step 1 of "Add a source" (the person's words start a
 * focus session), and the connect step a service page's family key opens,
 * mounted over a fake tRPC. Every name is invented.
 *
 * Not covered: the connect widget itself.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  search: "",
  providers: [] as Array<{ id: string; sourceName: string }>,
  started: [] as unknown[],
  pushed: [] as string[],
  replaced: [] as string[],
  connecting: [] as string[],
}));

vi.mock("../../../../../lib/trpc", () => {
  const node = (path: string): unknown =>
    new Proxy(() => {}, {
      get(_, key) {
        if (typeof key !== "string" || key === "then") return undefined;
        if (key === "_def") return () => ({ path: path.split(".") });
        if (key === "useUtils") return () => node("utils");
        if (key === "useMutation")
          return () => ({
            isPending: false,
            isSuccess: false,
            isError: false,
            error: null,
            mutate: (
              input: unknown,
              options?: { onSuccess?: (s: { id: string }) => void }
            ) => {
              if (path !== "focusSessions.create") return;
              h.started.push(input);
              options?.onSuccess?.({ id: "s-1" });
            },
          });
        if (key === "useQuery")
          return () => ({
            data:
              path === "connectors.intakeOffers"
                ? { offers: [], unavailable: [] }
                : path === "connectors.providers"
                  ? { providers: h.providers }
                  : undefined,
            error: null,
            isError: false,
            isLoading: false,
            isFetching: false,
            refetch: async () => {},
          });
        return node(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: node("") };
});
vi.mock("@trpc/react-query", () => ({ getQueryKey: () => [] }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(h.search),
  usePathname: () => "/sources/add",
  useRouter: () => ({
    push: (to: string) => void h.pushed.push(to),
    replace: (to: string) => void h.replaced.push(to),
    refresh() {},
  }),
}));
vi.mock("../../../components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));
vi.mock("../../../marketplace/_lib/marketplace-modal", () => ({
  useMarketplaceModal: () => null,
}));
vi.mock("../../../../_lib/connect/provider-connect", () => ({
  useProviderConnect: (id: string) => {
    h.connecting.push(id);
    return { service: id, view: { kind: "connect" } };
  },
  ProviderConnectSection: () => <div data-connect-widget="" />,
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
function open(search: string, providers: string[] = []) {
  h.search = search;
  h.providers = providers.map((id) => ({ id, sourceName: id }));
  h.started = [];
  h.pushed = [];
  h.replaced = [];
  h.connecting = [];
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

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Implement with AI", () => {
  it("leads step 1, its button off while the field is empty", () => {
    open("");
    const sections = [...host.querySelectorAll("section")];
    expect(sections[0]?.hasAttribute("data-add-ai")).toBe(true);
    expect(sections[1]?.getAttribute("data-add-half")).toBe("tools");
    expect(
      sections[0]!.querySelector<HTMLButtonElement>('button[type="submit"]')!
        .disabled
    ).toBe(true);
  });

  it("starts a session on the words and opens it", () => {
    open("");
    const card = host.querySelector("[data-add-ai]")!;
    type(card.querySelector("input")!, "  the tide tables  ");
    const button = card.querySelector<HTMLButtonElement>(
      'button[type="submit"]'
    )!;
    expect(button.disabled).toBe(false);
    act(() => button.click());
    expect(h.started).toEqual([
      {
        title: "Bring in: the tide tables",
        goal: "Bring the tide tables into the pod as a source: find or build the connection, ask me for what only I can give, and show me what will come in.",
      },
    ]);
    expect(h.pushed).toEqual(["/open/session/s-1"]);
  });
});

describe("a service page's Add a connection", () => {
  it("connects the family's one provider", () => {
    open("step=service&service=google", ["google-mail"]);
    expect(h.connecting.at(-1)).toBe("google-mail");
    expect(host.querySelector("[data-connect-widget]")).not.toBeNull();
    expect(h.replaced).toEqual([]);
  });

  it("shows the family's tools when it holds several", () => {
    open("step=service&service=google", ["google-mail", "google-calendar"]);
    expect(h.connecting).toEqual([]);
    expect(h.replaced).toEqual(["/sources/add?service=google"]);
  });
});
