/**
 * A run fired DIRECTLY by the webhook its automation is bound to runs its
 * steps; every other run an inbound webhook leads to holds them, and says so
 * on its run row.
 *
 * Real, on PGlite: the event a stored delivery becomes
 * (`inboundDeliverySideEffect`), the trigger matcher, the run-creation door
 * and the starter, then `handleAutomationExecute` on the very job they queued.
 * The `record_observation` step is real too, up to its door. Stubbed: the
 * other output steps (recorded: WHICH ran is the proof), sessions and
 * narration.
 *
 * NOT covered: what a stubbed step writes and how governance judges it (their
 * own suites), and the event the first run's record emits. The second run is
 * fired with the cause built from the chain that step was handed.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    jobs: [] as Array<Record<string, unknown>>,
    ran: [] as Array<{ step: string; chain: Record<string, unknown> }>,
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema }),
    openRunSession: async () => ({ sessionId: "session-1", reused: false }),
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({
    send: async (queue: string, data: Record<string, unknown>) => {
      if (queue === "automation-execute") h.jobs.push(data);
      return "job";
    },
  }),
  dispatchOwed: async () => 0,
}));
vi.mock("../../utils/post-run-summary.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  postRunSummary: async () => undefined,
  resolveRunChannel: async () => null,
}));
vi.mock("../../utils/session-close.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  closeSessionViaDoor: async () => null,
}));
vi.mock("../steps/output.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../steps/output.js")>();
  return {
    ...actual,
    executeOutputStep: async (
      ...args: Parameters<typeof actual.executeOutputStep>
    ) => {
      const [data, , , chain] = args;
      h.ran.push({ step: data.outputType, chain: { ...chain } });
      return data.outputType === "record_observation"
        ? actual.executeOutputStep(...args)
        : { status: "ok" };
    },
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import * as schema from "@synap/database/schema";
import { getBoss, inboundDeliverySideEffect } from "@synap/events";
import { causeOfAutomationChain } from "@synap-core/types/lifecycle";
import { handleAutomationTriggerMatch } from "../automation-trigger-matcher.js";
import { handleAutomationExecute } from "../automation-executor.js";
import { fireAutomationRun } from "../../utils/automation-fire.js";
import {
  registerObservationDoor,
  type AutomationObservation,
} from "../../utils/observation-door.js";

const OWNER = randomUUID();
const SPACE = randomUUID();
const SOURCE = randomUUID();
const OTHER_SOURCE = randomUUID();
const WRITES = ["entity_create", "facet_attach", "notification"];

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const recorded: AutomationObservation[] = [];

/** A contact form's flow: note the fact, make the lead, give it a role, tell. */
const CONTACT_FORM = {
  nodes: [
    { id: "t", type: "trigger", data: {} },
    {
      id: "fact",
      type: "output",
      data: {
        outputType: "record_observation",
        config: { type: "dev.form_sent", subjectId: "form-1" },
      },
    },
    ...WRITES.map((outputType) => ({
      id: outputType,
      type: "output",
      data: { outputType, config: {} },
    })),
  ],
  edges: ["fact", ...WRITES].map((target, i, all) => ({
    id: `e${i}`,
    source: i === 0 ? "t" : all[i - 1],
    target,
  })),
};

async function automation(
  triggerType: "webhook" | "event",
  triggerConfig: Record<string, unknown>
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, name, workspace_id, created_by, status, trigger_type, trigger_config, flow_definition)
     values ($1, $2, $3, $4, 'active', $5, $6::jsonb, $7::jsonb)`,
    [
      id,
      `a-${id}`,
      SPACE,
      OWNER,
      triggerType,
      JSON.stringify(triggerConfig),
      JSON.stringify(CONTACT_FORM),
    ]
  );
  return id;
}

/** The matcher's job for a delivery the ingress stored on `SOURCE`. */
async function deliver(payload: unknown): Promise<void> {
  const fact = inboundDeliverySideEffect({
    id: randomUUID(),
    subscriptionId: SOURCE,
    userId: OWNER,
    workspaceId: SPACE,
    deliveryId: randomUUID(),
    event: null,
    payload,
  });
  await handleAutomationTriggerMatch({
    data: {
      eventType: `${fact.subjectType}.${fact.action}.completed`,
      subjectId: fact.subjectId,
      userId: fact.userId,
      workspaceId: fact.workspaceId,
      data: fact.data,
    },
  } as never);
}

/** Run the one queued job; the automation it ran, and its run row. */
async function runQueued() {
  expect(h.jobs).toHaveLength(1);
  const job = h.jobs.pop()!;
  await handleAutomationExecute({ data: job as never });
  const { rows } = await q<{ status: string; error_message: string | null }>(
    `select status, error_message from automation_runs where id = $1`,
    [job.runId]
  );
  return { automationId: job.automationId, ...rows[0]! };
}
const steps = () => h.ran.map((r) => r.step);

beforeAll(async () => {
  const tables = new Map<string, PgTable>();
  for (const t of Object.values(schema) as unknown[]) {
    try {
      tables.set(getTableConfig(t as PgTable).name, t as PgTable);
    } catch {
      // Not a table.
    }
  }
  for (const t of tables.values()) await h.client!.exec(pgliteTableDdl(t));
  await h.client!.exec(
    `create unique index claims_once on automation_claims
       (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), namespace, claim_key)`
  );
  await q(
    `insert into users (id, email, user_type) values ($1, 'owner@example.test', 'human')`,
    [OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Clients', $2)`,
    [SPACE, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
    [SPACE, OWNER]
  );
  registerObservationDoor(async (input) => {
    recorded.push(input);
    return { id: "event-1" };
  });
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from automation_step_runs; delete from automation_claims; delete from automation_runs; delete from automations;"
  );
  h.jobs.length = 0;
  h.ran.length = 0;
  recorded.length = 0;
});

