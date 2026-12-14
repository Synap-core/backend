/**
 * The web connect of one provider account (lane A3), drawn: the REAL hook and
 * section against a `connectors` tRPC double, in every state the founder
 * named (not configured / not offered / not connected / connected + its
 * mark / needs reconnecting) plus a failed read, a read in flight and an
 * install waiting on approval. And the press: "Connect Google" starts a
 * session for exactly that provider through the pod's one door.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorsDoubleState } from "./__tests__/trpc-double";

const h = vi.hoisted(() => ({
  state: null as unknown as ConnectorsDoubleState,
  buttons: new Map<string, () => void>(),
}));

vi.mock("../../../lib/trpc", async () => {
  const { connectorsTrpcDouble } = await import("./__tests__/trpc-double");
  return {
    trpc: {
      useUtils: () => ({}),
      connectors: connectorsTrpcDouble(() => h.state),
    },
  };
});

vi.mock("../../../lib/exit-link", () => ({
  ExitLink: ({ label }: { label: string }) => (
    <span data-exit-link="">{label}</span>
  ),
}));

/* Record each button's press under its text; render the real one. */
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (props: Record<string, unknown>) => {
    if (
      typeof props.children === "string" &&
      typeof props.onPress === "function"
    )
      h.buttons.set(props.children, props.onPress as () => void);
    return createElement(real.Button, props as never);
  };
  return { ...real, Button };
});

import { connectorsDoubleState } from "./__tests__/trpc-double";
import { ProviderConnectSection, useProviderConnect } from "./provider-connect";
import type { CardConnectionState } from "./provider-connect-model";

function Host({
  cardState = null,
  admin = false,
}: {
  cardState?: CardConnectionState;
  admin?: boolean;
}) {
  const connect = useProviderConnect("google", { cardState });
  return connect ? (
    <ProviderConnectSection
      connect={connect}
      withAction
      viewerIsPodAdmin={admin}
    />
  ) : (
    <p>none</p>
  );
}

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const render = (props: Parameters<typeof Host>[0] = {}) =>
  renderToStaticMarkup(<Host {...props} />);

const answer = (
  providers: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {}
) => ({
  configured: true,
  nangoStatus: "ok",
  tier: "local",
  connectorLimit: -1,
  providers,
  ...extra,
});

