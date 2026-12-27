// @vitest-environment jsdom
/**
 * The success step, mounted over a fake tRPC and a fake connect hook: it
 * draws only what the pod proved (the account's own name, the verbs the tool
 * brings with the ones that ask first marked, GitHub's repository count), and
 * a read that failed is an error row with a retry, never an empty list. Every
 * name is invented.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

type Read = {
  data?: unknown;
  error?: unknown;
  isLoading?: boolean;
};

const h = vi.hoisted(() => ({
  view: { kind: "connected", connectionId: "c1" } as Record<string, unknown>,
  reads: {} as Record<string, unknown>,
  pushed: [] as string[],
  refetched: [] as string[],
}));

vi.mock("../../../../../lib/trpc", () => {
  const node = (path: string): unknown =>
    new Proxy(() => {}, {
      get(_, key) {
        if (typeof key !== "string" || key === "then") return undefined;
        if (key === "useQuery")
          return () => {
            const r = (h.reads[path] ?? {}) as Read;
            return {
              data: r.data,
              error: r.error ?? null,
              isError: Boolean(r.error),
              isLoading: Boolean(r.isLoading),
              isFetching: false,
              refetch: async () => void h.refetched.push(path),
            };
          };
        return node(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: node("") };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: (to: string) => void h.pushed.push(to),
    replace() {},
    refresh() {},
  }),
}));
vi.mock("../../../../_lib/connect/provider-connect", () => ({
  useProviderConnect: () => ({
    service: "x",
    view: h.view,
    retry: () => void h.refetched.push("connect"),
  }),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

import { ConnectSuccess } from "./connect-success";

let root: Root | null = null;
let host: HTMLElement;
function open(service: string, over: { add?: boolean } = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <ConnectSuccess
        service={service}
        name={service === "github" ? "GitHub" : "Gmail"}
        href={`/sources/service/${service}`}
        head={(title) => <h1>{title}</h1>}
        add={over.add}
      />
    );
  });
}
function reset() {
  h.view = { kind: "connected", connectionId: "c1" };
  h.reads = {};
  h.pushed = [];
  h.refetched = [];
}
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  reset();
});

const verbs = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `mail.verb${i}`,
    label: `Verb number ${i}`,
    governance: i === 1 ? "propose" : "auto",
  }));
const sections = (integrationVerbs: unknown[]) => ({
  data: {
    integrations: [
      {
        name: "Gmail",
        connection: { provider: "google-mail" },
        verbs: integrationVerbs,
      },
    ],
  },
});
const sources = {
  data: {
    services: [
      {
        provider: "google",
        connections: [
          { provider: "google-mail", kind: "account", account: "ada@x.test" },
        ],
      },
    ],
  },
};

describe("success", () => {
  it("shows the account's name and what it switched on, the asking ones marked", () => {
    h.reads["connectors.sources"] = sources;
    h.reads["capabilities.registry.sections"] = sections(verbs(3));
    open("gmail");
    expect(host.querySelector("[data-success=success]")).not.toBeNull();
    expect(host.querySelector("h1")?.textContent).toBe("Gmail is connected");
    expect(host.querySelector("[data-account-line]")?.textContent).toBe(
      "ada@x.test"
    );
    const items = [...host.querySelectorAll("[data-switched-on] li")];
    expect(items.map((li) => li.textContent)).toEqual([
      "Verb number 0",
      "Verb number 2",
      "Verb number 1Asks you first",
    ]);
    expect(host.querySelectorAll("[data-asks-first]")).toHaveLength(1);
  });

  it("caps a long list with Show all N, and Show all reveals the rest", () => {
    h.reads["capabilities.registry.sections"] = sections(verbs(7));
    open("gmail");
    expect(host.querySelectorAll("[data-switched-on] li")).toHaveLength(4);
    const all = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Show all 7")
    )!;
    act(() => all.click());
    expect(host.querySelectorAll("[data-switched-on] li")).toHaveLength(7);
  });

  it("GitHub: the account it was verified as and the repository count", () => {
    h.reads["preferences.codeHostConnections"] = {
      data: {
        connections: [
          {
            installationId: "1",
            account: { login: "ada-dev" },
            repositories: {
              selection: "selected",
              names: ["a", "b", "c"],
              truncated: false,
            },
          },
        ],
      },
    };
    open("github");
    expect(host.querySelector("[data-github-facts]")?.textContent).toBe(
      "ada-dev · 3 repositories"
    );
  });

  it("GitHub: repositories the Control Plane could not read are said so, not 0", () => {
    h.reads["preferences.codeHostConnections"] = {
      data: {
        connections: [
          {
            installationId: "1",
            account: { login: "ada-dev" },
            repositories: { error: "boom" },
          },
        ],
      },
    };
    open("github");
    const line = host.querySelector("[data-github-facts]")!.textContent!;
    expect(line).toContain("couldn’t be read");
    expect(line).not.toContain("0 repositories");
  });

  it("a failed verbs read is an error with a retry, not an empty list and not nothing", () => {
    h.reads["capabilities.registry.sections"] = { error: new Error("down") };
    open("gmail");
    expect(host.querySelector("[data-switched-on]")).toBeNull();
    expect(host.textContent).toContain("What it can do couldn’t be read");
    const retry = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Retry")
    )!;
    act(() => retry.click());
    expect(h.refetched).toContain("capabilities.registry.sections");
  });

  it("a tool that declares no verbs omits the section (a fact, not a failure)", () => {
    h.reads["capabilities.registry.sections"] = sections([]);
    open("gmail");
    expect(host.querySelector("[data-switched-on]")).toBeNull();
    expect(host.textContent).not.toContain("couldn’t be read");
  });

  it("one filled button: Done goes to the source's page", () => {
    open("gmail");
    const done = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Done"
    )!;
    act(() => done.click());
    expect(h.pushed).toEqual(["/sources/service/gmail"]);
  });
});

describe("the other states", () => {
  it("a read in flight is arriving: no success mark, no Done", () => {
    h.view = { kind: "loading" };
    open("gmail");
    expect(host.querySelector("[data-success=arriving]")).not.toBeNull();
    expect(host.querySelector("[data-success-mark=success]")).toBeNull();
    expect(host.querySelector("h1")?.textContent).toBe("Checking Gmail…");
    expect(
      [...host.querySelectorAll("button")].map((b) => b.textContent)
    ).toEqual(["Skip for now"]);
  });

  it("an install waiting on a yes is not drawn as a success", () => {
    h.view = { kind: "pending_install", proposalIds: ["p-1"] };
    open("gmail");
    expect(host.querySelector("[data-success=needsYes]")).not.toBeNull();
    const review = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Review"
    )!;
    act(() => review.click());
    expect(h.pushed).toEqual(["/proposal/p-1"]);
  });

  it("a failed read says so, with a retry, never a success", () => {
    h.view = { kind: "failed" };
    open("gmail");
    expect(host.querySelector("[data-success=failed]")).not.toBeNull();
    expect(host.textContent).toContain("couldn’t be checked");
    expect(host.querySelector("[data-success-mark=success]")).toBeNull();
  });

  it("no such account: failed, with Try again back to the connect step", () => {
    h.view = { kind: "not_connected" };
    open("gmail", { add: true });
    const again = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Try again"
    )!;
    act(() => again.click());
    expect(h.pushed).toEqual(["/sources/add?step=service&service=gmail&add=1"]);
  });
});
