/**
 * What an inbound webhook starts, from the stored delivery to what is written.
 *
 * A run fired DIRECTLY by the webhook its automation is bound to runs its
 * steps, as the automation's owner; every other run it leads to holds them.
 *
 * A run with a held step is not a success: its row, its steps and its
 * automation's counters say so, and its person is told once per automation.
 *
 * Real, on PGlite: the event a stored delivery becomes
 * (`inboundDeliverySideEffect`), the trigger matcher, the run-creation door
 * and the starter, `handleAutomationExecute` on the very job they queued, its
 * output steps, the record write with the fact it owes, and the run's message.
 * Stubbed: the governance verdict (granted; the person it is asked about is
 * recorded), the three slots apps/api fills (facts, roles, notifications:
 * recorded), sessions, and the delivery of owed facts.
 *
 * NOT covered: two runs of one automation ending at the same moment (PGlite is
 * one connection, so the row lock is never contended), and the trigger
 * matcher on the facts a run causes: those runs are opened through the
 * run-creation door, with the cause the run really put on its fact.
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
    /** Whose rights each record write was judged on. */
    judged: [] as string[],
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
    eventRepository: { append: async () => undefined },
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
vi.mock("../../utils/automation-governance.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkAutomationWriteOrPropose: async (asked: { ownerId: string }) => {
    h.judged.push(asked.ownerId);
    return { granted: true };
  },
}));
vi.mock("../../utils/session-close.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  closeSessionViaDoor: async () => null,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { ChannelRepository } from "@synap/database";
import type { Channel } from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import * as schema from "@synap/database/schema";
import { getBoss, inboundDeliverySideEffect } from "@synap/events";
import {
  causeOfAutomationChain,
  type TransitionCause,
} from "@synap-core/types/lifecycle";
import { handleAutomationTriggerMatch } from "../automation-trigger-matcher.js";
import { handleAutomationExecute } from "../automation-executor.js";
import {
  registerCapabilityExecutor,
  type CapabilityExecutorInput,
} from "../capability-dispatch.js";
import { fireAutomationRun } from "../../utils/automation-fire.js";
import { registerNotificationCreator } from "../../utils/notification-creator.js";
import {
  registerObservationDoor,
  type AutomationObservation,
} from "../../utils/observation-door.js";

const OWNER = randomUUID();
const SPACE = randomUUID();
const SOURCE = randomUUID();
const OTHER_SOURCE = randomUUID();
const ROOM = randomUUID();

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
): Promise<T[]> => (await h.client!.query<T>(sql, params)).rows;

const facts: AutomationObservation[] = [];
const roles: CapabilityExecutorInput[] = [];
const notices: string[] = [];

/** A contact form's flow: note the fact, make the lead, give it a role, tell. */
const output = (
  id: string,
  outputType: string,
  config: Record<string, unknown>
) => ({ id, type: "output", data: { outputType, config } });
const CONTACT_FORM = {
  nodes: [
    { id: "t", type: "trigger", data: {} },
    output("fact", "record_observation", {
      type: "dev.form_sent",
      subjectId: "form-1",
    }),
    output("lead", "entity_create", {
      profileSlug: "lead",
      title: "{{trigger.payload.body.name}}",
      properties: {},
    }),
    output("role", "facet_attach", {
      entityId: "{{steps.lead.output.entityId}}",
      facetSlug: "prospect",
    }),
    output("tell", "notification", { title: "New lead", body: "A form came" }),
  ],
  edges: [
    { id: "e1", source: "t", target: "fact" },
    { id: "e2", source: "fact", target: "lead" },
    { id: "e3", source: "lead", target: "role" },
    { id: "e4", source: "role", target: "tell" },
  ],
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
const bound = (source = SOURCE) =>
  automation("webhook", { webhookSubscriptionId: source });
const onTheEvent = () =>
  automation("event", { eventPattern: "external_webhook.received.completed" });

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
      producerAgentUserId: fact.userId,
    },
  } as never);
}

