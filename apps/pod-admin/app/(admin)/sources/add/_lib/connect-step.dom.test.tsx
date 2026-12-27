// @vitest-environment jsdom
/**
 * The connect step of "Add a source", mounted over a fake tRPC and a fake
 * connect hook: it keeps what the retired /accounts/connect landing did.
 * A link with session + label + fp makes the connection answer that owed ask;
 * a link with a proposal shows its approval card in the step; once connected
 * the step goes back to `return` (a path this console serves), never to an
 * absolute address. Every name is invented.
 *
 * Not covered: the sign-in itself and the approval body's own look.
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const SESSION = "11111111-1111-4111-8111-111111111111";
const PROPOSAL = "22222222-2222-4222-8222-222222222222";

const h = vi.hoisted(() => ({
  search: "",
  connectKind: "connect" as string,
  proposalStatus: "pending" as string,
  hookOptions: [] as Array<Record<string, unknown>>,
  replaced: [] as string[],
}));

vi.mock("../../../../../lib/trpc", () => {
  const node = (path: string): unknown =>
    new Proxy(() => {}, {
      get(_, key) {
        if (typeof key !== "string" || key === "then") return undefined;
        if (key === "useUtils") return () => node("utils");
        if (key === "invalidate") return async () => {};
        if (key === "useQuery")
          return () => ({
            data:
              path === "proposals.get"
                ? { id: PROPOSAL, status: h.proposalStatus }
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
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(h.search),
  usePathname: () => "/sources/add",
  useRouter: () => ({
    push() {},
    replace: (to: string) => void h.replaced.push(to),
    refresh() {},
  }),
}));
vi.mock("../../../components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));
vi.mock("../../../../_lib/connect/provider-connect", () => ({
  useProviderConnect: (_id: string, options: Record<string, unknown>) => {
    h.hookOptions.push(options);
    return {
      service: "slack",
      view:
        h.connectKind === "pending_install"
          ? { kind: "pending_install", proposalIds: [PROPOSAL] }
          : { kind: h.connectKind },
    };
  },
  ProviderConnectSection: () => <div data-connect-widget="" />,
}));
vi.mock("../../../../proposal/[id]/ProposalReviewCard", () => ({
  reviewStatus: (p: { status: string }) => p.status,
  useProposalReview: () => ({
    query: {
      data: { id: PROPOSAL },
      error: null,
      isLoading: false,
      isFetching: false,
      refetch: async () => {},
    },
    sourceExits: true,
    sourceState: "ok",
    workspaceName: null,
  }),
  ProposalReviewBody: (): ReactNode => <div data-approval-card="" />,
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

import { ConnectStep } from "./add-source";
import { markCodeHostPressed } from "../../../../_lib/connect/code-host-return";

let root: Root | null = null;
let host: HTMLElement;
function open(
  search: string,
  over: { connectKind?: string; proposalStatus?: string; add?: boolean } = {}
) {
  h.search = search;
  h.connectKind = over.connectKind ?? "connect";
  h.proposalStatus = over.proposalStatus ?? "pending";
  h.hookOptions = [];
  h.replaced = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <ConnectStep
        flow={{
          step: "service",
          intent: null,
          service: "slack",
          ...(over.add ? { add: true } : {}),
        }}
        service="slack"
      />
    );
  });
}
afterEach(() => {
  window.sessionStorage.clear();
  act(() => root?.unmount());
  root = null;
  host?.remove();
});

describe("ConnectStep link behaviours", () => {
  it("session + label + fp: the connection answers the owed ask", () => {
    open(`service=slack&session=${SESSION}&label=Mail&fp=abc123`);
    expect(h.hookOptions.at(-1)?.answerFor).toEqual({
      sessionId: SESSION,
      expectedLabel: "Mail",
      askFingerprint: "abc123",
    });
  });

  it("no ask in the link: nothing is answered", () => {
    open("service=slack");
    expect(h.hookOptions.at(-1)?.answerFor ?? null).toBeNull();
  });

  it("a proposal in the link shows its approval card in the step", () => {
    open(`service=slack&proposal=${PROPOSAL}`);
    expect(host.querySelector("[data-approval-card]")).not.toBeNull();
    expect(host.querySelector("[data-connect-widget]")).toBeNull();
  });

  it("no proposal: the connect widget, no card", () => {
    open("service=slack");
    expect(host.querySelector("[data-approval-card]")).toBeNull();
    expect(host.querySelector("[data-connect-widget]")).not.toBeNull();
  });

  it("an approved proposal moves on to the connect widget", () => {
    open(`service=slack&proposal=${PROPOSAL}`, { proposalStatus: "approved" });
    expect(host.querySelector("[data-approval-card]")).toBeNull();
    expect(host.querySelector("[data-connect-widget]")).not.toBeNull();
  });

  it("connected with a served return: goes back there", () => {
    open("service=slack&return=%2Fwelcome", { connectKind: "connected" });
    expect(h.replaced).toEqual(["/welcome"]);
  });

  it("connected with an absolute return: ignored, goes to the done step", () => {
    open("service=slack&return=https%3A%2F%2Fevil.example%2Fx", {
      connectKind: "connected",
    });
    expect(h.replaced).toEqual([expect.stringContaining("step=done")]);
  });

  it("connected with a protocol-relative return: ignored", () => {
    open("service=slack&return=%2F%2Fevil.example", {
      connectKind: "connected",
    });
    expect(h.replaced).toEqual([expect.stringContaining("step=done")]);
  });
});

describe("ConnectStep moves on by itself", () => {
  it("an add that starts connected stays (mount proves nothing)", () => {
    open("service=slack&add=1", { connectKind: "connected", add: true });
    expect(h.replaced).toEqual([]);
  });

  it("an add whose sign-in this browser pressed, back on a connected read, moves on", () => {
    markCodeHostPressed();
    open("service=slack&add=1", { connectKind: "connected", add: true });
    expect(h.replaced).toEqual([expect.stringContaining("step=done")]);
  });

  it("a reconnect (replaces) that starts connected stays; coming back from the press moves on", () => {
    open("service=slack&replaces=brk-1", { connectKind: "connected" });
    expect(h.replaced).toEqual([]);
  });

  it("a reconnect moves on to the success step, not past it to the page", () => {
    markCodeHostPressed();
    open("service=slack&replaces=brk-1", { connectKind: "connected" });
    expect(h.replaced).toEqual([expect.stringContaining("step=done")]);
  });

  it("an old press (past its life) proves nothing", () => {
    markCodeHostPressed(Date.now() - 31 * 60_000);
    open("service=slack&add=1", { connectKind: "connected", add: true });
    expect(h.replaced).toEqual([]);
  });

  it("codeHost=connected moves on at once, before the read answers", () => {
    open("service=slack&add=1&codeHost=connected", {
      connectKind: "loading",
      add: true,
    });
    expect(h.replaced).toEqual([expect.stringContaining("step=done")]);
  });

  it("codeHost=error shows the refusal in the step and stays", () => {
    open(
      "service=slack&codeHost=error&codeHostError=CODE_HOST_NO_INSTALLATION",
      { connectKind: "connected" }
    );
    expect(h.replaced).toEqual([]);
    const alert = host.querySelector("[role=alert]");
    expect(alert?.textContent).toContain("wasn’t connected");
    expect(alert?.textContent).toContain(
      "no installation of Synap's GitHub App"
    );
    // Its words, never the code.
    expect(host.textContent).not.toContain("CODE_HOST_NO_INSTALLATION");
  });
});
