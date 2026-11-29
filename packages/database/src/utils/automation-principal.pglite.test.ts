/**
 * `resolveAutomationPrincipal` — whose rights judge an automation run's
 * writes (0466, finding 97b7ecb9). Real Postgres (PGlite) for the one read it
 * makes (who the approver and the trigger's producer are).
 *
 * Every row below rules out a wrong rule: an approval by someone other than
 * the owner, an approver that is an agent, a hash of another flow, a snapshot
 * that differs from the walked flow, an agent asking for the run, the
 * automation's own agent or another agent producing the trigger — each keeps
 * the AGENT's rules; a person's event producing the trigger does not.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  automationDefinitionHash,
  resolveAutomationPrincipal,
  type AutomationPrincipalRow,
} from "./automation-principal.js";

const PERSON = "11111111-1111-4111-8111-111111111111";
const OTHER_PERSON = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";
const OTHER_AGENT = "44444444-4444-4444-8444-444444444444";
const WS = "55555555-5555-4555-8555-555555555555";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a drizzle handle over PGlite
let db: any;

const FLOW = {
  nodes: [
    { id: "t", type: "trigger", data: {} },
    {
      id: "move",
      type: "output",
      data: {
        outputType: "entity_update",
        config: { entityId: "e1", properties: { stage: "won" } },
      },
    },
  ],
  edges: [{ id: "e", source: "t", target: "move" }],
};
const EDITED = {
  ...FLOW,
  nodes: [
    FLOW.nodes[0],
    {
      ...FLOW.nodes[1],
      data: {
        outputType: "entity_update",
        config: { entityId: "e1", properties: { stage: "lost" } },
      },
    },
  ],
};

const approvedHash = automationDefinitionHash({
  flowDefinition: FLOW,
  triggerType: "manual",
  triggerConfig: {},
  workspaceId: WS,
});

function row(
  over: Partial<AutomationPrincipalRow> = {}
): AutomationPrincipalRow {
  return {
    createdBy: PERSON,
    agentUserId: AGENT,
    approvedByUserId: PERSON,
    approvedDefinitionHash: approvedHash,
    triggerType: "manual",
    triggerConfig: {},
    workspaceId: WS,
    ...over,
  };
}

const resolve = (
  automation: AutomationPrincipalRow,
  extra: Partial<Parameters<typeof resolveAutomationPrincipal>[1]> = {}
) =>
  resolveAutomationPrincipal(db, {
    automation,
    flowDefinition: FLOW,
    ...extra,
  });

beforeAll(async () => {
  const pg = new PGlite();
  await pg.exec(`
    CREATE TABLE users (id text PRIMARY KEY, user_type text NOT NULL DEFAULT 'human');
    INSERT INTO users (id, user_type) VALUES
      ('${PERSON}', 'human'), ('${OTHER_PERSON}', 'human'),
      ('${AGENT}', 'agent'), ('${OTHER_AGENT}', 'agent');
  `);
  db = drizzle(pg);
}, 60_000);

describe("resolveAutomationPrincipal", () => {
  it("the exact flow its owner approved runs on the owner's rights; the agent stays its author", async () => {
    expect(await resolve(row())).toEqual({
      ownerId: PERSON,
      governedAgentUserId: null,
      authorAgentUserId: AGENT,
      producerAgentUserId: null,
      basis: "owner-approved",
    });
  });

  it("the hash is order-insensitive: the same flow read back with other key order matches", async () => {
    const reordered = JSON.parse(
      JSON.stringify({ edges: FLOW.edges, nodes: FLOW.nodes })
    );
    expect((await resolve(row(), { flowDefinition: reordered })).basis).toBe(
      "owner-approved"
    );
  });

  it("a person's own automation is the person's, as before", async () => {
    const out = await resolve(
      row({
        agentUserId: null,
        approvedByUserId: null,
        approvedDefinitionHash: null,
      })
    );
    expect(out).toMatchObject({
      governedAgentUserId: null,
      authorAgentUserId: null,
      basis: "person",
    });
  });

  const agentCases: Array<
    [
      string,
      AutomationPrincipalRow,
      Partial<Parameters<typeof resolveAutomationPrincipal>[1]>,
      string,
    ]
  > = [
    [
      "never approved",
      row({ approvedByUserId: null, approvedDefinitionHash: null }),
      {},
      "not-approved",
    ],
    [
      "approved by another person",
      row({ approvedByUserId: OTHER_PERSON }),
      {},
      "approver-not-owner",
    ],
    // An owner id that is the agent itself (a legacy row) with the agent as
    // "approver": never a person's approval.
    [
      "approved by an agent",
      row({ createdBy: AGENT, approvedByUserId: AGENT }),
      {},
      "approver-not-a-person",
    ],
    [
      "edited since the approval",
      row(),
      { flowDefinition: EDITED },
      "changed-since-approval",
    ],
    [
      "its trigger config changed",
      row({ triggerConfig: { audience: "everyone" } }),
      {},
      "changed-since-approval",
    ],
    [
      "moved to another space",
      row({ workspaceId: OTHER_PERSON }),
      {},
      "changed-since-approval",
    ],
    [
      "a forged hash",
      row({ approvedDefinitionHash: "sha256:00" }),
      {},
      "changed-since-approval",
    ],
    [
      "its snapshot is another flow",
      row(),
      { snapshotFlowDefinition: EDITED },
      "changed-since-approval",
    ],
    [
      "an agent asked for the run",
      row(),
      { requestedByAgentUserId: OTHER_AGENT },
      "agent-requested",
    ],
    [
      "its own agent produced the trigger",
      row(),
      { chainProducerAgentUserId: AGENT },
      "agent-produced",
    ],
    [
      "another agent produced the trigger",
      row(),
      { chainProducerAgentUserId: OTHER_AGENT },
      "agent-produced",
    ],
  ];
  for (const [name, automation, extra, reason] of agentCases) {
    it(`stays under the agent's rules when ${name}`, async () => {
      const out = await resolve(automation, extra);
      expect(out).toMatchObject({
        governedAgentUserId: AGENT,
        authorAgentUserId: AGENT,
        basis: "agent",
        reason,
      });
    });
  }

  it("a person's event producing the trigger keeps the owner's rights (that person is still checked as the producer)", async () => {
    const out = await resolve(row(), {
      chainProducerAgentUserId: OTHER_PERSON,
    });
    expect(out).toMatchObject({
      basis: "owner-approved",
      governedAgentUserId: null,
      producerAgentUserId: OTHER_PERSON,
    });
  });

  it("a flow with an own `__proto__` key never hashes like one without it (security review D)", () => {
    // JSON.parse (and a jsonb read) makes `__proto__` an own data key.
    const plain = JSON.parse('{"data":{"x":1}}');
    const smuggled = JSON.parse('{"data":{"x":1,"__proto__":{"evil":true}}}');
    const hashOf = (flowDefinition: unknown) =>
      automationDefinitionHash({
        flowDefinition,
        triggerType: "manual",
        triggerConfig: {},
        workspaceId: WS,
      });
    expect(hashOf(smuggled)).not.toBe(hashOf(plain));
  });

  it("a failed read throws, never folds into the owner", async () => {
    const broken = {
      select: () => ({
        from: () => ({
          where: async () => {
            throw new Error("db down");
          },
        }),
      }),
    };
    await expect(
      resolveAutomationPrincipal(broken, {
        automation: row(),
        flowDefinition: FLOW,
      })
    ).rejects.toThrow("db down");
  });
});
