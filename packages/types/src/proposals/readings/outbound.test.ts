/**
 * The outbound readers: one per type of action on the outside world, each
 * drawn as what happens (plan 3.7). A message and a tool run read the pod's
 * `review.outbound`; with none they are no flow (never a guessed destination).
 */
import { describe, expect, it } from "vitest";
import {
  describeAutomationSendProposal,
  outboundFlowView,
  outboundTypeOf,
  reviewOutbound,
  type OutboundRow,
} from "./outbound.js";
import { readProposal } from "./index.js";

const OUTBOUND = {
  serviceId: "whatsapp",
  name: null,
  host: null,
  account: { label: "Antoine (+33 6 …)" },
  recipient: { name: "Léa Martin", ref: { kind: "entity", id: "p1" } },
};

const send = (over: Partial<OutboundRow> = {}, data: object = {}) => {
  const row: OutboundRow = {
    proposalType: "messaging.external.send",
    agentActorName: "Sales AI",
    data: {
      body: "Hi Léa, following our call, here is the pilot plan.",
      subject: "Pilot",
      provider: "whatsapp",
      channelId: "c1",
      ...data,
    },
    review: { outbound: OUTBOUND },
    ...over,
  };
  return outboundFlowView(row, row.data);
};

describe("a message sent outside", () => {
  it("reads from the agent, the whole message, to the recipient on the service as the account", () => {
    const flow = send();
    expect(flow?.type).toBe("message");
    expect(flow?.from).toEqual({ kind: "agent", name: "Sales AI" });
    expect(flow?.sends.text).toBe(
      "Hi Léa, following our call, here is the pilot plan."
    );
    expect(flow?.sends.subject).toBe("Pilot");
    expect(flow?.to.serviceId).toBe("whatsapp");
    expect(flow?.to.name).toBe("WhatsApp");
    expect(flow?.to.account).toEqual({ label: "Antoine (+33 6 …)" });
    expect(flow?.to.recipient).toEqual({
      name: "Léa Martin",
      ref: { kind: "entity", id: "p1" },
    });
    expect(flow?.sentence).toBe(
      "Sends this message to Léa Martin on WhatsApp."
    );
    expect(flow?.returns).toEqual({
      expect: "Returns the sent message",
      got: null,
    });
    expect(flow?.reversible).toBe(false);
  });

  it("an unknown recipient is not named: the sentence says only the service", () => {
    const flow = send({
      review: { outbound: { ...OUTBOUND, recipient: null } },
    });
    expect(flow?.to.recipient).toBeNull();
    expect(flow?.sentence).toBe("Sends this message on WhatsApp.");
  });

  it("once sent, what came back; held, said held", () => {
    expect(
      send(
        {},
        { sentResult: { sentAt: "2026-12-03T10:42:00Z", channelId: "c1" } }
      )?.returns.got
    ).toEqual({
      status: "sent",
      at: "2026-12-03T10:42:00Z",
      ref: { kind: "channel", id: "c1" },
    });
    expect(send({}, { held: { reason: "x" } })?.returns.got?.status).toBe(
      "held"
    );
  });

  it("no projection (a row by socket) or no text is no flow", () => {
    expect(send({ review: {} })).toBeNull();
    expect(send({}, { body: "  " })).toBeNull();
  });

  it("an unprojected service falls back to the stored provider, never a raw token", () => {
    const flow = send({
      review: { outbound: { ...OUTBOUND, serviceId: null } },
    });
    expect(flow?.to.serviceId).toBe("whatsapp");
    expect(flow?.to.name).toBe("WhatsApp");
  });
});

describe("a tool run", () => {
  const run = (outbound: object | undefined) => {
    const row: OutboundRow = {
      proposalType: "capability.run",
      agentActorName: "Ops AI",
      data: { verbId: "hcloud_create_server", parameters: { name: "web-1" } },
      review: {
        toolRun: {
          action: "Create server",
          tool: "Hetzner cloud",
          parameters: [
            { key: "name", label: "Name", value: "web-1" },
            { key: "apiToken", label: "Api token", secret: true },
          ],
        },
        ...(outbound ? { outbound } : {}),
      },
    };
    return outboundFlowView(row, row.data);
  };

  it("sends its arguments, a secret without its value, to the tool's service", () => {
    const flow = run({
      serviceId: "hetzner",
      name: "Hetzner cloud",
      host: "api.hetzner.cloud",
      account: { label: null },
      recipient: null,
    });
    expect(flow?.type).toBe("toolRun");
    expect(flow?.to.name).toBe("Hetzner");
    expect(flow?.to.host).toBe("api.hetzner.cloud");
    expect(flow?.to.account).toEqual({ label: null });
    expect(flow?.sends.parameters?.map((p) => p.key)).toEqual([
      "name",
      "apiToken",
    ]);
    expect(flow?.sends.parameters?.[1]).not.toHaveProperty("value");
    expect(flow?.sentence).toBe("Create server on Hetzner.");
    expect(flow?.returns.expect).toBe("Returns what Hetzner answers");
  });

  it("a destination with no known service keeps the tool's own name", () => {
    const flow = run({
      serviceId: null,
      name: "Acme billing",
      host: null,
      account: null,
      recipient: null,
    });
    expect(flow?.to.serviceId).toBeNull();
    expect(flow?.to.name).toBe("Acme billing");
  });

  it("no projection is no flow", () => {
    expect(run(undefined)).toBeNull();
  });
});

