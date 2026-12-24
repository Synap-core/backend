/**
 * The Accounts landing, drawn (`AccountsConnect`) against a `connectors`
 * double: each state lands (connected → Back; not connected → the shared
 * connect section; an install still to decide → its review inline, no
 * Connect; declined → nothing to connect), and the ask is resolved on return:
 * Connect starts the sign-in with `answerFor`, so the POD answers Synap AI's
 * question when the account appears, and Back goes to `return`.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveServiceName } from "@synap-core/types/service-marks";
import type { ConnectorsDoubleState } from "../../../_lib/connect/__tests__/trpc-double";

const h = vi.hoisted(() => ({
  state: null as unknown as ConnectorsDoubleState,
  proposal: null as null | { status: string },
  buttons: new Map<string, () => void>(),
  pushed: [] as string[],
}));

vi.mock("../../../../lib/trpc", async () => {
  const { connectorsTrpcDouble, codeHostTrpcDouble, codeHostDoubleState } =
    await import("../../../_lib/connect/__tests__/trpc-double");
  return {
    trpc: {
      useUtils: () => ({}),
      connectors: connectorsTrpcDouble(() => h.state),
      preferences: codeHostTrpcDouble(codeHostDoubleState()),
      proposals: {
        get: {
          useQuery: () => ({
            data: h.proposal ?? undefined,
            error: null,
            isLoading: false,
          }),
        },
      },
    },
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: (p: string) => h.pushed.push(p), replace() {} }),
}));

vi.mock("../../../proposal/[id]/ProposalReviewCard", () => ({
  reviewStatus: (p: { status: string }) => p.status,
  useProposalReview: () => ({
    query: { data: h.proposal, isLoading: false, error: null },
    sourceExits: [],
    sourceState: { settled: true, failed: false, retry() {} },
    workspaceName: null,
  }),
  ProposalReviewBody: () => createElement("div", { "data-review-body": "" }),
}));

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

import { connectorsDoubleState } from "../../../_lib/connect/__tests__/trpc-double";
import { AccountsConnect } from "./accounts-connect";
import type { LandingParams } from "./landing-model";

const GMAIL = resolveServiceName("google-mail");
const ASK = {
  sessionId: "6f1c2a3b-0000-4000-8000-000000000001",
  expectedLabel: "Gmail account",
  askFingerprint: "fp1",
};
const PROPOSAL = "6f1c2a3b-0000-4000-8000-000000000002";

const params = (over: Partial<LandingParams> = {}): LandingParams => ({
  service: "google-mail",
  askId: ASK.sessionId,
  ask: ASK,
  proposalId: null,
  returnTo: null,
  ...over,
});
/** Opened from Accounts: no ask. */
const fromAccounts = (over: Partial<LandingParams> = {}) =>
  params({ askId: null, ask: null, returnTo: "/accounts", ...over });

const providers = (
  connected: boolean,
  pendingInstall: { proposalIds: string[] } | null = null
) => ({
  configured: true,
  nangoStatus: "ok",
  tier: "local",
  connectorLimit: -1,
  providers: [
    {
      id: "google-mail",
      provider: "google-mail",
      displayName: "Gmail",
      connected,
      ...(connected || pendingInstall ? { connectionId: "c1" } : {}),
      pendingInstall,
    },
  ],
});

const render = (p: LandingParams, viewerIsPodAdmin = true) =>
  renderToStaticMarkup(
    <AccountsConnect params={p} viewerIsPodAdmin={viewerIsPodAdmin} />
  );
const title = (html: string) =>
  text(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? "").trim();
const landing = (html: string) =>
  /data-accounts-landing="([a-z_]+)"/.exec(html)?.[1];
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");

