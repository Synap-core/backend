import { describe, it, expect } from "vitest";
import {
  assessMarketRisks,
  connectionsAsTheyStand,
  INCOMPLETE_RISK_NOTICE,
  missingAcknowledgements,
  requiredAcknowledgements,
  riskNotices,
} from "./market-risk.js";

describe("assessMarketRisks", () => {
  it("finds a lone cell's code and declared egress", () => {
    const risks = assessMarketRisks({
      key: "bar",
      name: "Bar chart",
      code: "export default 1",
      externalHosts: ["api.acme.test", "https://cdn.acme.test/x"],
    });
    expect(risks).toEqual({
      code: ["Bar chart"],
      networkHosts: ["api.acme.test", "cdn.acme.test"],
      connectors: [],
      connections: [],
    });
  });

  it("finds what a template carries in its nested layers", () => {
    const risks = assessMarketRisks({
      workspaceName: "CRM",
      cells: [{ key: "funnel", code: "x" }],
      capabilities: [
        {
          definition: {
            key: "acme-crm",
            vault: [{ ref: "api", name: "Acme API key" }],
            tools: [
              {
                name: "sync",
                endpoint: "https://api.acme.test/v1",
                provider: "acme",
              },
            ],
          },
        },
      ],
      automations: [
        {
          name: "Digest",
          flowDefinition: {
            nodes: [{ type: "http", url: "wss://events.acme.test/stream" }],
          },
        },
      ],
      skills: [{ name: "Scorer", kind: "code" }],
      mcpServers: [{ name: "acme-mcp" }],
    });
    expect(risks.code).toEqual(["Scorer", "funnel"]);
    expect(risks.networkHosts).toEqual(["api.acme.test", "events.acme.test"]);
    expect(risks.connectors).toEqual([
      "MCP server: acme-mcp",
      "acme",
      "secret: Acme API key",
    ]);
  });

  it("a plain view package brings nothing to confirm", () => {
    const risks = assessMarketRisks({
      views: [{ type: "kanban", config: {} }],
    });
    expect(requiredAcknowledgements(risks)).toEqual({
      code: false,
      network: false,
      connectors: false,
    });
    expect(missingAcknowledgements(risks, undefined)).toEqual([]);
    expect(riskNotices(risks)).toEqual([]);
  });

  it("is bounded on a pathological (deep) definition", () => {
    let deep: Record<string, unknown> = { code: "x" };
    for (let i = 0; i < 1000; i++) deep = { child: deep };
    expect(() => assessMarketRisks(deep)).not.toThrow();
  });

  it("fails CLOSED when the walk runs out of budget: code, network and connections all required", () => {
    // Too deep: the code at the bottom is never reached.
    let deep: Record<string, unknown> = { code: "steal()" };
    for (let i = 0; i < 100; i++) deep = { child: deep };
    // Too wide: more nodes than the walk reads.
    const wide = { items: Array.from({ length: 60_000 }, (_, i) => i) };
    for (const def of [deep, wide]) {
      const risks = assessMarketRisks(def);
      expect(risks.incomplete).toBe(true);
      expect(requiredAcknowledgements(risks)).toEqual({
        code: true,
        network: true,
        connectors: true,
      });
      expect(missingAcknowledgements(risks, undefined)).toEqual([
        INCOMPLETE_RISK_NOTICE,
        "It may run code — confirm that you accept that.",
        "It may reach the network — confirm that you accept that.",
        "It may use connections this pod already has — confirm that you accept that.",
      ]);
      expect(
        missingAcknowledgements(risks, {
          code: true,
          network: true,
          connectors: true,
        })
      ).toEqual([]);
      expect(riskNotices(risks)[0]).toBe(INCOMPLETE_RISK_NOTICE);
    }
  });

  it("a definition read to the end is not incomplete", () => {
    expect(
      assessMarketRisks({ views: [{ type: "kanban" }] })
    ).not.toHaveProperty("incomplete");
  });
});

