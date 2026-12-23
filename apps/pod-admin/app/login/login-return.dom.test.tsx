// @vitest-environment jsdom
/**
 * Where a login flow started on `/login` sends the browser back after a
 * Synap Cloud round trip, MOUNTED: the form's own call to Kratos is read.
 *
 * The loop it guards (investigation R1, 17 Dec 2026): `/login?refresh=1`
 * created its flow with `return_to = window.location.href`, the refresh page
 * itself. Kratos re-authenticated the person, sent them back to that page,
 * which never leaves on an active session, and a new refresh flow showed
 * the same form again. Every Synap Cloud re-auth looped.
 *
 * Rows, each ruling out a wrong rule:
 *  - a re-auth returns to the absolute destination (rules out "back to the
 *    refresh page", the loop; and "a bare path", which Kratos refuses);
 *  - a first sign-in still returns to the page itself (rules out "always the
 *    destination", which would skip the server's own session check).
 *
 * Granularity: the mount call site. `signInAgain` and the flow-reset branch
 * call the same `loginFlowReturnTo` through the same `flowReturnTo`; they are
 * covered by `lib/kratos-flow.return-to.test.ts`, not mounted here.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ONE router for every render, as Next.js gives: a new object per render
// would re-create the form's callbacks, re-run its mount effect and loop.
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

const DESTINATION = "/settings/security/passkeys";
const FLOW = {
  id: "flow-1",
  type: "browser",
  ui: { action: "https://pod.example.com/x", method: "POST", nodes: [] },
};

let root: Root | null = null;
let asked: string[] = [];

beforeEach(() => {
  asked = [];
  setPodAddress("https://pod.example.com");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      asked.push(String(url));
      return new Response(JSON.stringify(FLOW), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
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

async function mountAt(path: string, refresh: boolean) {
  window.history.replaceState({}, "", path);
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <LoginForm
        returnTo={DESTINATION}
        initialFlowId={null}
        refresh={refresh}
        serverSession={refresh ? "active" : "none"}
      />
    );
  });
  // The mount effect's fetch settles.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

/** The `return_to` of the login flow the form asked Kratos for. */
function flowReturnTo(): string | null {
  const create = asked.find((u) => u.includes("/self-service/login/browser"));
  expect(create, "the form asked Kratos for a login flow").toBeDefined();
  return new URL(create!).searchParams.get("return_to");
}

describe("/login: where a Synap Cloud round trip comes back to", () => {
  it("a re-auth (refresh=1) comes back to the destination, never to the refresh page", async () => {
    await mountAt(
      `/login?refresh=1&return=${encodeURIComponent(DESTINATION)}`,
      true
    );
    const created = asked.find((u) =>
      u.includes("/self-service/login/browser")
    );
    expect(new URL(created!).searchParams.get("refresh")).toBe("true");
    const back = flowReturnTo();
    expect(back).toBe(`${window.location.origin}${DESTINATION}`);
    expect(back).not.toContain("/login");
  });

  it("a first sign-in still comes back to the page itself", async () => {
    const page = `/login?return=${encodeURIComponent(DESTINATION)}`;
    await mountAt(page, false);
    expect(flowReturnTo()).toBe(`${window.location.origin}${page}`);
  });
});