describe("a flow an inbound webhook starts", () => {
  it("bound to the webhook: its steps write, and its fact and chain stay unverified", async () => {
    const id = await automation("webhook", { webhookSubscriptionId: SOURCE });
    await deliver({ email: "ada@example.test" });
    const run = await runQueued();

    expect(run).toMatchObject({ automationId: id, status: "completed" });
    expect(steps()).toEqual(["record_observation", ...WRITES]);
    expect(h.ran.every((r) => r.chain.unverified === true)).toBe(true);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.unverifiedSource).toBe(true);
  });

  it("listening to the webhook's event: its writes are held, and the run says so", async () => {
    await automation("event", {
      eventPattern: "external_webhook.received.completed",
    });
    await deliver({ email: "ada@example.test" });
    const run = await runQueued();

    expect(steps()).toEqual(["record_observation"]);
    expect(recorded[0]!.unverifiedSource).toBe(true);
    expect(run.status).toBe("blocked_by_policy");
    expect(run.error_message).toContain("cannot verify");
    // Its event stays claimed: a second delivery repeats no step that ran.
    expect((await q(`select 1 from automation_claims`)).rows).toHaveLength(1);
  });

  it("a second automation, fired by the record the first one made, is held", async () => {
    await automation("webhook", { webhookSubscriptionId: SOURCE });
    await deliver({});
    await runQueued();
    const made = h.ran.find((r) => r.step === "entity_create")!;
    h.ran.length = 0;

    const second = await automation("event", {
      eventPattern: "entity.create.completed",
    });
    await fireAutomationRun({
      boss: getBoss() as never,
      automationId: second,
      runWorkspaceId: SPACE,
      triggerPayload: {
        eventType: "entity.create.completed",
        subjectId: randomUUID(),
        data: {},
      },
      runSubjectEntityId: undefined,
      triggerConfig: {},
      claimKey: `${second}:entity.create`,
      cause: causeOfAutomationChain(made.chain as never),
      triggeredBy: "system",
      producerAgentUserId: null,
      logContext: {},
    });
    const run = await runQueued();

    expect(run.automationId).toBe(second);
    expect(steps()).toEqual(["record_observation"]);
    expect(run.status).toBe("blocked_by_policy");
  });

  it("what the body says about its source changes nothing", async () => {
    const claims = {
      type: "webhook",
      subscriptionId: OTHER_SOURCE,
      webhookSubscriptionId: OTHER_SOURCE,
      trust: "system",
    };
    // Bound to the source the body names: not started.
    await automation("webhook", { webhookSubscriptionId: OTHER_SOURCE });
    await deliver(claims);
    expect(h.jobs).toEqual([]);

    // On the event, with a body naming the real source: still held.
    await automation("event", {
      eventPattern: "external_webhook.received.completed",
    });
    await deliver({ ...claims, webhookSubscriptionId: SOURCE });
    expect((await runQueued()).status).toBe("blocked_by_policy");
    expect(steps()).toEqual(["record_observation"]);
  });

  it("an automation bound to another source since the delivery is held", async () => {
    const id = await automation("webhook", { webhookSubscriptionId: SOURCE });
    await deliver({});
    await q(`update automations set trigger_config = $2::jsonb where id = $1`, [
      id,
      JSON.stringify({ webhookSubscriptionId: OTHER_SOURCE }),
    ]);
    expect((await runQueued()).status).toBe("blocked_by_policy");
    expect(steps()).toEqual(["record_observation"]);
  });
});