describe("a webhook a host is wired to", () => {
  it("the pod hands the host an address and a secret; events come back", () => {
    const data = {
      preview: {
        source: { name: "site-deploys" },
        host: { kind: "vercel", projectName: "landing" },
      },
    };
    const flow = outboundFlowView(
      { proposalType: "inbound_source.connect", data },
      data
    );
    expect(flow?.from).toEqual({ kind: "pod", name: null });
    expect(flow?.to).toMatchObject({
      serviceId: "vercel",
      name: "Vercel",
      place: "landing",
    });
    expect(flow?.sentence).toContain("“site-deploys”");
    expect(flow?.returns.expect).toBe(
      "Events from Vercel arrive in “site-deploys”"
    );
  });

  it("a GitHub organization is its place", () => {
    const data = {
      preview: {
        source: { name: "commits" },
        host: { kind: "github", org: "Synap-core" },
      },
    };
    expect(
      outboundFlowView({ proposalType: "inbound_source.connect", data }, data)
        ?.to
    ).toMatchObject({ serviceId: "github", place: "Synap-core" });
  });
});

describe("a deploy", () => {
  it("ships a commit of a repo to its target; an unknown target keeps its own name", () => {
    const data = {
      repo: "Synap-core/backend",
      branch: "main",
      commitSha: "0123456789abcdef",
      targetHost: "pod-prod (eve)",
    };
    const flow = outboundFlowView(
      { proposalType: "dev.deploy_approval", agentActorName: "Dev AI", data },
      data
    );
    expect(flow?.type).toBe("deploy");
    expect(flow?.sends.lines).toEqual([
      "Synap-core/backend",
      "main",
      "01234567",
    ]);
    expect(flow?.sentence).toBe(
      "Ship 01234567 from Synap-core/backend main to pod-prod."
    );
    expect(flow?.to.serviceId).toBeNull();
    expect(flow?.to.name).toBe("pod-prod");
  });

  it("a target on a known host is that service", () => {
    const data = {
      repo: "Synap-core/site",
      branch: "main",
      commitSha: "0123456789abcdef",
      targetHost: "https://site.vercel.app",
    };
    const flow = outboundFlowView(
      { proposalType: "dev.deploy_approval", data },
      data
    );
    expect(flow?.to.serviceId).toBe("vercel");
  });
});

describe("the reading", () => {
  it("a message sent outside reads as a flow through readProposal", () => {
    const r = readProposal({
      targetType: "messaging",
      proposalType: "messaging.external.send",
      data: { body: "Hello", provider: "whatsapp" },
      review: { outbound: OUTBOUND },
    });
    expect(r.body.kind).toBe("outbound");
  });

  it("only the five types take a reader", () => {
    expect(outboundTypeOf("messaging.external.send")).toBe("message");
    expect(outboundTypeOf("capability.run")).toBe("toolRun");
    expect(outboundTypeOf("inbound_source.connect")).toBe("webhook");
    expect(outboundTypeOf("dev.deploy_approval")).toBe("deploy");
    expect(outboundTypeOf("automation.send")).toBe("automationSend");
    expect(outboundTypeOf("update")).toBeNull();
  });

  it("a malformed projection keeps only what it can read", () => {
    expect(reviewOutbound({ outbound: "x" })).toBeNull();
    expect(
      reviewOutbound({
        outbound: {
          serviceId: 3,
          account: "a",
          recipient: { name: "", ref: { kind: "x", id: "1" } },
        },
      })
    ).toEqual({
      serviceId: null,
      name: null,
      host: null,
      account: null,
      recipient: null,
    });
  });
});

describe("a send an automation that asks first planned", () => {
  const request = {
    kind: "http",
    step: "webhook",
    method: "POST",
    url: "https://hooks.example.com/in/orders?api_key=literal-key#frag",
    headers: {
      "Content-Type": "application/json",
      Authorization: "vault://secret-1",
      "X-Static-Token": "literal-token-value",
    },
    authoredHeaders: {},
    body: JSON.stringify({ order: 42, note: "x".repeat(400) }),
    automationId: "a1",
    runWorkspaceId: "ws1",
  };
  const row = (data: object): OutboundRow => ({
    proposalType: "automation.send",
    agentActorName: null,
    data,
  });

  it("a request says method, host and path, a cut body and header names, never a header value or the query", () => {
    const flow = outboundFlowView(row(request), request);
    expect(flow?.type).toBe("automationSend");
    expect(flow?.sentence).toBe(
      "Sends a POST request to hooks.example.com, once."
    );
    expect(flow?.to.host).toBe("hooks.example.com");
    expect(flow?.sends.lines).toEqual([
      "POST hooks.example.com/in/orders",
      "Headers: Content-Type, Authorization, X-Static-Token",
      "Uses one of your saved secrets (not shown here)",
    ]);
    expect(flow?.sends.text?.length).toBe(281);
    expect(flow?.sends.text?.endsWith("…")).toBe(true);
    const shown = JSON.stringify(flow);
    expect(shown).not.toContain("vault://secret-1");
    expect(shown).not.toContain("literal-token-value");
    expect(shown).not.toContain("literal-key");
    expect(flow?.reversible).toBe(false);
  });

  it("a post says where and shows its text whole", () => {
    const post = {
      kind: "channel_post",
      destination: { kind: "proactive" },
      content: "The weekly digest is ready.",
      metadata: {},
      automationId: "a1",
      runWorkspaceId: null,
    };
    const flow = outboundFlowView(row(post), post);
    expect(flow?.sentence).toBe("Posts this message in your feed, once.");
    expect(flow?.sends.text).toBe("The weekly digest is ready.");
  });

  it("its heading names what leaves and where", () => {
    expect(
      describeAutomationSendProposal({
        proposalType: "automation.send",
        data: request,
      })?.title
    ).toBe("Send a POST request to hooks.example.com");
    expect(
      readProposal({
        targetType: "webhook",
        proposalType: "automation.send",
        data: { data: request },
        request: { data: request },
      }).heading.title
    ).toBe("Send a POST request to hooks.example.com");
  });
});
