/**
 * Pod health, REACTIONS & AUTOMATIONS: each metric's READ on PGlite (real
 * SQL over events, automations, automation_runs, workspaces). Every count is
 * paired with a row that must NOT be counted: a log row older than the
 * window, another subject type, a guard skip, a budget stop, a paused rule,
 * an automation younger than the grace, a dispatch older than 24 hours.
 *
 * The rule list is the reactor's own (`listReactions`): the built-in rules
 * plus a test source with two declared rules, one paused through the state
 * source, as the background starter registers them.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  BUILT_IN_REACTIONS,
  MAX_REACTION_DEPTH,
  registerReactionSource,
  registerReactionStateSource,
  resetReactionRegistryForTests,
  type ReactionDeclaration,
} from "@synap/jobs/utils/reactions.js";
import { ruleOutcomesMetric } from "../rule-outcomes.js";
import { deadRulesMetric } from "../dead-rules.js";
import { chainDepthMetric } from "../chain-depth.js";
import { automationSuccessMetric } from "../automation-success.js";
import { neverRanMetric } from "../never-ran.js";
import { aiCapsMetric } from "../ai-caps.js";
import { unfilteredWebhooksMetric } from "../unfiltered-webhooks.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const WS = "22222222-2222-4222-8222-222222222222";
const POD_ADMIN_WS = "33333333-3333-4333-8333-333333333333";
const DAY = 24 * 60 * 60 * 1000;
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]")
      ? t
      : BASIC.test(t)
        ? t.replace(/\(.*\)/, "")
        : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const [B0, B1, B2] = BUILT_IN_REACTIONS;
const DECLARED_ON: ReactionDeclaration = {
  ...B0,
  id: "declared:close-deal",
  title: "Close the deal when its last task is done",
  source: "declared",
};
const DECLARED_PAUSED: ReactionDeclaration = {
  ...B0,
  id: "declared:paused-one",
  title: "A rule its owner paused",
  source: "declared",
};

let now: Date;

/** `n` reaction log rows for a rule, `daysAgo` before `now`. */
async function log(
  reactionId: string,
  outcome: "applied" | "proposed" | "skipped",
  n: number,
  daysAgo: number,
  code = outcome === "skipped" ? "same_write" : "moved",
  depth = 0,
  subjectType = "reaction"
) {
  for (let i = 0; i < n; i++) {
    await q(
      `insert into events (id, "timestamp", type, subject_id, subject_type, data, user_id, source)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7, 'system')`,
      [
        randomUUID(),
        new Date(now.getTime() - daysAgo * DAY).toISOString(),
        `reaction.${outcome}`,
        reactionId,
        subjectType,
        JSON.stringify({ reactionId, outcome, code, reason: "r", depth }),
        OWNER,
      ]
    );
  }
}

async function automation(
  name: string,
  opts: {
    createdDaysAgo?: number;
    trigger?: string;
    status?: string;
    triggerConfig?: Record<string, unknown>;
  } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, created_at)
     values ($1, $2, $3, $4, $5, $6::jsonb, '{}'::jsonb, $7, $8)`,
    [
      id,
      WS,
      OWNER,
      name,
      opts.trigger ?? "cron",
      JSON.stringify(opts.triggerConfig ?? {}),
      opts.status ?? "active",
      new Date(now.getTime() - (opts.createdDaysAgo ?? 60) * DAY).toISOString(),
    ]
  );
  return id;
}

async function run(
  automationId: string,
  status: string,
  daysAgo: number,
  opts: { stopReason?: string; ai?: number; n?: number } = {}
): Promise<string> {
  let id = "";
  for (let i = 0; i < (opts.n ?? 1); i++) {
    id = randomUUID();
    await q(
      `insert into automation_runs (id, automation_id, workspace_id, status, stop_reason, ai_dispatch_count, started_at, completed_at)
       values ($1, $2, $3, $4, $5, $6, $7, $7)`,
      [
        id,
        automationId,
        WS,
        status,
        opts.stopReason ?? null,
        opts.ai ?? 0,
        new Date(now.getTime() - daysAgo * DAY).toISOString(),
      ]
    );
  }
  return id;
}

/** A playbook run the automation run started (its session carries the link). */
async function child(
  parentRunId: string,
  status: string,
  stopReason: string | null = null
) {
  const sessionId = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, metadata) values ($1, $2, 'g', 'closed', $3::jsonb)`,
    [sessionId, OWNER, JSON.stringify({ automationRunId: parentRunId })]
  );
  await q(
    `insert into playbook_runs (id, playbook_id, session_id, status, started_at, stop_reason) values ($1, $2, $3, $4, now(), $5)`,
    [randomUUID(), randomUUID(), sessionId, status, stopReason]
  );
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value as PgTable));
  }
  await q(
    "insert into workspaces (id, owner_id, name, system_slug) values ($1, $2, 'Pod admin', 'pod-admin'), ($3, $2, 'Work', null)",
    [POD_ADMIN_WS, OWNER, WS]
  );
  await q(
    "insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $3, 'owner'), (gen_random_uuid(), $2, $3, 'owner')",
    [POD_ADMIN_WS, WS, OWNER]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from events; delete from automations; delete from automation_runs; delete from focus_sessions; delete from playbook_runs;"
  );
  now = new Date();
  resetReactionRegistryForTests();
  registerReactionSource({
    id: "test-declared",
    subjectTypes: [],
    list: async () => [DECLARED_ON, DECLARED_PAUSED],
  });
  registerReactionStateSource(
    async () => new Map([[DECLARED_PAUSED.id, false]])
  );
});

