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
  delegated: [] as unknown[],
  triggered: true,
  created: {} as Record<string, unknown>,
  ai: undefined as unknown,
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
            isError: false,
            error: null,
            mutate: (
              input: unknown,
              options?: { onSuccess?: (answer: unknown) => void }
            ) => {
              if (path === "focusSessions.create") {
                h.started.push(input);
                options?.onSuccess?.({ id: "s-1", ...h.created });
              }
              if (path === "focusSessions.delegateOutput") {
                h.delegated.push(input);
                options?.onSuccess?.({ triggered: h.triggered });
              }
            },
          });
        if (key === "useQuery")
          return () => ({
            data:
              path === "aiAvailability.get"
                ? h.ai
                : path === "connectors.intakeOffers"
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
  h.delegated = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(<AddSource />);
  });
}
afterEach(() => {
  h.triggered = true;
  h.created = {};
  h.ai = undefined;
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

function start() {
  open("");
  const card = host.querySelector("[data-add-ai]")!;
  type(card.querySelector("input")!, "  the tide tables  ");
  const button = card.querySelector<HTMLButtonElement>(
    'button[type="submit"]'
  )!;
  expect(button.disabled).toBe(false);
  act(() => button.click());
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

  it("starts a session owing the source, hands it to the AI, then opens it", () => {
    start();
    expect(h.started).toEqual([
      {
        title: "Bring in: the tide tables",
        goal: "Bring the tide tables into the pod as a source: find or build the connection, ask me for what only I can give, and show me what will come in.",
        expectedOutputs: [{ kind: "source", label: "Source connected" }],
      },
    ]);
    expect(h.delegated).toEqual([
      {
        sessionId: "s-1",
        expectedLabel: "Source connected",
        agentType: "orchestrator",
      },
    ]);
    expect(h.pushed).toEqual(["/open/session/s-1"]);
  });

  it("opens an open session already handed over, without asking twice", () => {
    h.created = {
      deduped: true,
      expectedOutputs: [
        { label: "Source connected", delegatedTo: "orchestrator" },
      ],
    };
    start();
    expect(h.delegated).toEqual([]);
    expect(h.pushed).toEqual(["/open/session/s-1"]);
  });

  it("says the AI did not start, with Retry and the session", () => {
    h.triggered = false;
    start();
    expect(h.pushed).toEqual([]);
    const stuck = host.querySelector("[data-add-ai-stuck]")!;
    expect(stuck.textContent).toContain("The AI did not start.");
    expect(stuck.textContent).toContain("Retry");
    const openSession = [...stuck.querySelectorAll("button")].find(
      (b) => b.textContent === "Open the session"
    )!;
    act(() => openSession.click());
    expect(h.pushed).toEqual(["/open/session/s-1"]);
  });

  it("says why a blocked AI cannot start, with the payer's link and no button", () => {
    h.ai = {
      availability: {
        kind: "credits_empty",
        action: "top_up",
        blocksComposer: true,
      },
      actionUrl: "https://example.test/top-up",
    };
    open("");
    const card = host.querySelector("[data-add-ai]")!;
    expect(card.querySelector("[data-add-ai-blocked]")?.textContent).toContain(
      "Top up credits"
    );
    expect(card.querySelector("a")?.getAttribute("href")).toBe(
      "https://example.test/top-up"
    );
    expect(card.querySelector("button")).toBeNull();
    expect(card.querySelector("input")).toBeNull();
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
