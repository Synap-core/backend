// @vitest-environment jsdom
/**
 * `/login?flow=<id>` with no `return`, MOUNTED: where the sign-in leads,
 * read from the Kratos flow itself.
 *
 * Kratos' redirect back to its login ui_url carries only the flow id (an
 * error on a Synap Cloud round trip). The form used the page's `return`,
 * absent, so the person landed on `/` instead of where they were going, and
 * a re-auth flow was shown as a first sign-in (founder, lab pod on v1.2.12,
 * 19 Dec 2026). The flow's own `return_to` and `refresh` hold both.
 *
 * Rows, each ruling out a wrong rule:
 *  - a re-auth flow (`refresh`, `return_to` = the destination) shows "Confirm
 *    it's you" with Kratos' error, and a sign-in goes to the destination
 *    (rules out "the page's return, else /", and "refresh only from the
 *    address");
 *  - a first sign-in flow (`return_to` = the /login page) goes to THAT
 *    page's `return` (rules out "the flow's return_to as is", which would
 *    land back on /login);
 *  - "Back to sign-in" keeps a re-auth a re-auth (rules out the link that
 *    dropped `refresh=1`, letting a signed-in person through unconfirmed).
 *
 * Stood in: Kratos (fetch) and the router.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => {
  const state = { replaced: [] as string[] };
  // ONE router for every render, as Next.js gives.
  const router = {
    replace: (to: string) => void state.replaced.push(to),
    push() {},
    refresh() {},
  };
  return Object.assign(state, { router });
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/login",
  useRouter: () => nav.router,
  useSearchParams: () => new URLSearchParams(),
}));

import { resetPodAddress, setPodAddress } from "../../lib/pod-address";
import { signInHref } from "../../lib/sign-in-href";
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

const KRATOS_ERROR = "Synap Cloud sign-in did not finish. Try again.";

function loginFlow(returnTo: string, refresh: boolean) {
  return {
    id: "flow-1",
    type: "browser",
    refresh,
    return_to: returnTo,
    ui: {
      action: "https://pod.example.com/self-service/login?flow=flow-1",
      method: "POST",
      messages: [{ id: 4000001, type: "error", text: KRATOS_ERROR }],
      nodes: [
        {
          type: "input",
          group: "default",
          attributes: { name: "csrf_token", type: "hidden", value: "t" },
        },
        {
          type: "input",
          group: "default",
          attributes: { name: "identifier", type: "text", value: "a@b.c" },
        },
        {
          type: "input",
          group: "password",
          attributes: { name: "password", type: "password" },
        },
      ],
    },
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

let root: Root | null = null;
/** What Kratos answers: the flow by id, by kind; a submit signs in. */
let flows: Partial<Record<string, unknown>> = {};

beforeEach(() => {
  nav.replaced = [];
  flows = {};
  setPodAddress("https://pod.example.com");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(String(url));
      if ((init?.method ?? "GET") === "POST") {
        return json({
          session: { id: "s", active: true, identity: { id: "i" } },
        });
      }
      const kind = u.pathname.match(/self-service\/(\w+)\/flows/)?.[1];
      const flow = kind ? flows[kind] : undefined;
      return flow ? json(flow) : json({ error: { code: 404 } }, 404);
    })
  );
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  resetPodAddress();
});

async function mount(props: {
  returnTo: string;
  refresh: boolean;
  destinationFromFlow: boolean;
}) {
  window.history.replaceState({}, "", "/login?flow=flow-1");
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <LoginForm
        returnTo={props.returnTo}
        initialFlowId="flow-1"
        destinationFromFlow={props.destinationFromFlow}
        refresh={props.refresh}
        serverSession="active"
      />
    );
  });
  // The mount effect's fetches settle.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function submit() {
  const form = document.querySelector("form");
  expect(form, "the flow's form is shown").not.toBeNull();
  await act(async () => {
    form!.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("/login?flow=<id>: where the sign-in leads", () => {
  it("a re-auth flow is confirmed as one, shows Kratos' error, and returns to its destination", async () => {
    flows.login = loginFlow(
      `${window.location.origin}/start/access#two-factor`,
      true
    );
    await mount({ returnTo: "/", refresh: false, destinationFromFlow: true });
    expect(document.querySelector("h1")?.textContent).toBe("Confirm it's you");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      KRATOS_ERROR
    );
    await submit();
    expect(nav.replaced).toEqual(["/start/access#two-factor"]);
  });

  it("a first sign-in flow returns to its /login page's own destination", async () => {
    flows.login = loginFlow(
      `${window.location.origin}${signInHref("/start/access")}`,
      false
    );
    await mount({ returnTo: "/", refresh: false, destinationFromFlow: true });
    expect(document.querySelector("h1")?.textContent).toBe(
      "Sign in to this Pod"
    );
    await submit();
    expect(nav.replaced).toEqual(["/start/access"]);
  });

  it("Back to sign-in keeps a re-auth a re-auth", async () => {
    // A refused Synap Cloud sign-in comes back with a REGISTRATION flow id.
    flows.registration = {
      id: "flow-1",
      type: "browser",
      ui: {
        action: "https://pod.example.com/self-service/registration?flow=flow-1",
        method: "POST",
        messages: [{ id: 4000001, type: "error", text: KRATOS_ERROR }],
        nodes: [],
      },
    };
    await mount({
      returnTo: "/settings/security",
      refresh: true,
      destinationFromFlow: false,
    });
    const back = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Back to sign-in"
    );
    expect(back, "the way back is offered").toBeDefined();
    await act(async () => back!.click());
    expect(nav.replaced).toEqual([
      signInHref("/settings/security", { refresh: true }),
    ]);
    expect(nav.replaced[0]).toContain("refresh=1");
  });
});