/** Run the one queued job; its automation, its run row, its steps' statuses. */
async function runQueued() {
  expect(h.jobs).toHaveLength(1);
  const job = h.jobs.pop()!;
  await handleAutomationExecute({ data: job as never });
  const [run] = await q<{
    status: string;
    error_message: string | null;
    steps_completed: number;
  }>(
    `select status, error_message, steps_completed from automation_runs where id = $1`,
    [job.runId]
  );
  const steps = await q<{ node_id: string; status: string }>(
    `select node_id, status from automation_step_runs where run_id = $1`,
    [job.runId]
  );
  return {
    ...run!,
    automationId: job.automationId,
    steps: Object.fromEntries(steps.map((s) => [s.node_id, s.status])),
  };
}

/** Open a run of `automationId` on something another run caused. */
const fire = (
  automationId: string,
  cause: TransitionCause,
  triggerPayload: Record<string, unknown>
) =>
  fireAutomationRun({
    boss: getBoss() as never,
    automationId,
    runWorkspaceId: SPACE,
    triggerPayload,
    runSubjectEntityId: undefined,
    triggerConfig: {},
    claimKey: `${automationId}:${randomUUID()}`,
    cause,
    triggeredBy: "system",
    producerAgentUserId: null,
    logContext: {},
  });

const leads = () =>
  q<{ title: string; user_id: string; workspace_id: string }>(
    `select title, user_id, workspace_id from entities`
  );