describe("reactions.rule_outcomes", () => {
  it("the failed share over 7 days, worst rule first, titled; older rows and other subjects excluded", async () => {
    await log(B0.id, "applied", 18, 1);
    await log(B0.id, "skipped", 2, 2, "failed");
    await log(B0.id, "skipped", 10, 3, "same_write"); // a guard, not a failure
    await log(B1.id, "applied", 9, 1);
    await log(B1.id, "skipped", 1, 6, "failed");
    await log(B1.id, "skipped", 5, 8, "failed"); // older than the window
    await log(B1.id, "skipped", 5, 1, "failed", 0, "automation"); // not the log

    const v = await ruleOutcomesMetric.read({ now });
    expect(v.denominator).toBe(40);
    expect(v.numerator).toBe(3);
    expect(v.value).toBeCloseTo(3 / 40);
    expect(v.mark).toBe("degraded");
    expect(v.breakdown).toMatchObject({
      applied: 27,
      skipped: 13,
      failed: 3,
      skipped_same_write: 10,
      skipped_failed: 3,
    });
    expect(v.sample?.map((s) => s.label)).toEqual([B0.title, B1.title]);
  });

  it("per ATTEMPT: a move that failed twice and then applied is 2 failed of 3", async () => {
    await log(B0.id, "skipped", 2, 1, "failed"); // thrown, the job retried
    await log(B0.id, "applied", 1, 1); // the third try applied it
    const v = await ruleOutcomesMetric.read({ now });
    expect(v.numerator).toBe(2);
    expect(v.denominator).toBe(3);
    expect(v.sample?.[0].note).toBe("2 of 3 attempts failed");
  });

  it("nothing fired in the window: null", async () => {
    await log(B0.id, "skipped", 3, 9, "failed");
    const v = await ruleOutcomesMetric.read({ now });
    expect(v.value).toBeNull();
  });
});

describe("reactions.dead_rules", () => {
  it("enabled rules with no log row in 30 days; a paused rule is left out", async () => {
    await log(B0.id, "applied", 1, 2);
    await log(B1.id, "skipped", 1, 29, "paused");
    await log(B2.id, "applied", 4, 31); // only older than the window: dead
    const v = await deadRulesMetric.read({ now });
    // Quiet rules are not judged: they log nothing when they change nothing.
    const quietBuiltIns = BUILT_IN_REACTIONS.filter((r) => r.quiet);
    expect(quietBuiltIns.length).toBeGreaterThan(0);
    const enabledBuiltIns = BUILT_IN_REACTIONS.filter(
      (r) => r.enabled && !r.quiet
    ).length;
    // every enabled rule (built-ins + the declared one) minus the 2 that fired
    expect(v.value).toBe(enabledBuiltIns + 1 - 2);
    expect(v.breakdown).toEqual({
      enabledRules: enabledBuiltIns + 1,
      pausedRules: 1,
    });
    const labels = v.sample?.map((s) => s.label) ?? [];
    expect(labels).toContain(B2.title);
    expect(labels).toContain(DECLARED_ON.title);
    expect(labels).not.toContain(B0.title);
    expect(labels).not.toContain(B1.title);
    expect(labels).not.toContain(DECLARED_PAUSED.title);
  });
});

