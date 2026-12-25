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
import type {
  CodeHostDoubleState,
  ConnectorsDoubleState,
} from "./__tests__/trpc-double";

const h = vi.hoisted(() => ({
  state: null as unknown as ConnectorsDoubleState,
  codeHost: null as unknown as CodeHostDoubleState,
  buttons: new Map<string, () => void>(),
}));

vi.mock("../../../lib/trpc", async () => {
  const { connectorsTrpcDouble, codeHostTrpcDouble } =
    await import("./__tests__/trpc-double");
  return {
    trpc: {
      useUtils: () => ({}),
      connectors: connectorsTrpcDouble(() => h.state),
      preferences: codeHostTrpcDouble(() => h.codeHost),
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

import {
  codeHostDoubleState,
  connectorsDoubleState,
} from "./__tests__/trpc-double";
import { ProviderConnectSection, useProviderConnect } from "./provider-connect";
import type { CardConnectionState } from "./provider-connect-model";

function Host({
  cardState = null,
  admin = false,
  provider = "google",
}: {
  cardState?: CardConnectionState;
  admin?: boolean;
  provider?: string;
}) {
  const connect = useProviderConnect(provider, { cardState });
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
  h.codeHost = codeHostDoubleState();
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
    expect(text(html)).not.toContain("can’t be connected here yet");
  });

  it("a failed read says so with Try again — never 'not set up', never 'not connected'", () => {
    h.state.failed = true;
    const html = render();
    expect(html).toContain('data-provider-connect="failed"');
    const page = text(html);
    expect(page).toContain("Your Google account couldn’t be checked.");
    expect(page).toContain("Try again");
    expect(page).not.toContain("can’t be connected here yet");
    expect(page).not.toContain("Connect Google");
  });

  it("not configured: says so plainly, and who sets it up", () => {
    h.state.providers = answer([], { configured: false });
    const html = render();
    expect(html).toContain('data-provider-connect="no_broker"');
    const page = text(html);
    expect(page).toContain("Accounts can’t be connected here yet.");
    expect(page).toContain("Ask a pod admin to set it up.");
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
    expect(text(html)).toContain("Google can’t be connected on this pod yet.");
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
      "Add Google to the accounts this pod can connect, then come back."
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
    expect(page).toContain("expired or was turned off");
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

describe("GitHub: the verified code-host connection, never 'not offered'", () => {
  // The broker lists NO GitHub row (it does not offer it on purpose).
  beforeEach(() => {
    h.state.providers = answer([
      {
        id: "google",
        provider: "google",
        displayName: "Google",
        connected: false,
      },
    ]);
  });

  it.each(["github", "github-app"])(
    "%s, nothing connected: offers Connect GitHub",
    (provider) => {
      h.codeHost.connections = [];
      const html = render({ provider });
      expect(html).toContain('data-provider-connect="not_connected"');
      const page = text(html);
      expect(page).toContain("Connect GitHub");
      expect(page).not.toContain("Not offered");
      expect(page).not.toContain("can’t be connected on this pod yet");
    }
  );

  it("a verified installation listed reads connected", () => {
    h.codeHost.connections = [{ installationId: "42" }];
    const html = render({ provider: "github" });
    expect(html).toContain('data-provider-connect="connected"');
    expect(text(html)).toContain("Your GitHub account is connected.");
    // Disconnect lives on the account page on Sources: this links there.
    expect(html).toContain('href="/sources/code_host%3A42"');
    expect(text(html)).toContain("Manage your GitHub account");
  });

  it("a failed read is a failed read, not 'not offered' nor 'not connected'", () => {
    h.codeHost.failed = true;
    const html = render({ provider: "github" });
    expect(html).toContain('data-provider-connect="failed"');
    expect(text(html)).not.toContain("Not offered");
    expect(text(html)).not.toContain("Connect GitHub");
  });

  it("the press asks the pod for the authorize URL and goes there; no broker session", () => {
    h.codeHost.connections = [];
    h.codeHost.startAnswer = {
      authorizeUrl: "https://github.com/login/oauth/x",
    };
    render({ provider: "github" });
    const press = h.buttons.get("Connect GitHub");
    expect(press, "the Connect button was rendered").toBeTypeOf("function");
    const assign = vi.fn();
    vi.stubGlobal("window", {
      location: {
        assign,
        pathname: "/marketplace/capability/github",
        search: "?tab=connect",
      },
      open: vi.fn(),
    });
    press!();
    expect(h.codeHost.startCalls).toBe(1);
    // It names the page it was opened from, so the person comes back to it.
    expect(h.codeHost.startInput).toEqual({
      returnTo: "/marketplace/capability/github?tab=connect",
    });
    expect(assign).toHaveBeenCalledWith("https://github.com/login/oauth/x");
    expect(h.state.sessionCalls).toEqual([]);
  });

  it("another provider is untouched: google not in the rows is still 'not offered'", () => {
    h.state.providers = answer([]);
    expect(render({ provider: "google" })).toContain(
      'data-provider-connect="not_offered"'
    );
  });
});