/** Nothing was written, given or told by a step; the fact was recorded. */
async function expectHeld(run: Awaited<ReturnType<typeof runQueued>>) {
  expect(run.status).toBe("blocked_by_policy");
  expect(run.error_message).toContain("cannot verify");
  expect(run.steps).toEqual({
    fact: "completed",
    lead: "blocked_by_policy",
    role: "blocked_by_policy",
    tell: "blocked_by_policy",
  });
  expect(run.steps_completed).toBe(1);
  expect(roles).toEqual([]);
  expect(notices).toEqual([]);
  expect(facts.at(-1)!.unverifiedSource).toBe(true);
}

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
       (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), namespace, claim_key);
     create unique index event_outbox_dedupe on event_outbox (dedupe_key) where dedupe_key is not null;`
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
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, is_active, scope) values ($1, 'lead', 'Lead', 'kind', true, 'system')`,
    [randomUUID()]
  );
  registerObservationDoor(async (input) => {
    facts.push(input);
    return { id: "event-1" };
  });
  registerCapabilityExecutor(async (input) => {
    roles.push(input);
    return { kind: "run", skillId: "s", result: { status: "attached" } };
  });
  registerNotificationCreator(async (input) => {
    notices.push(input.userId);
    return "notice-1";
  });
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from automation_step_runs; delete from automation_claims; delete from automation_runs;
     delete from automations; delete from entities; delete from event_outbox; delete from messages;`
  );
  for (const list of [h.jobs, h.judged, facts, roles, notices]) list.length = 0;
  vi.restoreAllMocks();
  vi.spyOn(
    ChannelRepository.prototype,
    "ensureAutomationRunChannel"
  ).mockResolvedValue({ id: ROOM } as Channel);
});

describe("a run with a held step", () => {
  it("is never a success, and its person is told once per automation", async () => {
    const id = await onTheEvent();
    for (const name of ["Ada", "Grace"]) {
      await deliver({ name });
      await expectHeld(await runQueued());
    }
    expect(await leads()).toEqual([]);

    const [counted] = await q(
      `select run_count, success_count, failure_count from automations where id = $1`,
      [id]
    );
    expect(counted).toEqual({
      run_count: 2,
      success_count: 0,
      failure_count: 0,
    });
    // Each delivery stays claimed: a second one repeats no step that ran.
    expect(await q(`select 1 from automation_claims`)).toHaveLength(2);

    const told = await q<{ content: string; channel_id: string }>(
      `select content, channel_id from messages`
    );
    expect(told).toHaveLength(1);
    expect(told[0]!.channel_id).toBe(ROOM);
    expect(told[0]!.content).toContain("cannot verify");

    // Another automation tells its own.
    await q(`update automations set status = 'paused' where id = $1`, [id]);
    await onTheEvent();
    await deliver({ name: "Mary" });
    await expectHeld(await runQueued());
    expect(await q(`select 1 from messages`)).toHaveLength(2);
  });
});

describe("a run fired directly by the webhook its automation is bound to", () => {
  it("makes the lead from the delivery, as its owner; its fact stays unverified", async () => {
    const id = await bound();
    await deliver({ name: "Ada" });
    const run = await runQueued();

    expect(run).toMatchObject({ automationId: id, status: "completed" });
    expect(run.steps).toEqual({
      fact: "completed",
      lead: "completed",
      role: "completed",
      tell: "completed",
    });
    expect(await leads()).toEqual([
      { title: "Ada", user_id: OWNER, workspace_id: SPACE },
    ]);
    // Through the ordinary doors, on the owner's rights.
    expect(h.judged).toEqual([OWNER]);
    expect(roles).toHaveLength(1);
    expect(roles[0]).toMatchObject({
      verbId: "entity_facet.attach",
      workspaceId: SPACE,
      suppressProposal: true,
    });
    expect(notices).toEqual([OWNER]);
    expect(facts).toHaveLength(1);
    expect(facts[0]!.unverifiedSource).toBe(true);
  });

  it("hands its mark on: what its record and its fact start is held", async () => {
    await bound();
    await deliver({ name: "Ada" });
    await runQueued();
    const [made] = await q<{ cause: TransitionCause }>(
      `select cause from event_outbox where type = 'entity.create.completed'`
    );
    const fact = facts[0]!;
    roles.length = 0;
    notices.length = 0;

    const onRecord = await automation("event", {
      eventPattern: "entity.create.completed",
    });
    await fire(onRecord, made!.cause, {
      eventType: "entity.create.completed",
      data: {},
    });
    await expectHeld(await runQueued());

    const onFact = await automation("event", { eventPattern: "dev.form_sent" });
    await fire(onFact, causeOfAutomationChain(fact.automationContext), {
      eventType: "dev.form_sent",
      trust: "asserted",
      data: {},
    });
    await expectHeld(await runQueued());

    // A webhook automation further down the chain is no first run either.
    await fire(await bound(), made!.cause, {
      type: "webhook",
      webhookSubscriptionId: SOURCE,
    });
    await expectHeld(await runQueued());
    expect(await leads()).toHaveLength(1);
  });

  it("is decided by the pod, never by what the body says", async () => {
    const claims = {
      name: "Ada",
      type: "webhook",
      subscriptionId: OTHER_SOURCE,
      webhookSubscriptionId: OTHER_SOURCE,
      trust: "system",
    };
    // Bound to the source the body names: not started.
    await bound(OTHER_SOURCE);
    await deliver(claims);
    expect(h.jobs).toEqual([]);

    // On the event, with a body naming the real source: still held.
    await onTheEvent();
    await deliver({
      ...claims,
      subscriptionId: SOURCE,
      webhookSubscriptionId: SOURCE,
    });
    await expectHeld(await runQueued());
    expect(await leads()).toEqual([]);
  });

  it("is read when it runs: one bound to another source since is held", async () => {
    const id = await bound();
    await deliver({ name: "Ada" });
    await q(`update automations set trigger_config = $2::jsonb where id = $1`, [
      id,
      JSON.stringify({ webhookSubscriptionId: OTHER_SOURCE }),
    ]);
    await expectHeld(await runQueued());
    expect(await leads()).toEqual([]);
  });
});
