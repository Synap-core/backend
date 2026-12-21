/**
 * An action on the outside world reads as what will happen (founder, 29 Nov
 * 2026, plan 3.7; design fe9803a4 §6.6): who sends → what leaves → the
 * service's mark, the recipient and the account it goes out as, what comes
 * back, and whether it can be taken back.
 *
 * Driven through the REAL request page (`ProposalReview`, rendered with
 * react-dom/server like `proposal-review-v2.test.tsx`), from the wire shape
 * `proposals.get` returns: the payload the pod stored and the
 * `review.outbound` / `review.toolRun` it projected. Nothing is hand-built
 * between the row and the page, so a lost reading or a lost mount fails here.
 */
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/proposal",
  useRouter: () => ({ replace() {}, push() {} }),
}));

const { state, ids } = vi.hoisted(() => ({
  state: { proposal: null as unknown, error: null as unknown },
  ids: {
    PROPOSAL: "11111111-1111-4111-8111-111111111111",
    CHANNEL: "22222222-2222-4222-8222-222222222222",
    PERSON: "33333333-3333-4333-8333-333333333333",
    AGENT: "55555555-5555-4555-8555-555555555555",
    SKILL: "66666666-6666-4666-8666-666666666666",
    SESSION: "77777777-7777-4777-8777-777777777777",
  },
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  return { ...real, Button: (p: object) => createElement(real.Button, p) };
});

vi.mock("../../../lib/trpc", async () => {
  const idle = { useMutation: () => ({ mutate() {}, isPending: false }) };
  return {
    trpc: {
      presence: (
        await import("../../_lib/presence/__tests__/trpc-double")
      ).presenceTrpcDouble(),
      useUtils: () => ({ proposals: { get: { getData: () => undefined } } }),
      useQueries: () => [],
      proposals: {
        get: {
          useQuery: () => ({
            data: state.error ? undefined : state.proposal,
            isLoading: false,
            isFetching: false,
            error: state.error,
            refetch() {},
          }),
        },
        source: { useQuery: () => ({ data: { targets: [] } }) },
        approve: {
          useMutation: () => ({
            mutate() {},
            mutateAsync: async () => undefined,
            isPending: false,
          }),
        },
        reject: idle,
        revise: idle,
        repair: idle,
        repairOptions: { useQuery: () => ({ data: undefined }) },
        // What work can start once it applied: none here.
        offers: {
          useQuery: () => ({
            data: undefined,
            isLoading: false,
            error: null,
            refetch() {},
          }),
        },
        // The confirm sheet's read; never enabled off the sheet.
        sheetTarget: {
          useQuery: () => ({ data: undefined, isError: false }),
        },
        approvalProgress: {
          useQuery: () => ({
            data: null,
            isError: false,
            isFetching: false,
            refetch() {},
          }),
        },
      },
      profiles: { get: { useQuery: () => ({ data: undefined }) } },
      entities: { get: { useQuery: () => ({ data: undefined }) } },
      documents: { get: { useQuery: () => ({ data: undefined }) } },
      signals: {
        needsYou: {
          useQuery: () => ({
            data: {
              rows: { needs_you: [] },
              context: { timelineItems: 0, sessions: {}, rows: {} },
            },
            isError: false,
            refetch() {},
          }),
        },
        list: {
          useQuery: () => ({ data: undefined, isLoading: true, error: null }),
        },
      },
      workspaces: { get: { useQuery: () => ({ data: undefined }) } },
      governanceRules: {
        actionModes: { useQuery: () => ({ data: undefined }) },
        create: idle,
        setActionMode: idle,
      },
    },
  };
});

import { ProposalReview } from "./ProposalReview";

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/** The flow's own section: where the account must be its label only. */
const flowOf = (html: string) => {
  const at = html.indexOf("data-outbound-flow");
  return at < 0 ? "" : html.slice(at, html.indexOf("</section>", at));
};

const render = () =>
  renderToStaticMarkup(
    <ProposalReview proposalId={ids.PROPOSAL} identity="Grace Hopper" details />
  );

/** The fields every row carries, as `proposals.get` returns them. */
function row(over: Record<string, unknown>) {
  return {
    id: ids.PROPOSAL,
    workspaceId: null,
    status: "pending",
    agentUserId: ids.AGENT,
    governanceReason: null,
    createdAt: new Date(Date.now() - 2 * 60_000),
    authorName: "Sales AI",
    agentActorName: "Sales AI",
    principal: { kind: "delegated", name: "Grace Hopper" },
    revertable: false,
    ...over,
  };
}

const BODY = "Hi Léa, following our call,\nhere is the pilot plan.";
const ACCOUNT_EXTERNAL_ID = "unipile-acc-7Hq2";

/** A message sent outside, as the pod files it (`external-dispatch.ts`). */
function messageSend(
  outbound: Record<string, unknown> | undefined,
  extra: Record<string, unknown> = {}
) {
  const data = {
    threadId: null,
    body: BODY,
    platform: "whatsapp",
    channelId: ids.CHANNEL,
    entityId: ids.PERSON,
    provider: "whatsapp",
    accountId: ACCOUNT_EXTERNAL_ID,
    summary: "Send a Whatsapp message to Léa Martin",
    ...extra,
  };
  return row({
    targetType: "messaging",
    targetId: ids.CHANNEL,
    targetName: "Léa Martin",
    proposalType: "messaging.external.send",
    data,
    request: {
      targetType: "messaging",
      targetId: ids.CHANNEL,
      proposalType: "messaging.external.send",
      data,
    },
    review: {
      changes: [
        { path: "body", label: "Body", operation: "update", after: BODY },
      ],
      ...(outbound ? { outbound } : {}),
    },
  });
}

const TO_LEA = {
  serviceId: "whatsapp",
  name: "WhatsApp",
  host: null,
  account: { label: "Antoine (+33 6 12)" },
  recipient: { name: "Léa Martin", ref: { kind: "entity", id: ids.PERSON } },
};

beforeEach(() => {
  state.proposal = null;
  state.error = null;
});

describe("a message sent outside", () => {
  it("is drawn as a flow: the AI, the whole message, WhatsApp's mark, Léa, the account", () => {
    state.proposal = messageSend(TO_LEA);
    const html = render();
    const page = text(html);
    expect(html).toContain('data-outbound-flow="message"');
    expect(page).toContain("Sends this message to Léa Martin on WhatsApp.");
    expect(html).toContain('data-outbound-from="agent"');
    expect(html).toContain('data-service-mark="whatsapp"');
    expect(html).toContain(`href="/open/entity/${ids.PERSON}"`);
    expect(page).toContain("as Antoine (+33 6 12)");
    // The text whole, as it will leave.
    expect(html).toMatch(
      /data-outbound-text[^>]*>[\s\S]*here is the pilot plan\./
    );
    expect(page).toContain("Returns the sent message");
    expect(page).toContain("Can’t be unsent once approved.");
    // Never the provider's account id, never the generic field card.
    expect(flowOf(html)).toContain("Antoine (+33 6 12)");
    expect(flowOf(html)).not.toContain(ACCOUNT_EXTERNAL_ID);
    expect(html).not.toContain("data-proposed-record");
  });

  it("once sent: what came back, a door to the conversation, no warning left", () => {
    state.proposal = messageSend(TO_LEA, {
      sentResult: {
        sentAt: new Date(Date.now() - 60_000).toISOString(),
        channelId: ids.CHANNEL,
      },
    });
    state.proposal = { ...(state.proposal as object), status: "approved" };
    const html = render();
    const page = text(html);
    expect(html).toContain('data-outbound-returns="sent"');
    expect(page).toContain("Open the conversation");
    expect(html).toContain(`href="/open/channel/${ids.CHANNEL}"`);
    expect(page).not.toContain("Can’t be unsent");
  });

  it("an account outside the viewer's floor is not named, never guessed", () => {
    state.proposal = messageSend({ ...TO_LEA, account: null, recipient: null });
    const html = render();
    const page = text(html);
    expect(html).toContain('data-outbound-flow="message"');
    expect(page).toContain("Sends this message on WhatsApp.");
    expect(html).not.toContain("data-outbound-account");
    expect(html).not.toContain("data-outbound-recipient");
  });

  it("a service the registry does not know draws the neutral mark and its own name", () => {
    state.proposal = messageSend(
      {
        ...TO_LEA,
        serviceId: null,
        name: "Acme Chat",
      },
      { provider: "acme-chat", platform: "acme-chat" }
    );
    const html = render();
    expect(html).toContain('data-service-mark="generic"');
    expect(text(html)).toContain("Acme Chat");
  });
});

describe("a tool run", () => {
  it("draws the flow to the tool's service above its arguments, a secret without its value", () => {
    const data = {
      verbId: "hcloud_create_server",
      skillId: ids.SKILL,
      parameters: { name: "sillage", apiToken: "tok_live_123" },
    };
    state.proposal = row({
      targetType: "capability",
      targetId: ids.SKILL,
      proposalType: "capability.run",
      data,
      request: {
        targetType: "capability",
        targetId: ids.SKILL,
        changeType: "run",
        proposalType: "capability.run",
      },
      review: {
        changes: [],
        toolRun: {
          action: "Create server",
          tool: "Hetzner cloud",
          parameters: [
            { key: "name", label: "Name", value: "sillage" },
            { key: "apiToken", label: "Api token", secret: true },
          ],
        },
        outbound: {
          serviceId: "hetzner",
          name: "Hetzner",
          host: "api.hetzner.cloud",
          account: { label: null },
          recipient: null,
        },
      },
    });
    const html = render();
    const page = text(html);
    expect(html).toContain('data-outbound-flow="toolRun"');
    expect(html).toContain('data-service-mark="hetzner"');
    expect(page).toContain("Create server on Hetzner.");
    expect(page).toContain("through your connection");
    expect(page).toContain("api.hetzner.cloud");
    // The arguments stay where they can be edited, under the flow.
    expect(html.indexOf("data-outbound-flow")).toBeLessThan(
      html.indexOf("data-tool-run=")
    );
    expect(page).not.toContain("tok_live_123");
  });
});

describe("a webhook a host is wired to", () => {
  it("your Synap hands Vercel an address and a secret; its events come back", () => {
    const data = {
      preview: {
        source: { name: "site-deploys" },
        host: { kind: "vercel", projectName: "landing" },
      },
    };
    state.proposal = row({
      agentActorName: null,
      authorName: "Grace Hopper",
      targetType: "webhook",
      targetId: "src-1",
      proposalType: "inbound_source.connect",
      data,
      request: { targetType: "webhook", data },
      review: { changes: [] },
    });
    const html = render();
    const page = text(html);
    expect(html).toContain('data-outbound-flow="webhook"');
    expect(html).toContain('data-outbound-from="pod"');
    expect(html).toContain('data-service-mark="vercel"');
    expect(page).toContain("landing");
    expect(page).toContain("An address and a secret");
    expect(page).toContain("Events from Vercel arrive in “site-deploys”");
  });
});

describe("a deploy", () => {
  it("ships repo, branch and commit to a target the registry does not know: the neutral mark", () => {
    const data = {
      repo: "Synap-core/backend",
      branch: "main",
      commitSha: "0123456789abcdef",
      targetHost: "pod-prod (eve)",
    };
    state.proposal = row({
      targetType: "focus_session",
      targetId: ids.SESSION,
      proposalType: "dev.deploy_approval",
      data,
      request: { targetType: "focus_session", data },
      review: { changes: [] },
    });
    const html = render();
    const page = text(html);
    expect(html).toContain('data-outbound-flow="deploy"');
    expect(html).toContain('data-service-mark="generic"');
    expect(html).toContain("data-outbound-lines");
    expect(page).toContain("Synap-core/backend");
    expect(page).toContain("01234567");
    // The target keeps its own name beside the neutral mark.
    expect(html).toMatch(/data-outbound-to[\s\S]*pod-prod/);
  });
});

describe("a failed read", () => {
  it("says it could not load and offers Try again: never a flow to nowhere", () => {
    state.proposal = messageSend(TO_LEA);
    state.error = { data: { code: "INTERNAL_SERVER_ERROR" } };
    const html = render();
    const page = text(html);
    expect(page).toContain("This request couldn’t be loaded");
    expect(page).toContain("Try again");
    expect(html).not.toContain("data-outbound-flow");
  });

  it("a message whose destination the pod did not project keeps the plain reading", () => {
    // A row arriving with no `review.outbound` (an older pod): no guessed
    // destination, the stored text still shown by the generic card.
    state.proposal = messageSend(undefined);
    const html = render();
    expect(html).not.toContain("data-outbound-flow");
    expect(text(html)).toContain("here is the pilot plan.");
  });
});
