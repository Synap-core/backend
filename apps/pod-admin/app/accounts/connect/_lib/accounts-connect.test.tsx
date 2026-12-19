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
  const { connectorsTrpcDouble } = await import(
    "../../../_lib/connect/__tests__/trpc-double"
  );
  return {
    trpc: {
      useUtils: () => ({}),
      connectors: connectorsTrpcDouble(() => h.state),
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
  ask: ASK,
  proposalId: null,
  returnTo: "/chat/1",
  ...over,
});

const providers = (connected: boolean) => ({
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
      ...(connected ? { connectionId: "c1" } : {}),
    },
  ],
});

const render = (p: LandingParams) =>
  renderToStaticMarkup(<AccountsConnect params={p} />);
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

  it("connected: says Synap AI can use it, and Back returns where the ask came from", () => {
    h.state.providers = providers(true);
    const html = render(params());
    expect(landing(html)).toBe("connected");
    expect(text(html)).toContain(
      `${GMAIL} is connected. Synap AI can use it now.`
    );
    const back = h.buttons.get("Back to Synap AI");
    expect(back, "Back is drawn").toBeTypeOf("function");
    back!();
    expect(h.pushed).toEqual(["/chat/1"]);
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

  it("a declined install offers nothing to connect", () => {
    h.state.providers = providers(false);
    h.proposal = { status: "rejected" };
    const html = render(params({ proposalId: PROPOSAL }));
    expect(landing(html)).toBe("install_declined");
    expect(h.buttons.has(`Connect ${GMAIL}`)).toBe(false);
  });
});