beforeEach(() => {
  h.state = connectorsDoubleState();
  h.buttons.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the account section, per state", () => {
  it("no provider to connect: nothing is drawn", () => {
    function NoProvider() {
      const connect = useProviderConnect(null);
      return <p>{connect === null ? "none" : "some"}</p>;
    }
    expect(renderToStaticMarkup(<NoProvider />)).toContain("none");
  });

  it("reading: a placeholder, no verdict", () => {
    const html = render();
    expect(html).toContain('data-provider-connect="loading"');
    expect(text(html)).not.toContain("Connect Google");
    expect(text(html)).not.toContain("No connection broker");
  });

  it("a failed read says so with Retry — never 'no broker', never 'not connected'", () => {
    h.state.failed = true;
    const html = render();
    expect(html).toContain('data-provider-connect="failed"');
    const page = text(html);
    expect(page).toContain("The Google connection couldn’t be checked.");
    expect(page).toContain("Retry");
    expect(page).not.toContain("No connection broker");
    expect(page).not.toContain("Connect Google");
  });

  it("not configured: says so plainly, and who sets it up", () => {
    h.state.providers = answer([], { configured: false });
    const html = render();
    expect(html).toContain('data-provider-connect="no_broker"');
    const page = text(html);
    expect(page).toContain("No connection broker is configured on this pod.");
    expect(page).toContain("A pod admin sets it up.");
    expect(page).not.toContain("Connect Google");
    expect(html).not.toContain("data-exit-link");
  });

  it("not configured, read by a pod admin: no door to another app", () => {
    h.state.providers = answer([], { configured: false });
    const html = render({ admin: true });
    expect(html).toContain('data-provider-connect="no_broker"');
    expect(html).not.toContain("data-exit-link");
    expect(text(html)).not.toContain("Set it up in the app");
  });

  it("a broker that does not offer it: not offered, no Connect; a member is told who adds it", () => {
    h.state.providers = answer([
      {
        id: "github",
        provider: "github",
        displayName: "GitHub",
        connected: false,
      },
    ]);
    const html = render();
    expect(html).toContain('data-provider-connect="not_offered"');
    expect(text(html)).toContain(
      "Google isn’t set up on this pod’s connection service yet."
    );
    expect(text(html)).toContain("Ask a pod admin to add it.");
    expect(text(html)).not.toContain("(Nango)");
    expect(text(html)).not.toContain("Connect Google");
  });

  it("not offered, read by a pod admin: what to add, and where", () => {
    h.state.providers = answer([
      {
        id: "github",
        provider: "github",
        displayName: "GitHub",
        connected: false,
      },
    ]);
    const html = render({ admin: true });
    expect(html).toContain('data-provider-connect="not_offered"');
    expect(text(html)).toContain(
      "Add the Google integration to this pod’s connection service (Nango), then come back."
    );
    expect(text(html)).not.toContain("Ask a pod admin");
  });

  it("not connected: its mark, and Connect Google as the one move", () => {
    h.state.providers = answer([
      {
        id: "google",
        provider: "google",
        displayName: "Google",
        connected: false,
      },
    ]);
    const html = render();
    expect(html).toContain('data-provider-connect="not_connected"');
    expect(html).toContain('data-connect-provider="google"');
    const page = text(html);
    expect(page).toContain("Not connected");
    expect(page).toContain("Connect Google");
    expect(page).not.toContain("Disconnect");
  });

  it("connected: its mark and Disconnect, no Connect", () => {
    h.state.providers = answer([
      {
        id: "google",
        provider: "google",
        displayName: "Google",
        connected: true,
        connectionId: "conn-1",
      },
    ]);
    const html = render();
    expect(html).toContain('data-provider-connect="connected"');
    expect(html).toContain('data-disconnect-provider="google"');
    const page = text(html);
    expect(page).toContain("Connected");
    expect(page).toContain("Your Google account is connected.");
    expect(page).not.toContain("Connect Google");
  });

  it("expired (the card's word): Reconnect Google, and Disconnect", () => {
    h.state.providers = answer([
      {
        id: "google",
        provider: "google",
        displayName: "Google",
        connected: true,
        connectionId: "conn-1",
      },
    ]);
    const html = render({ cardState: "expired" });
    expect(html).toContain('data-provider-connect="reconnect"');
    const page = text(html);
    expect(page).toContain("Reconnect Google");
    expect(page).toContain("Disconnect");
    expect(page).toContain("expired or was revoked");
  });

  it("connected, its tools waiting on an approval: a door to that approval", () => {
    h.state.providers = answer([
      {
        id: "google",
        provider: "google",
        displayName: "Google",
        connected: false,
        pendingInstall: { proposalIds: ["p-1"] },
      },
    ]);
    const html = render();
    expect(html).toContain('data-provider-connect="pending_install"');
    expect(html).toContain('href="/proposal/p-1"');
    expect(text(html)).not.toContain("Connect Google");
  });
});

describe("the press", () => {
  it("Connect Google opens a tab inside the press and starts a session for google, through the pod's door", () => {
    h.state.providers = answer([
      {
        id: "google",
        provider: "google",
        displayName: "Google",
        connected: false,
      },
    ]);
    render();
    const press = h.buttons.get("Connect Google");
    expect(press, "the Connect button was rendered").toBeTypeOf("function");
    const open = vi.fn(() => null);
    vi.stubGlobal("window", { open });
    press!();
    expect(open).toHaveBeenCalledTimes(1);
    expect(h.state.sessionCalls).toEqual([{ providerId: "google" }]);
  });
});
