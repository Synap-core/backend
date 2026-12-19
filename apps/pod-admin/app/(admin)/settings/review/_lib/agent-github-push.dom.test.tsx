// @vitest-environment jsdom
/**
 * "GitHub pushes by your AIs" (plan ee2121e6 C, founder's switch 1): the
 * person's grant `agent_github_push` had a person-only door
 * (`preferences.setAgentGithubPush`) and no screen. Each state rendered
 * (react-dom/server), then the card in a real DOM (jsdom) with tRPC stubbed:
 * its switch reaches the door with the repositories typed, and withdraws the
 * grant with `null`. Nothing here reaches a pod.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  grant: null as null | { repositories: string[]; grantedAt: string },
  sent: [] as unknown[],
}));

vi.mock("../../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      preferences: { agentGithubPush: { invalidate: async () => undefined } },
    }),
    preferences: {
      agentGithubPush: {
        useQuery: () => ({
          data: { grant: h.grant },
          isError: false,
          error: null,
          refetch: () => undefined,
        }),
      },
      setAgentGithubPush: {
        useMutation: () => ({
          mutate: (input: unknown) => h.sent.push(input),
          isPending: false,
        }),
      },
    },
  },
}));
vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@heroui/react")>()),
  addToast: () => undefined,
}));

import {
  AgentGithubPushCard,
  AgentGithubPushView,
  parseRepositories,
  type AgentGithubPushState,
} from "./agent-github-push";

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

let root: Root | null = null;
function mount(el: ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(el);
  });
}
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  h.grant = null;
  h.sent = [];
});

const ready = (repositories: string[] | null): AgentGithubPushState => ({
  kind: "ready",
  repositories,
  pending: false,
  onAllow: () => {},
  onWithdraw: () => {},
});
const render = (state: AgentGithubPushState) =>
  renderToStaticMarkup(<AgentGithubPushView state={state} />);
const toggle = () =>
  document.querySelector<HTMLInputElement>('input[role="switch"]')!;

describe("GitHub pushes by your AIs: each state", () => {
  it("says what the grant allows, in one line", () => {
    expect(render(ready(null))).toContain(
      "push branches and open pull requests"
    );
  });

  // Catches: a failed read drawn as "Not allowed", which invites a re-grant.
  it("a failed read is an error with Retry, never Not allowed", () => {
    const out = render({ kind: "failed", onRetry: () => {} });
    expect(out).toContain("Couldn’t read whether your AIs may push");
    expect(out).toContain(">Retry<");
    expect(out).not.toContain("Not allowed");
  });

  it("not granted: one switch, off; the repositories field is one rung away", () => {
    const out = render(ready(null));
    expect(out).toContain("Not allowed");
    expect((out.match(/role="switch"/g) ?? []).length).toBe(1);
    expect(out).not.toContain("Repositories");
  });

  it("granted: the switch is on and names the repositories", () => {
    const out = render(ready(["acme/api", "acme/web"]));
    expect(out).toContain("Allowed: acme/api, acme/web");
    expect(out).toMatch(
      /role="switch"[^>]*checked=""|checked=""[^>]*role="switch"/
    );
  });

  it("reads repositories separated by commas or spaces", () => {
    expect(parseRepositories(" acme/api, acme/web\nacme/cli ,")).toEqual([
      "acme/api",
      "acme/web",
      "acme/cli",
    ]);
  });
});

describe("GitHub pushes by your AIs: the switch reaches the person-only door", () => {
  it("switching on asks for repositories, and Allow sends them", () => {
    mount(<AgentGithubPushCard />);
    act(() => toggle().click());
    const field = document.querySelector<HTMLInputElement>(
      '[data-testid="agent-github-push"] form input'
    );
    expect(field).not.toBeNull();
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!.call(field, "acme/api, acme/web");
      field!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      document
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    expect(h.sent).toEqual([{ repositories: ["acme/api", "acme/web"] }]);
  });

  it("switching off withdraws the grant (null)", () => {
    h.grant = { repositories: ["acme/api"], grantedAt: "2026-12-19T00:00:00Z" };
    mount(<AgentGithubPushCard />);
    expect(toggle().checked).toBe(true);
    act(() => toggle().click());
    expect(h.sent).toEqual([{ repositories: null }]);
  });
});
