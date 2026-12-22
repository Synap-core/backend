// @vitest-environment jsdom
/**
 * "GitHub pushes by your AIs" (plan ee2121e6 C, founder's switch 1): the
 * person's grant `agent_github_push` had a person-only door
 * (`preferences.setAgentGithubPush`) and no screen. Each state rendered
 * (react-dom/server), then the card in a real DOM (jsdom) with tRPC stubbed:
 * Allow and Change send the repositories typed (Change without a withdraw
 * first), more than the door takes is refused in the field, Withdraw sends
 * `null`. Nothing here reaches a pod.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  grant: null as null | { repositories: string[]; grantedAt: string },
  sent: [] as unknown[],
  connections: { connected: false, connections: [] as unknown[] },
  connects: 0,
  disconnects: [] as unknown[],
}));

vi.mock("../../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      preferences: {
        agentGithubPush: { invalidate: async () => undefined },
        codeHostConnections: { invalidate: async () => undefined },
      },
    }),
    preferences: {
      codeHostConnections: {
        useQuery: () => ({
          data: h.connections,
          isError: false,
          error: null,
          refetch: () => undefined,
        }),
      },
      connectCodeHost: {
        useMutation: () => ({
          mutate: () => {
            h.connects += 1;
          },
          isPending: false,
        }),
      },
      disconnectCodeHost: {
        useMutation: () => ({
          mutate: (input: unknown) => h.disconnects.push(input),
          isPending: false,
        }),
      },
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

import { GITHUB_GRANT_MAX_REPOSITORIES } from "@synap-core/types/preferences/model";
import {
  AgentGithubPushCard,
  AgentGithubPushView,
  parseRepositories,
  type AgentGithubPushState,
  type CodeHostState,
} from "./agent-github-push";
import type { CodeHostConnection } from "./code-host-model";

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
  h.connections = { connected: false, connections: [] };
  h.connects = 0;
  h.disconnects = [];
});

const ready = (repositories: string[] | null): AgentGithubPushState => ({
  kind: "ready",
  repositories,
  pending: false,
  onAllow: () => {},
  onWithdraw: () => {},
});
const notConnected: CodeHostState = {
  kind: "ready",
  connections: [],
  pending: false,
  onConnect: () => {},
  onDisconnect: () => {},
  onRetry: () => {},
};
const render = (
  state: AgentGithubPushState,
  codeHost: CodeHostState = notConnected
) =>
  renderToStaticMarkup(
    <AgentGithubPushView state={state} codeHost={codeHost} />
  );
/** A button of the card, by its exact words. */
const button = (words: string) =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === words
  );
const field = () =>
  document.querySelector<HTMLInputElement>(
    '[data-testid="agent-github-push"] form input'
  );
