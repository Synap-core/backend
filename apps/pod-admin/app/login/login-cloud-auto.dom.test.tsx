// @vitest-environment jsdom
/**
 * `/login` for a person who came from Synap Cloud's pod chooser, MOUNTED:
 * the form presses "Continue with Synap Cloud" itself, at most once.
 *
 * Rows, each ruling out a wrong rule:
 *  - the hint, a fresh flow offering Synap Cloud: the oidc submit goes out and
 *    the browser leaves for the Control Plane (rules out "ask twice");
 *  - the same sign-in mounted again (Back, reload, Cloud came back with no
 *    session): the form, no second submit (rules out a loop);
 *  - no hint: the form, nothing sent (rules out "always");
 *  - a flow without Synap Cloud (provider off): the form;
 *  - Kratos refusing the submit: the form;
 *  - a `?flow=` id (an error or cancel coming back): the form, nothing sent.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({
  router: { replace() {}, push() {}, refresh() {} },
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/login",
  useRouter: () => nav.router,
  useSearchParams: () => new URLSearchParams(),
}));

import { resetPodAddress, setPodAddress } from "../../lib/pod-address";
import { LoginForm } from "./LoginForm";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const RETURN = "/oauth/consent?client_id=app&state=s1&synap_sign_in=cloud";
const CLOUD_NODES = [
  {
    type: "input",
    group: "default",
    attributes: { name: "csrf_token", type: "hidden", value: "tok" },
  },
  {
    type: "input",
    group: "password",
    attributes: { name: "identifier", type: "text", value: "" },
  },
  {
    type: "input",
    group: "oidc",
    attributes: { name: "provider", type: "submit", value: "cp" },
    meta: { label: { text: "Synap Cloud" } },
  },
];
const NO_CLOUD_NODES = CLOUD_NODES.slice(0, 2);
const flowOf = (nodes: unknown[]) => ({
  id: "flow-1",
  type: "browser",
  ui: { action: "https://pod.example.com/submit", method: "POST", nodes },
});

let root: Root | null = null;
let posted: Array<Record<string, unknown>> = [];
let leftFor: string | null = null;
let nodes: unknown[] = CLOUD_NODES;
let submitAnswer: () => Response;

beforeEach(() => {
  posted = [];
  leftFor = null;
  nodes = CLOUD_NODES;
  submitAnswer = () =>
    new Response(
      JSON.stringify({ redirect_browser_to: "https://cp.example.com/oidc" }),
      { status: 422, headers: { "content-type": "application/json" } }
    );
  window.sessionStorage.clear();
  setPodAddress("https://pod.example.com");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posted.push(JSON.parse(String(init.body)));
        return submitAnswer();
      }
      return new Response(JSON.stringify(flowOf(nodes)), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    })
  );
  vi.stubGlobal("location", {
    ...window.location,
    assign: (u: string) => void (leftFor = u),
  });
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  resetPodAddress();
});

async function mount(
  props: { autoStartCloud?: boolean; initialFlowId?: string | null } = {}
) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <LoginForm
        returnTo={RETURN}
        initialFlowId={props.initialFlowId ?? null}
        serverSession="none"
        autoStartCloud={props.autoStartCloud ?? true}
      />
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

const text = () => document.body.textContent ?? "";

describe("/login: Synap Cloud pressed for a person who came from its chooser", () => {
  it("submits the oidc method once and leaves for the Control Plane", async () => {
    await mount();
    expect(posted).toEqual([
      { csrf_token: "tok", method: "oidc", provider: "cp" },
    ]);
    expect(leftFor).toBe("https://cp.example.com/oidc");
    expect(text()).toContain("Signing you in with Synap Cloud");
  });

  it("a second mount of the same sign-in shows the form and sends nothing", async () => {
    await mount();
    act(() => root?.unmount());
    document.body.innerHTML = "";
    posted = [];
    leftFor = null;
    await mount();
    expect(posted).toEqual([]);
    expect(leftFor).toBeNull();
    expect(text()).toContain("Sign in to this Pod");
    expect(text()).toContain("Continue with Synap Cloud");
  });

  it("does nothing without the hint", async () => {
    await mount({ autoStartCloud: false });
    expect(posted).toEqual([]);
    expect(text()).toContain("Continue with Synap Cloud");
  });

  it("shows the form when the flow offers no Synap Cloud", async () => {
    nodes = NO_CLOUD_NODES;
    await mount();
    expect(posted).toEqual([]);
    expect(text()).toContain("Sign in to this Pod");
  });

  it("shows the form when Kratos refuses the submit", async () => {
    submitAnswer = () =>
      new Response(
        JSON.stringify({ error: { id: "x", code: 500, message: "no" } }),
        { status: 500, headers: { "content-type": "application/json" } }
      );
    await mount();
    expect(posted).toHaveLength(1);
    expect(leftFor).toBeNull();
    expect(text()).toContain("Sign in to this Pod");
  });

  it("never starts on a flow id (an error or cancel coming back)", async () => {
    await mount({ initialFlowId: "flow-1" });
    expect(posted).toEqual([]);
    expect(text()).toContain("Continue with Synap Cloud");
  });
});