describe("reactions.chain_depth", () => {
  it("chain_depth skips in 7 days, the deepest chain, the rule named", async () => {
    await log(B0.id, "applied", 4, 1, "moved", 2);
    await log(B1.id, "skipped", 2, 3, "chain_depth", MAX_REACTION_DEPTH + 1);
    await log(B1.id, "skipped", 4, 10, "chain_depth", 9); // older: excluded
    await log(B0.id, "skipped", 1, 1, "failed", 1);
    const v = await chainDepthMetric.read({ now });
    expect(v.value).toBe(2);
    expect(v.mark).toBe("attention");
    expect(v.breakdown).toEqual({
      chainDepthSkips: 2,
      maxDepth: MAX_REACTION_DEPTH + 1,
      maxAllowedDepth: MAX_REACTION_DEPTH,
    });
    expect(v.sample?.map((s) => s.label)).toEqual([B1.title]);
  });
});

describe("reactions.automation_success", () => {
  it("completed over completed + failed in 7 days; a budget stop and an old failure are not failures", async () => {
    const digest = await automation("Daily digest");
    const sync = await automation("Sync the CRM");
    await run(digest, "completed", 1, { n: 8 });
    await run(digest, "failed", 2);
    await run(digest, "failed", 2, { stopReason: "budget" });
    await run(digest, "skipped", 1);
    await run(sync, "completed", 1, { n: 9 });
    await run(sync, "failed", 3, { n: 2 });
    await run(sync, "failed", 10); // older than the window
    await run(sync, "running", 1, { n: 3 }); // not finished: in neither
    await run(digest, "waiting_on_you", 1, { n: 2 }); // not finished either
    const v = await automationSuccessMetric.read({ now });
    expect(v.numerator).toBe(17);
    expect(v.denominator).toBe(20);
    expect(v.value).toBeCloseTo(0.85);
    expect(v.mark).toBe("attention");
    expect(v.breakdown).toMatchObject({
      completed: 17,
      failed: 3,
      budgetStops: 1,
      skipped: 1,
    });
    expect(v.sample?.map((s) => s.label)).toEqual([
      "Sync the CRM",
      "Daily digest",
    ]);
  });

  it("an AI automation whose started playbook runs all failed does not score 100%", async () => {
    const ai = await automation("Assess every company");
    for (let i = 0; i < 4; i++) {
      await child(await run(ai, "completed", 1), "failed");
    }
    const v = await automationSuccessMetric.read({ now });
    expect(v.numerator).toBe(0);
    expect(v.denominator).toBe(4);
    expect(v.value).toBe(0);
    expect(v.mark).toBe("degraded");
    expect(v.breakdown).toMatchObject({ completed: 0, failed: 4 });
    expect(v.sample?.[0]).toMatchObject({ label: "Assess every company" });
  });

  it("mixed: a run is a success only when its children ended well; in flight is neither, a budget stop is not a failure", async () => {
    const ai = await automation("Weekly assessment");
    await child(await run(ai, "completed", 1), "completed"); // success
    await child(await run(ai, "completed", 1), "cancelled"); // a person let go: success
    await child(await run(ai, "completed", 1), "failed"); // failed
    const mixed = await run(ai, "completed", 2); // one ok, one failed: failed
    await child(mixed, "completed");
    await child(mixed, "failed");
    await child(await run(ai, "completed", 1), "running"); // in flight
    await child(await run(ai, "completed", 1), "failed", "budget"); // budget stop
    await run(ai, "completed", 1); // launched nothing: its own result stands
    const v = await automationSuccessMetric.read({ now });
    expect(v.breakdown).toMatchObject({
      completed: 3,
      failed: 2,
      inFlight: 1,
      budgetStops: 1,
    });
    expect(v.numerator).toBe(3);
    expect(v.denominator).toBe(5);
    expect(v.value).toBeCloseTo(0.6);
    expect(v.mark).toBe("degraded");
  });

  it("only in-flight runs: unmeasured, null", async () => {
    const ai = await automation("Just launched");
    await child(await run(ai, "completed", 0.1), "running");
    const v = await automationSuccessMetric.read({ now });
    expect(v.value).toBeNull();
    expect(v.breakdown).toMatchObject({ inFlight: 1 });
  });

  it("no run finished in the window: null", async () => {
    const a = await automation("Old");
    await run(a, "completed", 12);
    expect((await automationSuccessMetric.read({ now })).value).toBeNull();
  });
});