function type(text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(field(), text);
    field()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function submit() {
  act(() => {
    document
      .querySelector('[data-testid="agent-github-push"] form')!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

describe("GitHub pushes by your AIs: each state", () => {
  it("says what the grant allows, in one line", () => {
    expect(render(ready(null))).toContain(
      "push branches and open pull requests"
    );
  });

  // Catches: a failed read drawn as "Not allowed", which invites a re-grant.
  it("a failed read is an error with Try again, never Not allowed", () => {
    const out = render({ kind: "failed", onRetry: () => {} });
    expect(out).toContain("Couldn’t read whether your AIs may push");
    expect(out).toContain(">Try again<");
    expect(out).not.toContain("Not allowed");
  });

  // Catches: a control that reads "on" beside the words "Not allowed".
  it("not granted: one door, Allow…; no switch, and the field one rung away", () => {
    const out = render(ready(null));
    expect(out).toContain("Not allowed");
    expect(out).toContain(">Allow…<");
    expect(out).not.toContain('role="switch"');
    expect(out).not.toContain("Repositories");
  });

  it("granted: names the repositories, with Change repositories and Withdraw", () => {
    const out = render(ready(["acme/api", "acme/web"]));
    expect(out).toContain("Allowed: acme/api, acme/web");
    expect(out).toContain(">Change repositories<");
    expect(out).toContain(">Withdraw<");
    expect(out).not.toContain("Not allowed");
  });

  it("reads repositories separated by commas or spaces", () => {
    expect(parseRepositories(" acme/api, acme/web\nacme/cli ,")).toEqual([
      "acme/api",
      "acme/web",
      "acme/cli",
    ]);
  });
});

describe("GitHub pushes by your AIs: each verb reaches the person-only door", () => {
  it("Allow… opens the field, and Allow sends what was typed", () => {
    mount(<AgentGithubPushCard />);
    expect(field()).toBeNull();
    act(() => button("Allow…")!.click());
    type("acme/api, acme/web");
    submit();
    expect(h.sent).toEqual([{ repositories: ["acme/api", "acme/web"] }]);
  });

  // Catches: changing the list only by withdraw + allow, which cuts live runs.
  it("Change repositories re-sends the whole list through the same door, never null first", () => {
    h.grant = { repositories: ["acme/api"], grantedAt: "2026-12-19T00:00:00Z" };
    mount(<AgentGithubPushCard />);
    act(() => button("Change repositories")!.click());
    expect(field()!.value).toBe("acme/api");
    type("acme/api, acme/web");
    submit();
    expect(h.sent).toEqual([{ repositories: ["acme/api", "acme/web"] }]);
  });

  it("more repositories than the door takes: said in the field, nothing sent", () => {
    mount(<AgentGithubPushCard />);
    act(() => button("Allow…")!.click());
    const many = Array.from(
      { length: GITHUB_GRANT_MAX_REPOSITORIES + 1 },
      (_, i) => `acme/r${i}`
    );
    type(many.join(", "));
    expect(document.body.textContent).toContain(
      `Name at most ${GITHUB_GRANT_MAX_REPOSITORIES} repositories.`
    );
    submit();
    expect(h.sent).toEqual([]);
    // At the limit, it goes.
    type(many.slice(1).join(", "));
    submit();
    expect(h.sent).toEqual([{ repositories: many.slice(1) }]);
  });

  it("Withdraw sends null", () => {
    h.grant = { repositories: ["acme/api"], grantedAt: "2026-12-19T00:00:00Z" };
    mount(<AgentGithubPushCard />);
    act(() => button("Withdraw")!.click());
    expect(h.sent).toEqual([{ repositories: null }]);
  });
});

// ── The code-host place (plan 388d5136 lane A4) ───────────────────────────

const CONNECTION = {
  provider: "github",
  host: "github.com",
  installationId: "4242",
  account: { login: "acme", type: "Organization" },
  verifiedAs: "org_admin",
  connectedAs: "octocat",
  verifiedAt: "2026-12-19T10:00:00.000Z",
};
const connected = (
  repositories?: CodeHostConnection["repositories"]
): CodeHostState => ({
  ...notConnected,
  connections: [{ ...CONNECTION, ...(repositories ? { repositories } : {}) }],
});
/** The mark of one link: its state, read from the row the card draws. */
const mark = (out: string, link: string) =>
  new RegExp(`data-link="${link}" data-state="(\\w+)"`).exec(out)?.[1];
/** The filled (solid) buttons' words: the person's ONE next move. */
const filled = (out: string) =>
  [...out.matchAll(/<button[^>]*data-next="true"[^>]*>([^<]*)<\/button>/g)].map(
    (m) => m[1]
  );

describe("the code-host place: each state", () => {
  it("not connected: Connect GitHub is the one filled button; the connection is marked missing", () => {
    const out = render(ready(null));
    expect(out).toContain("GitHub not connected");
    expect(out).toContain(">Connect GitHub<");
    expect(mark(out, "connection")).toBe("missing");
    expect(mark(out, "grant")).toBe("missing");
    expect(mark(out, "passes")).toBe("unknown");
    expect(filled(out)).toEqual(["Connect GitHub"]);
  });

  it("connected while passes are off: who and where, the passes line, Allow… is the next move", () => {
    const out = render(
      ready(null),
      connected({ error: "GITHUB_MINT_DISABLED" })
    );
    expect(out).toContain("@octocat on acme");
    expect(out).toContain("an organization you administer");
    expect(out).toContain("Verified ");
    expect(out).toContain("Passes are switched off on Synap Cloud.");
    expect(out).toContain(">Disconnect<");
    expect(out).not.toContain(">Connect GitHub<");
    expect(mark(out, "connection")).toBe("ok");
    expect(mark(out, "passes")).toBe("missing");
    expect(filled(out)).toEqual(["Allow…"]);
  });

  it("connected with its repositories and a grant: every link holds, no filled button", () => {
    const out = render(
      ready(["acme/api"]),
      connected({
        selection: "selected",
        names: ["acme/api", "acme/web"],
        truncated: false,
      })
    );
    expect(out).toContain("Covers acme/api, acme/web");
    expect(mark(out, "connection")).toBe("ok");
    expect(mark(out, "grant")).toBe("ok");
    expect(mark(out, "passes")).toBe("ok");
    expect(filled(out)).toEqual([]);
  });

  it("a long list is capped and says how many more", () => {
    const names = Array.from({ length: 8 }, (_, i) => `acme/r${i}`);
    const out = render(
      ready(["acme/r0"]),
      connected({ selection: "selected", names, truncated: false })
    );
    expect(out).toContain(
      "Covers acme/r0, acme/r1, acme/r2, acme/r3, acme/r4 and 3 more"
    );
  });

  // Catches: a failed repositories read drawn as an empty list.
  it("a failed repositories read says so with Try again, never an empty list", () => {
    const out = render(
      ready(["acme/api"]),
      connected({ error: "GITHUB_INSTALLATION_GONE" })
    );
    expect(out).toContain(
      "Couldn’t read the repositories this connection covers."
    );
    expect(out).toContain(">Try again<");
    expect(out).not.toContain("Covers no repository");
    expect(mark(out, "passes")).toBe("unknown");
  });

  // Catches: a failed connection read drawn as "not connected", which invites
  // a second connect.
  it("a failed connection read is an error with Try again, never not connected", () => {
    const out = render(ready(null), {
      kind: "failed",
      reason: "GITHUB_POD_NOT_ENROLLED",
      onRetry: () => {},
    });
    expect(out).toContain("Couldn’t read your GitHub connection.");
    expect(out).toContain("isn’t linked to Synap Cloud");
    expect(out).toContain(">Try again<");
    expect(out).not.toContain("GitHub not connected");
    expect(out).not.toContain(">Connect GitHub<");
    expect(mark(out, "connection")).toBe("unknown");
  });
});

describe("the code-host place: each verb reaches its door", () => {
  it("Connect GitHub calls the connect door", () => {
    mount(<AgentGithubPushCard />);
    act(() => button("Connect GitHub")!.click());
    expect(h.connects).toBe(1);
  });

  it("Disconnect names the installation", () => {
    h.connections = { connected: true, connections: [CONNECTION] };
    mount(<AgentGithubPushCard />);
    act(() => button("Disconnect")!.click());
    expect(h.disconnects).toEqual([{ installationId: "4242" }]);
  });
});