beforeEach(() => {
  h.state = connectorsDoubleState();
  h.proposal = null;
  h.buttons.clear();
  h.pushed.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe("the Accounts landing, per state", () => {
  it("no service named: says the link is broken and opens Accounts", () => {
    const html = render(params({ service: null }));
    expect(landing(html)).toBe("no_service");
    h.buttons.get("Open your accounts")!();
    expect(h.pushed).toEqual(["/accounts"]);
  });

  it("connected, from Synap AI's link (ask, no return): says to go back to Synap AI, no Back into a 404 (M2)", () => {
    h.state.providers = providers(true);
    const html = render(params());
    expect(landing(html)).toBe("connected");
    expect(text(html)).toContain(
      `${GMAIL} is connected. You can close this tab and go back to Synap AI.`
    );
    expect(h.buttons.has("Back to Synap AI")).toBe(false);
    expect(h.buttons.has("Back")).toBe(false);
    expect(html).not.toContain("data-disconnect-provider");
    // The title follows the state (S3).
    expect(title(html)).toBe(GMAIL);
  });

  it("connected, from Synap AI with a return this console serves: Back to Synap AI goes there", () => {
    h.state.providers = providers(true);
    const html = render(params({ returnTo: "/review" }));
    expect(text(html)).toContain(
      `${GMAIL} is connected. Go back to Synap AI to continue.`
    );
    h.buttons.get("Back to Synap AI")!();
    expect(h.pushed).toEqual(["/review"]);
  });

  it("connected, opened from Accounts: the account with Disconnect, and Back (M4)", () => {
    h.state.providers = providers(true);
    const html = render(fromAccounts());
    expect(landing(html)).toBe("connected");
    expect(html).toContain('data-disconnect-provider="google-mail"');
    expect(text(html)).toContain(`Your ${GMAIL} account is connected.`);
    expect(text(html)).not.toContain("go back to Synap AI");
    expect(h.buttons.has("Disconnect")).toBe(true);
    h.buttons.get("Back")!();
    expect(h.pushed).toEqual(["/accounts"]);
  });

  it("not connected: the shared connect section, and Connect answers the ask through the pod", () => {
    h.state.providers = providers(false);
    const html = render(params());
    expect(landing(html)).toBe("connect");
    expect(html).toContain('data-provider-connect="not_connected"');
    const connect = h.buttons.get(`Connect ${GMAIL}`);
    expect(connect, "Connect is drawn").toBeTypeOf("function");
    vi.stubGlobal("window", { open: vi.fn(() => null) });
    connect!();
    expect(h.state.sessionCalls).toEqual([
      { providerId: "google-mail", answerFor: ASK },
    ]);
  });

  it("signed in, its install waiting (the pod's row, no ?proposal=): that approval inline, never 'waiting' (M1)", () => {
    h.state.providers = providers(false, { proposalIds: [PROPOSAL] });
    h.proposal = { status: "pending" };
    const html = render(params());
    expect(landing(html)).toBe("needs_approval");
    expect(html).toContain("data-review-body");
    expect(html).not.toContain('href="/proposal/');
    expect(h.buttons.has(`Connect ${GMAIL}`)).toBe(false);
  });

  it("a member is not told to approve what only a pod admin can (S5)", () => {
    h.state.providers = providers(false, { proposalIds: [PROPOSAL] });
    h.proposal = { status: "pending" };
    const html = render(params(), false);
    expect(text(html)).toContain(
      `A pod admin has to OK adding ${GMAIL} first. You can connect it here once they do.`
    );
    expect(text(html)).not.toContain("Approve it below");
  });

  it("Synap AI's `gmail` reads the pod's `google-mail` row", () => {
    h.state.providers = providers(true);
    const html = render(fromAccounts({ service: "gmail" }));
    expect(landing(html)).toBe("connected");
  });

  it("an install still to decide: its review inline, and no Connect yet", () => {
    h.state.providers = providers(false);
    h.proposal = { status: "pending" };
    const html = render(params({ proposalId: PROPOSAL }));
    expect(landing(html)).toBe("needs_approval");
    expect(html).toContain("data-review-body");
    expect(text(html)).toContain(`Adding ${GMAIL} needs your OK first.`);
    expect(h.buttons.has(`Connect ${GMAIL}`)).toBe(false);
  });

  it("an approved install moves on to connecting the account", () => {
    h.state.providers = providers(false);
    h.proposal = { status: "approved" };
    const html = render(params({ proposalId: PROPOSAL }));
    expect(landing(html)).toBe("connect");
    expect(html).not.toContain("data-review-body");
  });

  it("a declined install offers nothing to connect, and a way on (S6)", () => {
    h.state.providers = providers(false);
    h.proposal = { status: "rejected" };
    const html = render(params({ proposalId: PROPOSAL }));
    expect(landing(html)).toBe("install_declined");
    expect(h.buttons.has(`Connect ${GMAIL}`)).toBe(false);
    expect(text(html)).toContain(
      "Ask Synap AI for another way, or ask a pod admin."
    );
    expect(text(html)).toContain(
      "You can close this tab and go back to Synap AI."
    );
  });

  it("not connected: Connect is the page's one primary, 44px like Back (S4), under no extra heading (S3)", () => {
    h.state.providers = providers(false);
    const html = render(params());
    const connect = /<button[^>]*data-connect-provider[^>]*>/.exec(html)?.[0];
    expect(connect).toContain("min-h-11");
    expect(html).not.toMatch(/<h2[^>]*>Account<\/h2>/);
  });
});
