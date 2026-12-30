// @vitest-environment jsdom
/**
 * The embedded sign-in of a person who came from an app, mounted (the REAL hook
 * and section over the `connectors` double). A message moves the page only from
 * the trusted origin AND the frame's own window; `connect` is confirmed by the
 * pod's own read; the rest keeps the person here with a word and a way back;
 * a frame that never says `ready` falls back to today's link.
 *
 * Negative control: with `readConnectFrameMessage` accepting any origin or any
 * window, the foreign-origin and wrong-window cases fail (the page leaves).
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
        connectors: { connections: { fetch: async () => h.state.connections } },
      }),
      connectors: connectorsTrpcDouble(() => h.state),
      preferences: codeHostTrpcDouble(codeHostDoubleState()),
    },
  };
});

vi.mock("../../../lib/exit-link", () => ({ ExitLink: () => null }));

import { connectorsDoubleState } from "./__tests__/trpc-double";
import {
  ProviderConnectSection,
  useProviderConnect,
  type ProviderConnect,
} from "./provider-connect";
import { CONNECT_POLL_MS } from "../../(admin)/review/_lib/provide-connect";
import { CONNECT_FRAME_TIMEOUT_MS } from "../../../lib/connect-frame";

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

const LINK = "https://connect.synap.live/?session_token=abc";
const ORIGIN = "https://connect.synap.live";

let latest: ProviderConnect | null = null;
let changed = 0;
let backs = 0;
let hostAdd = false;
function Host() {
  const connect = useProviderConnect("google-mail", {
    frame: true,
    add: hostAdd,
    onChange: () => {
      changed += 1;
    },
  });
  latest = connect;
  return connect ? (
    <ProviderConnectSection
      connect={connect}
      withAction
      backToApp={{ go: () => void (backs += 1), failed: false }}
    />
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
const stateOf = () =>
  document
    .querySelector("[data-provider-connect]")
    ?.getAttribute("data-provider-connect");
const frameEl = () =>
  document.querySelector<HTMLIFrameElement>("iframe[data-connect-frame]");

async function mount(
  trust: unknown = { exact: ["https://connect.synap.live"] }
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => trust }))
  );
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Host />));
  await act(async () => {});
}

async function press() {
  act(() => latest!.connect());
  await act(async () => {});
}

async function post(
  data: unknown,
  over: { origin?: string; source?: "frame" | "window" } = {}
) {
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data,
        origin: over.origin ?? ORIGIN,
        source:
          over.source === "window"
            ? window
            : (frameEl()!.contentWindow as Window),
      })
    );
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  h.state = connectorsDoubleState();
  h.state.providers = answer([row()]);
  h.state.sessionAnswer = { connectLink: LINK };
  changed = 0;
  backs = 0;
  hostAdd = false;
  vi.spyOn(window, "open").mockImplementation(() => null);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  latest = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the frame", () => {
  it("draws the trusted Connect UI in a named, sandboxed frame and opens no tab", async () => {
    await mount();
    await press();
    expect(window.open).not.toHaveBeenCalled();
    const frame = frameEl()!;
    expect(frame.getAttribute("src")).toBe(LINK);
    expect(frame.getAttribute("title")).toBe("Gmail sign-in");
    const sandbox = frame.getAttribute("sandbox")!.split(" ");
    expect(sandbox).toContain("allow-popups-to-escape-sandbox");
    expect(sandbox).not.toContain("allow-top-navigation");
  });

  it("a link from a host the pod does not trust is a link to open by hand, never a frame", async () => {
    for (const link of [
      "https://connect.evil.example/x",
      "https://x.pod.synap.live/x",
      "https://api.synap.live/x",
    ]) {
      h.state.sessionAnswer = { connectLink: link };
      await mount();
      await press();
      expect(frameEl(), link).toBeNull();
      expect(document.body.textContent).toContain("Open the Gmail sign-in");
      act(() => root?.unmount());
      document.body.innerHTML = "";
    }
  });

  it("a pod that trusts nothing keeps today's tab", async () => {
    await mount({ exact: [] });
    await press();
    expect(frameEl()).toBeNull();
    expect(window.open).toHaveBeenCalled();
  });
});

describe("messages", () => {
  it("a message from a foreign origin changes nothing", async () => {
    await mount();
    await press();
    await post({ type: "close" }, { origin: "https://evil.example" });
    await post({ type: "connect" }, { origin: "https://evil.example" });
    await post({ type: "close" }, { origin: "https://x.pod.synap.live" });
    await post({ type: "close" }, { origin: "https://api.synap.live" });
    expect(stateOf()).toBe("waiting");
    expect(changed).toBe(0);
  });

  it("the right origin from another window (a popup, another frame) changes nothing", async () => {
    await mount();
    await press();
    await post({ type: "close" }, { source: "window" });
    expect(stateOf()).toBe("waiting");
  });

  it("malformed messages are dropped", async () => {
    await mount();
    await press();
    for (const data of [
      "close",
      null,
      42,
      [],
      {},
      { type: 3 },
      { type: "navigate" },
    ]) {
      await post(data);
    }
    expect(stateOf()).toBe("waiting");
  });

  it("connect, confirmed by the pod's own read, ends the wait and goes back", async () => {
    await mount();
    await press();
    h.state.providers = answer([row({ connected: true, connectionId: "c1" })]);
    await post({ type: "connect", payload: { connectionId: "c1" } });
    expect(changed).toBe(1);
  });

  it("connect the pod does not confirm stays, says so, and can be checked again", async () => {
    await mount();
    await press();
    await post({ type: "connect", payload: { connectionId: "c1" } });
    expect(changed).toBe(0);
    expect(stateOf()).toBe("waiting");
    expect(document.body.textContent).toContain(
      "this pod doesn’t see the account yet"
    );
    h.state.providers = answer([row({ connected: true, connectionId: "c1" })]);
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>("[data-connect-frame-check]")!
        .click();
    });
    expect(changed).toBe(1);
  });

  it("connect, not mirrored yet, then the broker's close: the wait goes on and the person goes back once the pod sees it", async () => {
    await mount();
    await press();
    await post({ type: "connect", payload: { connectionId: "c1" } });
    expect(document.body.textContent).toContain(
      "this pod doesn’t see the account yet"
    );
    await post({ type: "close" });
    expect(stateOf(), "close after connect ends nothing").toBe("waiting");
    expect(document.body.textContent).not.toContain("was closed before");
    h.state.providers = answer([row({ connected: true, connectionId: "c1" })]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONNECT_POLL_MS + 10);
    });
    expect(changed).toBe(1);
  });

  it("an add from an app whose install waits on an admin still goes back once this attempt's connection lands", async () => {
    hostAdd = true;
    h.state.connections = [{ provider: "google-mail", connectionId: "old" }];
    h.state.providers = answer([row({ connected: true, connectionId: "old" })]);
    await mount();
    await press();
    h.state.connections = [
      { provider: "google-mail", connectionId: "old" },
      { provider: "google-mail", connectionId: "new" },
    ];
    h.state.providers = answer([
      row({
        connected: false,
        connectionId: "new",
        pendingInstall: { proposalIds: ["p-1"] },
      }),
    ]);
    await post({ type: "connect", payload: { connectionId: "new" } });
    expect(changed).toBe(1);
  });

  it("error stays on the page with a word, the Connect button and the way back", async () => {
    await mount();
    await press();
    await post({
      type: "error",
      payload: { errorType: "x", errorMessage: "y" },
    });
    expect(stateOf()).toBe("not_connected");
    expect(frameEl()).toBeNull();
    expect(document.body.textContent).toContain(
      "The Gmail sign-in didn’t work. Try again."
    );
    expect(
      document.querySelector("[data-connect-provider]"),
      "retry"
    ).not.toBeNull();
    act(() =>
      document
        .querySelector<HTMLButtonElement>("[data-connect-frame-back]")!
        .click()
    );
    expect(backs).toBe(1);
    expect(changed).toBe(0);
  });

  it("close stays on the page with a word and a retry", async () => {
    await mount();
    await press();
    await post({ type: "close" });
    expect(stateOf()).toBe("not_connected");
    expect(document.body.textContent).toContain(
      "The Gmail sign-in was closed before it finished."
    );
    expect(document.querySelector("[data-connect-provider]")).not.toBeNull();
    await press();
    expect(frameEl(), "retry draws the frame again").not.toBeNull();
  });
});

describe("fallback", () => {
  it("no ready in time: today's flow, the link to open by hand", async () => {
    await mount();
    await press();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONNECT_FRAME_TIMEOUT_MS + 10);
    });
    expect(frameEl()).toBeNull();
    expect(stateOf()).toBe("waiting");
    const open = document.querySelector<HTMLAnchorElement>(
      'a[href="' + LINK + '"]'
    );
    expect(open?.textContent).toContain("Open the Gmail sign-in");
    expect(document.body.textContent).toContain("didn’t open here");
  });

  it("ready in time keeps the frame", async () => {
    await mount();
    await press();
    await post({ type: "ready" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONNECT_FRAME_TIMEOUT_MS + 10);
    });
    expect(frameEl()).not.toBeNull();
  });
});
