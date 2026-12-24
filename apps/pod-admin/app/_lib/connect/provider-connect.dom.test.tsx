// @vitest-environment jsdom
/**
 * The web connect, mounted (the REAL hook and section over the `connectors`
 * double), for what only a live page shows:
 *
 *   - M1: the wait ends when the account's row reads `pendingInstall` (the
 *     pod reads it `connected: false` while its install waits on an
 *     approval), so the page leaves "Waiting for your sign-in…" instead of
 *     waiting out 30 minutes;
 *   - S2: a closed sign-in tab is noticed (after the grace) and said; a
 *     refused start or disconnect says the catalog's reason by the pod's
 *     code, never the pod's English;
 *   - the link's `gmail` signs in to the pod's `google-mail` row.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorsDoubleState } from "./__tests__/trpc-double";

const h = vi.hoisted(() => ({
  state: null as unknown as ConnectorsDoubleState,
}));

vi.mock("../../../lib/trpc", async () => {
  const { connectorsTrpcDouble, codeHostTrpcDouble, codeHostDoubleState } =
    await import("./__tests__/trpc-double");
  return {
    trpc: {
      useUtils: () => ({
        connectors: { connections: { fetch: async () => undefined } },
      }),
      connectors: connectorsTrpcDouble(() => h.state),
      preferences: codeHostTrpcDouble(codeHostDoubleState()),
    },
  };
});

vi.mock("../../../lib/exit-link", () => ({
  ExitLink: () => null,
}));

import { connectorsDoubleState } from "./__tests__/trpc-double";
import {
  ProviderConnectSection,
  useProviderConnect,
  type ProviderConnect,
} from "./provider-connect";
import { SIGN_IN_CLOSED_GRACE_MS } from "./provider-connect-model";
import { CONNECT_POLL_MS } from "../../(admin)/review/_lib/provide-connect";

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

let latest: ProviderConnect | null = null;
function Host({ service }: { service: string }) {
  const connect = useProviderConnect(service);
  latest = connect;
  return connect ? (
    <ProviderConnectSection connect={connect} withAction />
  ) : null;
}

const answer = (providers: Array<Record<string, unknown>>) => ({
  configured: true,
  nangoStatus: "ok",
  tier: "local",
  connectorLimit: -1,
  providers,
});
const row = (over: Record<string, unknown> = {}) => ({
  id: "google-mail",
  provider: "google-mail",
  displayName: "Gmail",
  connected: false,
  ...over,
});

let root: Root | null = null;
const tab = { closed: false, opener: {}, location: { href: "" }, close() {} };

function mount(service = "google-mail") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Host service={service} />));
}
const stateOf = () =>
  document
    .querySelector("[data-provider-connect]")
    ?.getAttribute("data-provider-connect");
async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  h.state = connectorsDoubleState();
  tab.closed = false;
  vi.spyOn(window, "open").mockImplementation(() => tab as never);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  latest = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the wait for the sign-in, live", () => {
  it("ends when the row reads pendingInstall (connected: false), M1", async () => {
    h.state.providers = answer([row()]);
    h.state.sessionAnswer = { connectLink: "https://connect.example/x" };
    mount();
    act(() => latest!.connect());
    expect(stateOf()).toBe("waiting");
    // The person signed in; the install waits on an approval.
    h.state.providers = answer([
      row({ connectionId: "c1", pendingInstall: { proposalIds: ["p-1"] } }),
    ]);
    await tick(CONNECT_POLL_MS + 10);
    expect(stateOf()).toBe("pending_install");
  });

  it("a sign-in tab closed and still not connected after the grace is said, S2", async () => {
    h.state.providers = answer([row()]);
    h.state.sessionAnswer = { connectLink: "https://connect.example/x" };
    mount();
    act(() => latest!.connect());
    tab.closed = true;
    await tick(CONNECT_POLL_MS + 10);
    expect(stateOf(), "inside the grace, still waiting").toBe("waiting");
    await tick(SIGN_IN_CLOSED_GRACE_MS + CONNECT_POLL_MS);
    expect(stateOf()).toBe("not_connected");
    expect(document.body.textContent).toContain(
      "The Gmail sign-in was closed before it finished. Try again."
    );
  });

  it("the link's `gmail` starts the sign-in for the pod's `google-mail` row", () => {
    h.state.providers = answer([row()]);
    mount("gmail");
    expect(stateOf()).toBe("not_connected");
    act(() => latest!.connect());
    expect(h.state.sessionCalls).toEqual([{ providerId: "google-mail" }]);
  });
});

describe("refusals say the catalog's reason, never the pod's English (S2)", () => {
  it("a start refused PRECONDITION_FAILED", () => {
    h.state.providers = answer([row()]);
    h.state.sessionRefusal = {
      message: "No connection broker is configured on this pod.",
      data: { code: "PRECONDITION_FAILED" },
    };
    mount();
    act(() => latest!.connect());
    const alert = document.querySelector('[role="alert"]')?.textContent;
    expect(alert).toBe(
      "Gmail can’t be connected on this pod right now. Ask a pod admin to check it."
    );
    expect(document.body.textContent).not.toContain("broker");
  });

  it("a disconnect of a connection already gone says so", () => {
    h.state.providers = answer([row({ connected: true, connectionId: "c1" })]);
    h.state.disconnectRefusal = {
      message: "Connection c1 not found for this user",
      data: { code: "NOT_FOUND" },
    };
    mount();
    act(() => latest!.disconnect.confirm());
    expect(h.state.disconnectCalls).toEqual([{ connectionId: "c1" }]);
    const alert = document.querySelector('[role="alert"]')?.textContent;
    expect(alert).toBe("Gmail was already disconnected.");
    expect(document.body.textContent).not.toContain("not found for this user");
  });
});
