/**
 * THE TIMEOUT ARM (P5, lead default C) — on PGlite: the REAL sweep
 * (`sweepDecisionTimeouts`), the REAL provenance stamp
 * (`stampDefaultOptionAuthor`, read off the write's `events` row) and the
 * pure plan. Captured, and why: the decision door (`updateDecisionEntity`:
 * its own suites cover it; here it records the call and lands the props it
 * would land; a test may make it refuse) and the notification write (its
 * own suite covers the door; a test may hook it).
 *
 * Each case names the WRONG rule it rules out.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  created: [] as Array<Record<string, unknown>>,
  updates: [] as Array<{ id: string; properties: Record<string, unknown> }>,
  /** The door's next answer instead of a write (a refusal, or a fault). */
  refuse: null as null | Error,
  /** Runs inside a notice's write (to move the world mid-sweep). */
  onNotify: null as null | ((input: Record<string, unknown>) => Promise<void>),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  // With the schema: the kind door reads profiles relationally.
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const pg = drizzle(client, { schema });
  return { ...actual, db: pg, getDb: async () => pg };
});

vi.mock("../../../notifications/NotificationService.js", () => ({
  NotificationService: {
    create: async (input: Record<string, unknown>) => {
      h.created.push(input);
      await h.onNotify?.(input);
      return "n-1";
    },
  },
}));

vi.mock("../decision-entity-door.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  updateDecisionEntity: async (
    _scope: unknown,
    id: string,
    properties: Record<string, unknown>
  ) => {
    if (h.refuse) throw h.refuse;
    h.updates.push({ id, properties });
    await h.client!.query(
      `update entities set status = $2, status_category = 'done', properties = properties || $3::jsonb where id = $1`,
      [id, properties.decisionStatus, JSON.stringify(properties)]
    );
  },
}));

import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";
import { evaluateWait, registerWaitEffect } from "@synap/jobs/workers/waits.js";
import {
  DECIDED_BY_TIMEOUT_NOTIFICATION_TYPE,
  DECISION_OVERDUE_NOTIFICATION_TYPE,
  decisionTimeoutWaitEffect,
  answerByDueAt,
  authorKindOfEvent,
  planDecisionTimeout,
  stampDefaultOptionAuthor,
  sweepDecisionTimeouts,
} from "../decision-timeout.js";

const OWNER = "user-owner";
const AGENT = "agent-1";
const NOW = new Date("2026-11-23T12:00:00.000Z");
const PAST = "2026-11-23T09:00:00.000Z";
const FUTURE = "2026-11-24T09:00:00.000Z";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OPTIONS = [
  { label: "Raise", value: "raise" },
  { label: "Bootstrap", value: "bootstrap" },
];