describe("reactions.never_ran", () => {
  it("the warden's rule: enabled, producer-backed, past the grace, no run ever", async () => {
    await automation("Weekly report", { createdDaysAgo: 40 });
    const ran = await automation("Ran once", { createdDaysAgo: 40 });
    await run(ran, "failed", 30);
    await automation("Too young", { createdDaysAgo: 3 });
    await automation("A button", { createdDaysAgo: 40, trigger: "manual" });
    await automation("Paused", { createdDaysAgo: 40, status: "paused" });
    const v = await neverRanMetric.read({ now });
    expect(v.value).toBe(1);
    expect(v.mark).toBe("attention");
    expect(v.sample?.[0]).toMatchObject({
      label: "Weekly report",
      note: "Switched on 40 days ago and never ran",
    });
  });
});

describe("reactions.ai_caps", () => {
  it("automations at their daily AI cap in the last 24 hours, read as the pod owner", async () => {
    const hot = await automation("Assess every company", {
      triggerConfig: { maxAiDispatchesPerDay: 5 },
    });
    await run(hot, "completed", 2 / 24, { ai: 3, n: 2 }); // 6 ≥ 5
    const quiet = await automation("Quiet", {
      triggerConfig: { maxAiDispatchesPerDay: 10 },
    });
    await run(quiet, "completed", 1 / 24, { ai: 3 });
    await run(quiet, "completed", 30 / 24, { ai: 20 }); // older than 24h
    const gone = await automation("Old company sweep", {
      status: "archived",
      triggerConfig: { maxAiDispatchesPerDay: 5 },
    });
    await run(gone, "completed", 3 / 24, { ai: 50 }); // over its cap, archived
    const v = await aiCapsMetric.read({ now });
    expect(v.value).toBe(1);
    expect(v.mark).toBe("attention");
    expect(v.sample?.map((s) => s.label)).toEqual(["Assess every company"]);
    expect(v.breakdown).toEqual({
      automationsRunIn7Days: 3,
      atCapSwitchedOff: 1,
    });
  });
});

// Pollers-vs-push plan b14ac588, decision D8: an unfiltered webhook
// automation is named (warn, never refuse).
describe("reactions.unfiltered_hooks", () => {
  it("switched-on webhook automations that list no webhookEvents, never a filtered, paused or non-webhook one", async () => {
    await automation("GitHub pull requests and checks", {
      trigger: "webhook",
      triggerConfig: { webhookSubscriptionId: "sub-1" },
    });
    await automation("A pull request moves its change", {
      trigger: "webhook",
      triggerConfig: {
        webhookSubscriptionId: "sub-2",
        webhookEvents: ["pull_request", "workflow_run"],
        webhookActions: { pull_request: ["opened", "closed"] },
      },
    });
    await automation("Paused hook", {
      trigger: "webhook",
      status: "paused",
      triggerConfig: { webhookSubscriptionId: "sub-3" },
    });
    await automation("Nightly", { trigger: "cron" });
    const v = await unfilteredWebhooksMetric.read({ now });
    expect(v.value).toBe(1);
    expect(v.mark).toBe("attention");
    expect(v.sample?.map((x) => x.label)).toEqual([
      "GitHub pull requests and checks",
    ]);
  });

  it("none unfiltered: ok", async () => {
    await automation("Filtered", {
      trigger: "webhook",
      triggerConfig: { webhookEvents: ["check_suite"] },
    });
    const v = await unfilteredWebhooksMetric.read({ now });
    expect(v).toMatchObject({ value: 0, mark: "ok" });
  });
});