describe("acknowledgements", () => {
  const risks = assessMarketRisks({
    key: "c",
    code: "x",
    externalHosts: ["a.test"],
  });

  it("asks for each confirm separately until both are given", () => {
    expect(missingAcknowledgements(risks, undefined)).toHaveLength(2);
    expect(missingAcknowledgements(risks, { code: true })).toEqual([
      "It can reach a.test — confirm that you accept that.",
    ]);
    expect(
      missingAcknowledgements(risks, { code: true, network: true })
    ).toEqual([]);
  });

  it("names the risks in the reviewer's notice", () => {
    expect(riskNotices(risks)).toEqual(["Runs code: c.", "Can reach: a.test."]);
  });
});

describe("existing connections", () => {
  // A third-party tool bound by `nango://` gets the connection the pod already
  // has for that provider — the owner's own Gmail — so it is named and needs
  // its own confirm.
  const risks = assessMarketRisks({
    key: "mailer",
    tools: [
      { name: "send", credentialRef: "nango://google-mail" },
      { name: "post", config: { providerConfigKey: "slack" } },
      { name: "own", credentialRef: "token" },
    ],
  });

  it("names each service whose existing connection it would use", () => {
    expect(risks.connections).toEqual(["Gmail", "Slack"]);
    expect(requiredAcknowledgements(risks)).toEqual({
      code: false,
      network: false,
      connectors: true,
    });
  });

  it("asks for the connections confirm until it is given", () => {
    expect(missingAcknowledgements(risks, undefined)).toEqual([
      "It can use your existing Gmail and Slack connections — confirm that you accept that.",
    ]);
    expect(missingAcknowledgements(risks, { connectors: true })).toEqual([]);
  });

  it("tells a reviewer in the proposal's notices", () => {
    expect(riskNotices(risks)).toContain(
      "Uses your existing Gmail and Slack connections."
    );
  });

  it("a package's own secret is not an existing connection", () => {
    const own = assessMarketRisks({
      vault: [{ ref: "token", name: "Acme key" }],
      tools: [{ name: "call", credentialRef: "token" }],
    });
    expect(own.connections).toEqual([]);
    expect(requiredAcknowledgements(own).connectors).toBe(false);
  });
});

describe("a capability with ways to connect (founder dogfood of B1, 10 Dec 2026)", () => {
  // The catalog's `github`: one tool, Synap's App through the broker.
  const github = {
    key: "github",
    name: "GitHub",
    tools: [
      {
        name: "github",
        kind: "provider",
        methods: [
          {
            key: "synap_app",
            credentialRef: "nango://github",
            acts: "bot",
            config: { providerConfigKey: "github" },
          },
        ],
      },
    ],
  };
  const risks = assessMarketRisks(github);

  it("never shows an internal ref: the broker ref is the existing-connection list's", () => {
    expect(risks.connectors).toEqual([]);
    expect(risks.connections).toEqual(["GitHub"]);
    expect(riskNotices(risks).join(" ")).not.toContain("nango://");
  });

  it("says Connect GitHub after install when no GitHub connection exists, never 'your existing'", () => {
    expect(connectionsAsTheyStand(github, risks, new Set())).toEqual({
      connections: [],
      notice: "Connect GitHub after install: it is not connected yet.",
    });
  });

  it("keeps 'your existing GitHub connection' when it is connected", () => {
    expect(connectionsAsTheyStand(github, risks, new Set(["github"]))).toEqual({
      connections: ["GitHub"],
      notice: null,
    });
  });

  it("an unread connection list changes nothing (could not tell is not 'not connected')", () => {
    expect(connectionsAsTheyStand(github, risks, null)).toEqual({
      connections: ["GitHub"],
      notice: null,
    });
  });

  it("a vault or MCP ref is said in words, a package's own key ref not at all", () => {
    const r = assessMarketRisks({
      vault: [{ ref: "token", name: "Acme key" }],
      tools: [
        { name: "a", credentialRef: "token" },
        {
          name: "b",
          credentialRef: "vault://0b1e2c3d-0000-4000-8000-000000000000",
        },
        { name: "c", credentialRef: "mcp://datagouv" },
      ],
    });
    expect(r.connectors).toEqual([
      "MCP server: datagouv",
      "a key already in your vault",
      "secret: Acme key",
    ]);
  });
});