async function decision(props: Record<string, unknown>): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, status, status_category, properties, system_data)
     values ($1, $2, null, 'decision', 'Fund the company', 'proposed', 'open', $3::jsonb, '{}'::jsonb)`,
    [
      id,
      OWNER,
      JSON.stringify({
        decisionStatus: "proposed",
        decisionOptions: OPTIONS,
        ...props,
      }),
    ]
  );
  return id;
}

/** The write's audit row, as `recordDomainMutation` lands it. */
async function writeEvent(decisionId: string, agentUserId: string | null) {
  const id = randomUUID();
  await q(
    `insert into events (id, type, subject_id, subject_type, data, user_id, agent_user_id, is_agent)
     values ($1, 'entities.update.completed', $2, 'entity', '{}'::jsonb, $3, $4, $5)`,
    [id, decisionId, OWNER, agentUserId, agentUserId ? true : null]
  );
  return id;
}

const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(`select status from entities where id = $1`, [
      id,
    ])
  ).rows[0]!.status;

const systemOf = async (id: string) =>
  (
    await q<{ system_data: Record<string, unknown> }>(
      `select system_data from entities where id = $1`,
      [id]
    )
  ).rows[0]!.system_data;

beforeAll(async () => {
  for (const t of allSchemaTables()) await h.client!.exec(pgliteTableDdl(t));
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
});

beforeEach(async () => {
  h.created.length = 0;
  h.updates.length = 0;
  h.refuse = null;
  h.onNotify = null;
  await q(`delete from entities`);
});

describe("planDecisionTimeout — pure", () => {
  const base = {
    status: "proposed",
    answerBy: PAST,
    defaultOption: "raise",
    defaultOptionBy: { option: "raise", kind: "person" },
    optionKeys: ["raise", "bootstrap"],
    now: NOW,
  };
  it("applies only the person's default, past the date", () => {
    expect(planDecisionTimeout(base)).toEqual({
      action: "apply",
      option: "raise",
    });
  });
  it("an agent's default only reminds (rules out 'an agent decides for the person')", () => {
    expect(
      planDecisionTimeout({
        ...base,
        defaultOptionBy: { option: "raise", kind: "agent" },
      })
    ).toEqual({ action: "remind", reason: "agent_default" });
  });
  it("a stamp for ANOTHER value, or none, reminds (rules out 'a stale stamp vouches for a new default')", () => {
    expect(
      planDecisionTimeout({
        ...base,
        defaultOptionBy: { option: "bootstrap", kind: "person" },
      }).action
    ).toBe("remind");
    expect(
      planDecisionTimeout({ ...base, defaultOptionBy: undefined }).action
    ).toBe("remind");
  });
  it("no default, or one the decision does not list, reminds", () => {
    expect(planDecisionTimeout({ ...base, defaultOption: undefined })).toEqual({
      action: "remind",
      reason: "no_default",
    });
    expect(
      planDecisionTimeout({
        ...base,
        defaultOption: "sell",
        defaultOptionBy: { option: "sell", kind: "person" },
      })
    ).toEqual({ action: "remind", reason: "unknown_option" });
  });
  it("CONTROL: not yet due, unparsable, or not proposed waits", () => {
    expect(planDecisionTimeout({ ...base, answerBy: FUTURE }).action).toBe(
      "wait"
    );
    expect(planDecisionTimeout({ ...base, answerBy: "soon" }).action).toBe(
      "wait"
    );
    expect(planDecisionTimeout({ ...base, status: "accepted" }).action).toBe(
      "wait"
    );
  });
  it("an event with an agent identity is an agent's; no event is unknown", () => {
    expect(authorKindOfEvent({ agentUserId: AGENT, isAgent: null })).toBe(
      "agent"
    );
    expect(authorKindOfEvent({ agentUserId: null, isAgent: true })).toBe(
      "agent"
    );
    expect(authorKindOfEvent({ agentUserId: null, isAgent: null })).toBe(
      "person"
    );
    expect(authorKindOfEvent(undefined)).toBe("unknown");
  });
});

describe("stampDefaultOptionAuthor — the pod's fact, off the write's events row", () => {
  it("a person's write stamps person; an agent's stamps agent", async () => {
    const mine = await decision({ defaultOption: "raise" });
    await stampDefaultOptionAuthor(mine, await writeEvent(mine, null));
    expect((await systemOf(mine)).defaultOptionBy).toMatchObject({
      option: "raise",
      kind: "person",
    });

    const theirs = await decision({ defaultOption: "raise" });
    await stampDefaultOptionAuthor(theirs, await writeEvent(theirs, AGENT));
    expect((await systemOf(theirs)).defaultOptionBy).toMatchObject({
      option: "raise",
      kind: "agent",
      userId: AGENT,
    });
  });

  it("no event row stamps unknown; a cleared default drops the stamp", async () => {
    const id = await decision({ defaultOption: "raise" });
    await stampDefaultOptionAuthor(id, null);
    expect((await systemOf(id)).defaultOptionBy).toMatchObject({
      kind: "unknown",
    });
    await q(
      `update entities set properties = properties - 'defaultOption' where id = $1`,
      [id]
    );
    await stampDefaultOptionAuthor(id, null);
    expect((await systemOf(id)).defaultOptionBy).toBeUndefined();
  });
});

describe("sweepDecisionTimeouts — past answerBy", () => {
  it("the PERSON's default applies: accepted with it, recorded, one notice", async () => {
    const id = await decision({ answerBy: PAST, defaultOption: "bootstrap" });
    await stampDefaultOptionAuthor(id, await writeEvent(id, null));

    expect(await sweepDecisionTimeouts(NOW)).toBe(1);
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]!.properties).toMatchObject({
      decisionStatus: "accepted",
      chosenOption: "bootstrap",
    });
    expect(String(h.updates[0]!.properties.rationale)).toContain(
      "Decided by timeout"
    );
    expect(await statusOf(id)).toBe("accepted");
    expect((await systemOf(id)).decidedByTimeout).toMatchObject({
      option: "bootstrap",
    });
    expect(h.created.map((n) => n.type)).toEqual([
      DECIDED_BY_TIMEOUT_NOTIFICATION_TYPE,
    ]);
    // Decided: the next tick has nothing to do.
    h.created.length = 0;
    expect(await sweepDecisionTimeouts(NOW)).toBe(0);
    expect(h.created).toHaveLength(0);
  });

  it("an AGENT's default never decides: overdue notice once, steps counted (rules out 'timeout = silent auto-accept')", async () => {
    const id = await decision({ answerBy: PAST, defaultOption: "raise" });
    await stampDefaultOptionAuthor(id, await writeEvent(id, AGENT));
    const step = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, title, status, created_at, updated_at)
       values ($1, $2, null, 'Pitch', 'Pitch', 'forming', now(), now())`,
      [step, OWNER]
    );
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, created_at)
       values (gen_random_uuid(), 'session', $1, 'entity', $2, 'blocked_by', '{"option":"raise"}'::jsonb, now())`,
      [step, id]
    );

    expect(await sweepDecisionTimeouts(NOW)).toBe(0);
    expect(h.updates).toHaveLength(0);
    expect(await statusOf(id)).toBe("proposed");
    expect(h.created).toHaveLength(1);
    expect(h.created[0]).toMatchObject({
      type: DECISION_OVERDUE_NOTIFICATION_TYPE,
      sourceId: id,
      data: { waitingSteps: 1 },
    });
    // Once per due date.
    expect(await sweepDecisionTimeouts(NOW)).toBe(0);
    expect(h.created).toHaveLength(1);
  });

  it("reminded, then the PERSON sets a default: the next tick applies it (rules out 'reminded once = never looked at again')", async () => {
    const id = await decision({ answerBy: PAST });
    await sweepDecisionTimeouts(NOW);
    expect(h.created.map((n) => n.type)).toEqual([
      DECISION_OVERDUE_NOTIFICATION_TYPE,
    ]);
    await q(
      `update entities set properties = properties || '{"defaultOption":"raise"}'::jsonb where id = $1`,
      [id]
    );
    await stampDefaultOptionAuthor(id, await writeEvent(id, null));
    expect(await sweepDecisionTimeouts(NOW)).toBe(1);
    expect(await statusOf(id)).toBe("accepted");
  });

  it("no default: overdue notice, nothing decided", async () => {
    const id = await decision({ answerBy: PAST });
    expect(await sweepDecisionTimeouts(NOW)).toBe(0);
    expect(h.updates).toHaveLength(0);
    expect(await statusOf(id)).toBe("proposed");
    expect(h.created.map((n) => n.type)).toEqual([
      DECISION_OVERDUE_NOTIFICATION_TYPE,
    ]);
  });

  it("CONTROL: not yet due, nothing happens", async () => {
    const id = await decision({ answerBy: FUTURE, defaultOption: "raise" });
    await stampDefaultOptionAuthor(id, await writeEvent(id, null));
    expect(await sweepDecisionTimeouts(NOW)).toBe(0);
    expect(h.updates).toHaveLength(0);
    expect(h.created).toHaveLength(0);
  });
});

describe("the timeout on time, through its Wait (W5c)", () => {
  /** The decision's timeout Waits, oldest first. */
  const waitsOf = async (id: string) =>
    (
      await q<{
        id: string;
        until_ref: string;
        state: string;
        outcome_code: string | null;
        then: Record<string, unknown>;
      }>(
        `select id, until_ref, state, outcome_code, "then" from waits
          where origin = 'decision_timeout' and subject_id = $1 order by created_at`,
        [id]
      )
    ).rows;
  const AFTER = new Date("2026-11-24T09:00:30.000Z");
  const due = (waitId: string, at = AFTER) =>
    evaluateWait({ waitId, eventId: null, why: "due" }, at);

  beforeAll(() => {
    registerWaitEffect("settle_arms", decisionTimeoutWaitEffect);
  });

  it("the sweep binds a Wait at answerBy; at its minute the person's default applies, once (the sweep after it does nothing more)", async () => {
    const id = await decision({ answerBy: FUTURE, defaultOption: "bootstrap" });
    await stampDefaultOptionAuthor(id, await writeEvent(id, null));
    expect(await sweepDecisionTimeouts(NOW)).toBe(0);
    expect(h.updates.filter((u) => u.id === id)).toHaveLength(0);
    const [wait] = await waitsOf(id);
    expect(wait).toMatchObject({
      until_ref: `date:${FUTURE}`,
      state: "waiting",
      then: { kind: "settle_arms" },
    });
    // A second sweep binds nothing more.
    await sweepDecisionTimeouts(NOW);
    expect(await waitsOf(id)).toHaveLength(1);

    expect(await due(wait!.id, new Date("2026-11-24T08:59:00.000Z"))).toBe(
      "waiting"
    );
    expect(await due(wait!.id)).toBe("fired");
    expect(await statusOf(id)).toBe("accepted");
    expect(h.updates.filter((u) => u.id === id)).toHaveLength(1);
    expect(
      h.created.filter(
        (n) =>
          n.sourceId === id && n.type === DECIDED_BY_TIMEOUT_NOTIFICATION_TYPE
      )
    ).toHaveLength(1);
    await sweepDecisionTimeouts(AFTER);
    expect(h.updates.filter((u) => u.id === id)).toHaveLength(1);
  });

  it("an agent's default only reminds through the Wait, once per due date (the sweep after it reminds nothing more)", async () => {
    const id = await decision({ answerBy: FUTURE, defaultOption: "raise" });
    await stampDefaultOptionAuthor(id, await writeEvent(id, AGENT));
    await sweepDecisionTimeouts(NOW);
    const [wait] = await waitsOf(id);
    expect(await due(wait!.id)).toBe("fired");
    expect(await statusOf(id)).toBe("proposed");
    expect(h.updates.filter((u) => u.id === id)).toHaveLength(0);
    const overdue = () =>
      h.created.filter(
        (n) =>
          n.sourceId === id && n.type === DECISION_OVERDUE_NOTIFICATION_TYPE
      );
    expect(overdue()).toHaveLength(1);
    await sweepDecisionTimeouts(AFTER);
    expect(overdue()).toHaveLength(1);
  });

  it("the sweep and the Wait on one due date at once: the person's default applies once", async () => {
    const id = await decision({ answerBy: FUTURE, defaultOption: "bootstrap" });
    await stampDefaultOptionAuthor(id, await writeEvent(id, null));
    await sweepDecisionTimeouts(NOW);
    const [wait] = await waitsOf(id);
    await Promise.all([sweepDecisionTimeouts(AFTER), due(wait!.id)]);
    expect(h.updates.filter((u) => u.id === id)).toHaveLength(1);
  });

  it("its date moved later: the old Wait ends superseded (answer_by_moved), nothing is decided", async () => {
    const id = await decision({ answerBy: FUTURE, defaultOption: "bootstrap" });
    await stampDefaultOptionAuthor(id, await writeEvent(id, null));
    await sweepDecisionTimeouts(NOW);
    const [wait] = await waitsOf(id);
    await q(
      `update entities set properties = properties || '{"answerBy":"2026-11-30T09:00:00.000Z"}'::jsonb where id = $1`,
      [id]
    );
    expect(await due(wait!.id)).toBe("superseded");
    expect((await waitsOf(id))[0]).toMatchObject({
      state: "superseded",
      outcome_code: "answer_by_moved",
    });
    expect(await statusOf(id)).toBe("proposed");
  });
  it("the Wait fires after the sweep read its batch, before the loop reaches it: the sweep does not decide it again (review of #2003)", async () => {
    // A (an agent's default: reminds) comes first in the batch; its notice
    // fires B's Wait, so B is decided while the sweep still holds B's row
    // as `proposed`. B's Wait has ended: no claim finds it.
    const a = await decision({
      answerBy: "2026-11-24T08:00:00.000Z",
      defaultOption: "raise",
    });
    await stampDefaultOptionAuthor(a, await writeEvent(a, AGENT));
    const b = await decision({ answerBy: FUTURE, defaultOption: "bootstrap" });
    await stampDefaultOptionAuthor(b, await writeEvent(b, null));
    await sweepDecisionTimeouts(NOW);
    const [waitB] = await waitsOf(b);
    let fired: string | null = null;
    h.onNotify = async (n) => {
      if (n.sourceId !== a || fired) return;
      fired = await due(waitB!.id);
    };

    await sweepDecisionTimeouts(AFTER);
    expect(fired).toBe("fired");
    expect(await statusOf(b)).toBe("accepted");
    // ONE decision write, ONE notice, for B.
    expect(h.updates.filter((u) => u.id === b)).toHaveLength(1);
    expect(
      h.created.filter(
        (n) =>
          n.sourceId === b && n.type === DECIDED_BY_TIMEOUT_NOTIFICATION_TYPE
      )
    ).toHaveLength(1);
  });

  it("the sweep settles in the Wait's place: the Wait ends fired, never left open", async () => {
    const id = await decision({ answerBy: FUTURE, defaultOption: "bootstrap" });
    await stampDefaultOptionAuthor(id, await writeEvent(id, null));
    await sweepDecisionTimeouts(NOW);
    expect(await sweepDecisionTimeouts(AFTER)).toBe(1);
    expect(await statusOf(id)).toBe("accepted");
    expect((await waitsOf(id))[0]).toMatchObject({
      state: "fired",
      outcome_code: "met",
    });
  });

  it("the door refuses for good: the Wait ends superseded `refused` (never retried forever); a transient fault leaves it waiting", async () => {
    const { TRPCError } = await import("@trpc/server");
    const id = await decision({ answerBy: FUTURE, defaultOption: "bootstrap" });
    await stampDefaultOptionAuthor(id, await writeEvent(id, null));
    await sweepDecisionTimeouts(NOW);
    const [wait] = await waitsOf(id);

    // A fault: thrown, the Wait stays waiting (judged again).
    h.refuse = new Error("connection terminated unexpectedly");
    await expect(due(wait!.id)).rejects.toThrow(/connection terminated/);
    expect((await waitsOf(id))[0]!.state).toBe("waiting");

    // A refusal: an ANSWER, the Wait ends.
    h.refuse = new TRPCError({ code: "FORBIDDEN", message: "no access" });
    expect(await due(wait!.id, new Date("2026-11-24T09:10:00.000Z"))).toBe(
      "superseded"
    );
    expect((await waitsOf(id))[0]).toMatchObject({
      state: "superseded",
      outcome_code: "refused",
    });
    expect(await statusOf(id)).toBe("proposed");
    expect(h.updates.filter((u) => u.id === id)).toHaveLength(0);
    // Not decided: its timeout record was given back.
    expect((await systemOf(id)).decidedByTimeout).toBeUndefined();
  });
});

describe("answerBy on the owner's clock (T-clock: a day is the owner's day; a time is read as a time)", () => {
  const AUCKLAND = "Pacific/Auckland"; // UTC+13 in November (daylight time)
  const setZone = (zone: string) =>
    q(`update users set timezone = $2 where id = $1`, [OWNER, zone]);
  const timeoutWaits = async (id: string) =>
    (
      await q<{ until_ref: string; state: string }>(
        `select until_ref, state from waits
          where origin = 'decision_timeout' and subject_id = $1 order by created_at`,
        [id]
      )
    ).rows;
  beforeEach(() => setZone("UTC"));

  // THE ONE DATE RULE (`@synap-core/types/time`): an answerBy is a DEADLINE,
  // so a whole day falls due at its END in the owner's zone; a Wait on a
  // date is a TRIGGER, so it fires at its day's START.
  it("a date-only answerBy is due at the END of that day in the owner's zone, never midnight UTC", () => {
    // Auckland's 24th ends (its 25th begins) on 24 Nov, 11:00 UTC.
    expect(answerByDueAt("2026-11-24", AUCKLAND)?.toISOString()).toBe(
      "2026-11-24T11:00:00.000Z"
    );
    // That day at midnight UTC is the same whole day, never an instant.
    expect(
      answerByDueAt("2026-11-24T00:00:00.000Z", AUCKLAND)?.toISOString()
    ).toBe("2026-11-24T11:00:00.000Z");
    expect(answerByDueAt("2026-11-24", null)?.toISOString()).toBe(
      "2026-11-25T00:00:00.000Z"
    );
    expect(
      answerByDueAt("2026-11-24T09:00:00+10:00", AUCKLAND)?.toISOString()
    ).toBe("2026-11-23T23:00:00.000Z");
    // A time with no offset is the OWNER's wall clock (UTC+13), never the server's.
    expect(answerByDueAt("2026-11-24T09:00", AUCKLAND)?.toISOString()).toBe(
      "2026-11-23T20:00:00.000Z"
    );
    expect(answerByDueAt("soon", AUCKLAND)).toBeNull();
    // NOW is 23 Nov 12:00 UTC = 24 Nov 01:00 in Auckland: its 23rd has ended,
    // UTC's 23rd has not.
    const plan = {
      status: "proposed",
      answerBy: "2026-11-23",
      defaultOption: "raise",
      defaultOptionBy: { option: "raise", kind: "person" },
      optionKeys: ["raise", "bootstrap"],
      now: NOW,
    };
    expect(planDecisionTimeout({ ...plan, timeZone: AUCKLAND })).toEqual({
      action: "apply",
      option: "raise",
    });
    expect(planDecisionTimeout({ ...plan, timeZone: "UTC" }).action).toBe(
      "wait"
    );
  });

  it("the sweep decides a date-only answerBy once the owner's day ENDED (rules out 'a day is midnight UTC')", async () => {
    await setZone(AUCKLAND);
    const id = await decision({
      answerBy: "2026-11-23",
      defaultOption: "bootstrap",
    });
    await stampDefaultOptionAuthor(id, await writeEvent(id, null));
    expect(await sweepDecisionTimeouts(NOW)).toBe(1);
    expect(await statusOf(id)).toBe("accepted");
  });

  it("a date-only answerBy's Wait stays a DAY: the next day's start (`date:2026-11-26` for the 25th), never midnight UTC", async () => {
    const id = await decision({
      answerBy: "2026-11-25",
      defaultOption: "bootstrap",
    });
    await stampDefaultOptionAuthor(id, await writeEvent(id, null));
    expect(await sweepDecisionTimeouts(NOW)).toBe(0);
    expect(await timeoutWaits(id)).toEqual([
      { until_ref: "date:2026-11-26", state: "waiting" },
    ]);
  });

  it("a date-only answerBy's Wait fires at the END of the owner's day, never at UTC midnight (the evaluator reads the owner's zone)", async () => {
    registerWaitEffect("settle_arms", decisionTimeoutWaitEffect);
    await setZone(AUCKLAND);
    // The 24th ends in Auckland at 24 Nov 11:00 UTC.
    const id = await decision({
      answerBy: "2026-11-24",
      defaultOption: "bootstrap",
    });
    await stampDefaultOptionAuthor(id, await writeEvent(id, null));
    expect(await sweepDecisionTimeouts(NOW)).toBe(0);
    const [w] = (
      await q<{ id: string; until_at: Date }>(
        `select id, until_at from waits where origin = 'decision_timeout' and subject_id = $1`,
        [id]
      )
    ).rows;
    expect(new Date(w!.until_at).toISOString()).toBe(
      "2026-11-24T11:00:00.000Z"
    );
    const judge = (at: string) =>
      evaluateWait({ waitId: w!.id, eventId: null, why: "due" }, new Date(at));
    expect(await judge("2026-11-24T10:59:00.000Z")).toBe("waiting");
    expect(await judge("2026-11-24T11:00:30.000Z")).toBe("fired");
    expect(await statusOf(id)).toBe("accepted");
  });

  it("an answerBy with no offset is read on the OWNER's clock: its Wait is that instant", async () => {
    await setZone(AUCKLAND);
    const id = await decision({
      answerBy: "2026-11-24T09:00",
      defaultOption: "bootstrap",
    });
    await stampDefaultOptionAuthor(id, await writeEvent(id, null));
    expect(await sweepDecisionTimeouts(NOW)).toBe(0);
    expect(await timeoutWaits(id)).toEqual([
      { until_ref: "date:2026-11-23T20:00:00.000Z", state: "waiting" },
    ]);
  });

  it("any door that names no zone: a calendar-day Wait (a TRIGGER) is due at the OWNER's day START (createWait reads it); an instant needs none", async () => {
    const { createWait, db } = await import("@synap/database");
    await setZone(AUCKLAND);
    const bind = (date: string) =>
      createWait(db, {
        userId: OWNER,
        subjectType: "entity",
        subjectId: randomUUID(),
        until: { date },
        then: { kind: "notify" },
        origin: "test",
      });
    const day = await bind("2026-11-25");
    expect(day.status).toBe("created");
    expect(day.status === "created" && day.wait.untilAt?.toISOString()).toBe(
      "2026-11-24T11:00:00.000Z"
    );
    // The same day at midnight UTC is the same whole day.
    const midnight = await bind("2026-11-25T00:00:00.000Z");
    expect(midnight.status === "created" && midnight.wait.untilRef).toBe(
      "date:2026-11-25"
    );
    // A time with no offset is the owner's wall clock.
    const local = await bind("2026-11-25T09:00");
    expect(
      local.status === "created" && local.wait.untilAt?.toISOString()
    ).toBe("2026-11-24T20:00:00.000Z");
    const instant = await bind("2026-11-25T09:00:00.000Z");
    expect(
      instant.status === "created" && instant.wait.untilAt?.toISOString()
    ).toBe("2026-11-25T09:00:00.000Z");
    await setZone("UTC");
    const utc = await bind("2026-11-26");
    expect(utc.status === "created" && utc.wait.untilAt?.toISOString()).toBe(
      "2026-11-26T00:00:00.000Z"
    );
  });

  it("the horizon reads answerBy as a time, not text: `2026-11-24T20:00+10:00` (10:00 UTC, within 24 h) gets its Wait", async () => {
    // As text it sorts after the horizon `2026-11-24T12:00:00.000Z`.
    const id = await decision({
      answerBy: "2026-11-24T20:00:00+10:00",
      defaultOption: "bootstrap",
    });
    await stampDefaultOptionAuthor(id, await writeEvent(id, null));
    expect(await sweepDecisionTimeouts(NOW)).toBe(0);
    expect(await timeoutWaits(id)).toEqual([
      { until_ref: "date:2026-11-24T10:00:00.000Z", state: "waiting" },
    ]);
  });

  it("CONTROL: a bad answerBy (31 April, words) is never due and never throws the sweep", async () => {
    const a = await decision({
      answerBy: "2026-04-31",
      defaultOption: "raise",
    });
    const b = await decision({ answerBy: "next week", defaultOption: "raise" });
    expect(await sweepDecisionTimeouts(NOW)).toBe(0);
    expect(await timeoutWaits(a)).toEqual([]);
    expect(await timeoutWaits(b)).toEqual([]);
    expect(h.created).toHaveLength(0);
  });
});
