/**
 * A CREATION filtered on a field. The `entity.create` fact carries only
 * `{profileSlug, title}`, so `filters: {priority: "high"}` never matched.
 * The matcher now reads the record, only when a candidate needs it and only
 * for an automation whose person may read it.
 *
 * And any event about a record starts another person's automation only when
 * that person may read the record (the entity read floor).
 *
 * Proved through the REAL `handleAutomationTriggerMatch` against PGlite.
 * Stubbed: the pg-boss transport. Not covered: the executor; the dry-run half
 * is `dry-run.automation.pglite.test.ts`.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  sent: [] as Array<{ queue: string; automationId: string }>,
  queries: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const logger = { logQuery: (sql: string) => void h.queries.push(sql) };
  return { ...actual, db: drizzle(client, { schema, logger }) };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({
    send: async (queue: string, payload: { automationId: string }) => {
      h.sent.push({ queue, automationId: payload.automationId });
      return "job-id";
    },
  }),
}));

import {
  dropNotReadingTheRecord,
  handleAutomationTriggerMatch,
} from "@synap/jobs/workers/automation-trigger-matcher.js";
import {
  AUTOMATION_OWNER_LEFT_POD,
  AUTOMATION_OWNER_LEFT_SPACE,
} from "@synap/database";
// Registers the entity read floor the matcher asks, as the API process does.
import "../../utils/object-room-floors.js";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const WS = "22222222-2222-4222-8222-222222222222";
const PERSON = "44444444-4444-4444-8444-444444444444";
const AGENT = "55555555-5555-4555-8555-555555555555";
const OTHER = "77777777-7777-4777-8777-777777777777";
const CREATE = "entity.create.completed";
const HIGH = { priority: "high", profileSlug: "task" };

async function automation(
  input: {
    filters?: Record<string, unknown>;
    createdBy?: string;
    workspaceId?: string | null;
    config?: Record<string, unknown>;
  } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, success_count, failure_count, run_count, version, metadata, state)
     values ($1::uuid, $2, $3, $1::text, 'event', $4::jsonb, '{"nodes":[],"edges":[]}'::jsonb, 'active', 0, 0, 0, 1, '{}'::jsonb, '{}'::jsonb)`,
    [
      id,
      input.workspaceId === undefined ? WS : input.workspaceId,
      input.createdBy ?? PERSON,
      JSON.stringify({
        eventPattern: CREATE,
        filters: input.filters ?? HIGH,
        ...input.config,
      }),
    ]
  );
  return id;
}

/** A task of PERSON's, then the fact exactly as the create door emits it. */
async function createTask(
  properties: Record<string, unknown>,
  opts: {
    recordSpace?: string | null;
    eventSpace?: string | null;
    deleted?: boolean;
  } = {}
): Promise<void> {
  const id = randomUUID();
  const recordSpace = opts.recordSpace === undefined ? WS : opts.recordSpace;
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, deleted_at)
     values ($1, $2, $3, 'task', 't', $4::jsonb, $5)`,
    [
      id,
      PERSON,
      recordSpace,
      JSON.stringify(properties),
      opts.deleted ? new Date().toISOString() : null,
    ]
  );
  h.queries.length = 0;
  await handleAutomationTriggerMatch({
    data: {
      eventType: CREATE,
      subjectId: id,
      userId: PERSON,
      workspaceId:
        opts.eventSpace === undefined ? recordSpace : opts.eventSpace,
      data: { profileSlug: "task", title: "t" },
    } as never,
  });
}

const fired = (automationId: string) =>
  h.sent.filter(
    (s) => s.queue === "automation-execute" && s.automationId === automationId
  ).length;

const recordReads = () =>
  h.queries.filter((s) => s.startsWith('select "id", "properties", coalesce'))
    .length;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    "create unique index automation_claims_uniq on automation_claims (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), namespace, claim_key)"
  );
  await h.client!.exec(
    "create unique index event_outbox_dedupe on event_outbox (dedupe_key) where dedupe_key is not null"
  );
}, 120_000);

beforeEach(async () => {
  h.sent.length = 0;
  await h.client!.exec(
    "delete from automations; delete from entities; delete from automation_runs; delete from automation_claims; delete from users; delete from workspace_members; delete from workspaces;"
  );
  await q(
    `insert into users (id, email, user_type) values ($1, 'p@x.test', 'human'), ($2, 'o@x.test', 'human')`,
    [PERSON, OTHER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, 'a@x.test', 'agent', $2)`,
    [AGENT, PERSON]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Shared', $2, '{}'::jsonb)`,
    [WS, PERSON]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $3, $4, 'owner'), ($2, $3, $5, 'editor')`,
    [randomUUID(), randomUUID(), WS, PERSON, OTHER]
  );
});

describe("a creation filtered on a field its fact does not carry", () => {
  it("fires on priority high, once, with the fact as emitted", async () => {
    const auto = await automation();
    await createTask({ priority: "high", secretNote: "private" });
    expect(fired(auto)).toBe(1);
    expect(recordReads()).toBe(1);
    const { rows } = await q<{ trigger_payload: { data: unknown } }>(
      "select trigger_payload from automation_runs"
    );
    expect(rows[0]!.trigger_payload.data).toEqual({
      profileSlug: "task",
      title: "t",
    });
  });

  it.each([
    ["priority low", { priority: "low" }],
    ["no priority", {}],
  ])("does not fire on %s", async (_name, properties) => {
    const auto = await automation();
    await createTask(properties);
    expect(fired(auto)).toBe(0);
    expect(recordReads()).toBe(1);
  });

  it("does not fire on a deleted record", async () => {
    const auto = await automation();
    await createTask({ priority: "high" }, { deleted: true });
    expect(fired(auto)).toBe(0);
  });

  it("reads the record once for several automations", async () => {
    const a = await automation();
    const b = await automation({ createdBy: OTHER });
    const c = await automation({ createdBy: AGENT });
    await createTask({ priority: "high" });
    expect([fired(a), fired(b), fired(c)]).toEqual([1, 1, 1]);
    expect(recordReads()).toBe(1);
  });

  it("reads nothing when no candidate needs it", async () => {
    const carried = await automation({ filters: { profileSlug: "task" } });
    // Needs a field, but its kind already rules the event out.
    await automation({ filters: { priority: "high", profileSlug: "note" } });
    await createTask({ priority: "high" });
    expect(fired(carried)).toBe(1);
    expect(recordReads()).toBe(0);
  });

  it("judges a no-space record for its own person's automation", async () => {
    const auto = await automation({ workspaceId: null });
    await createTask({ priority: "high" }, { recordSpace: null });
    expect(fired(auto)).toBe(1);
  });

  it("never matches another person's rule on a private record's field", async () => {
    // Kept for its owner (no space), announced in the space it was written from:
    // not everybody there reads it, so its owner's rule of that space waits too.
    const mine = await automation();
    const theirs = await automation({ createdBy: OTHER });
    const everyone = await automation({
      createdBy: OTHER,
      workspaceId: null,
      config: { audience: "everyone" },
    });
    await createTask(
      { priority: "high" },
      { recordSpace: null, eventSpace: WS }
    );
    expect(fired(mine)).toBe(0);
    expect(fired(theirs)).toBe(0);
    expect(fired(everyone)).toBe(0);
  });

  it("throws when the record cannot be read, never a silent no match", async () => {
    await automation();
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties)
       values ($1, $2, $3, 'task', 't', '{}'::jsonb)`,
      [id, PERSON, WS]
    );
    await h.client!.exec("alter table entities rename column properties to p");
    try {
      await expect(
        handleAutomationTriggerMatch({
          data: {
            eventType: CREATE,
            subjectId: id,
            userId: PERSON,
            workspaceId: WS,
            data: { profileSlug: "task" },
          } as never,
        })
      ).rejects.toThrow();
    } finally {
      await h.client!.exec(
        "alter table entities rename column p to properties"
      );
    }
  });
});

describe("an event about a record kept for its person", () => {
  const ATTACH = "entity_facet.attach.completed";

  async function record(workspaceId: string | null): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties)
       values ($1, $2, $3, 'task', 't', '{}'::jsonb)`,
      [id, PERSON, workspaceId]
    );
    return id;
  }

  const announce = (
    eventType: string,
    entityId: string,
    workspaceId: string | null
  ) =>
    handleAutomationTriggerMatch({
      data: {
        eventType,
        subjectId: eventType.startsWith("entity.") ? entityId : randomUUID(),
        userId: PERSON,
        workspaceId,
        data: { entityId, profileSlug: "task", title: "t" },
      } as never,
    });

  it("written from a space two people share: starts nobody's automation there, its person's included", async () => {
    const mine = await automation({ filters: {} });
    const theirs = await automation({ createdBy: OTHER, filters: {} });
    const everyone = await automation({
      createdBy: OTHER,
      workspaceId: null,
      filters: {},
      config: { audience: "everyone" },
    });
    await announce(CREATE, await record(null), WS);
    expect([fired(mine), fired(theirs), fired(everyone)]).toEqual([0, 0, 0]);
    // CONTROL: a record of the space starts all three.
    await announce(CREATE, await record(WS), WS);
    expect([fired(mine), fired(theirs), fired(everyone)]).toEqual([1, 1, 1]);
  });

  describe("a session that closes", () => {
    const CLOSED = "focus_session.closed.completed";
    /** A session of PERSON's in the space; `seated`: who sits in its room. */
    const session = async (seated: string[]) => {
      const [id, room] = [randomUUID(), randomUUID()];
      await q(
        `insert into channels (id, user_id, workspace_id, channel_type, status, context_object_type, context_object_id, metadata)
         values ($1, $2, $3, 'thread', 'active', 'focus_session', $4, '{}'::jsonb)`,
        [room, PERSON, WS, id]
      );
      await q(
        `insert into focus_sessions (id, user_id, workspace_id, channel_id, goal, status) values ($1, $2, $3, $4, 'Plan the offsite', 'completed')`,
        [id, PERSON, WS, room]
      );
      for (const member of seated)
        await q(
          `insert into channel_members (id, channel_id, member_id, member_kind, role) values ($1, $2, $3, 'human', 'member')`,
          [randomUUID(), room, member]
        );
      return id;
    };
    const closes = (id: string, about: string | null = null) =>
      handleAutomationTriggerMatch({
        data: {
          eventType: CLOSED,
          subjectId: id,
          userId: PERSON,
          workspaceId: WS,
          eventId: randomUUID(),
          data: {
            sessionId: id,
            subjectId: about,
            goal: "Plan the offsite",
            summary: "We chose the lake house",
            closedNotDone: { reason: "Too expensive" },
            status: "completed",
            closedAs: "done",
            verdict: { total: 2, passed: 1, state: "failing" },
          },
        } as never,
      });
    const onClose = (createdBy: string) =>
      automation({ createdBy, filters: {}, config: { eventPattern: CLOSED } });

    it("starts its person's automation, and a colleague's only when they read the session", async () => {
      const [mine, theirs] = [await onClose(PERSON), await onClose(OTHER)];
      await closes(await session([]));
      expect([fired(mine), fired(theirs)]).toEqual([1, 0]);
      await closes(await session([OTHER]));
      expect([fired(mine), fired(theirs)]).toEqual([2, 1]);
      // Named as its own subject, as a status move names it.
      const moved = await session([OTHER]);
      await closes(moved, moved);
      expect([fired(mine), fired(theirs)]).toEqual([3, 2]);
    });

    const inputsOf = async (automationId: string) =>
      (
        await q<{ input: Record<string, unknown> }>(
          `select trigger_payload as input from automation_runs where automation_id = $1`,
          [automationId]
        )
      ).rows.map((r) => r.input);

    it("in a space where others do not read it, its person's run is handed what it is, not its words", async () => {
      const mine = await onClose(PERSON);
      const [id, about] = [await session([]), await record(null)];
      await closes(id, about);
      const [input] = await inputsOf(mine);
      expect(input).toMatchObject({ subjectId: id, wordsWithheld: true });
      expect(input!.data).toEqual({
        sessionId: id,
        subjectId: about,
        status: "completed",
        closedAs: "done",
        verdict: { total: 2, passed: 1, state: "failing" },
      });
    });

    it("where everybody reads it, and in no space, the input is whole", async () => {
      const mine = await onClose(PERSON);
      await closes(await session([OTHER]));
      const noSpace = await automation({
        workspaceId: null,
        filters: {},
        config: { eventPattern: CLOSED },
      });
      const id = await session([]);
      await handleAutomationTriggerMatch({
        data: {
          eventType: CLOSED,
          subjectId: id,
          userId: PERSON,
          workspaceId: null,
          eventId: randomUUID(),
          data: { sessionId: id, goal: "Plan the offsite" },
        } as never,
      });
      const inputs = [...(await inputsOf(mine)), ...(await inputsOf(noSpace))];
      expect(inputs).toHaveLength(2);
      for (const input of inputs) {
        expect(input.data).toMatchObject({ goal: "Plan the offsite" });
        expect(input).not.toHaveProperty("wordsWithheld");
      }
    });

    it.each(["slot.transition.completed", "playbook_run.transition.completed"])(
      "an event of its output or its run follows the session: %s",
      async (type) => {
        const config = { eventPattern: type };
        const mine = await automation({ filters: {}, config });
        const theirs = await automation({
          createdBy: OTHER,
          filters: {},
          config,
        });
        const id = await session([]);
        const named = `${id}/lake-house-booking`;
        await handleAutomationTriggerMatch({
          data: {
            eventType: type,
            subjectId: named,
            userId: PERSON,
            workspaceId: WS,
            eventId: randomUUID(),
            data: {
              sessionId: id,
              subjectId: named,
              slotKey: "lake-house-booking",
              reason: "The lake house is free",
              to: "done",
            },
          } as never,
        });
        expect([fired(mine), fired(theirs)]).toEqual([1, 0]);
        const [input] = await inputsOf(mine);
        expect(input).toMatchObject({ subjectId: id });
        expect(input!.data).toEqual({ sessionId: id, to: "done" });
      }
    );

    it("a step it moves to is named only when its playbook, one the space has, declares it", async () => {
      const type = "focus_session.stage_changed.completed";
      const mine = await automation({
        filters: {},
        config: { eventPattern: type },
      });
      const playbook = async (space: string | null) => {
        const id = randomUUID();
        await q(
          `insert into playbooks (id, name, workspace_id, created_by, stages) values ($1, 'Offsite', $2, $3, '[{"key":"prep"}]'::jsonb)`,
          [id, space, PERSON]
        );
        return id;
      };
      const id = await session([]);
      for (const [playbookId, toStage] of [
        [await playbook(WS), "prep"],
        [await playbook(WS), "lake-house"],
        [await playbook(randomUUID()), "prep"],
        [null, "prep"],
      ])
        await handleAutomationTriggerMatch({
          data: {
            eventType: type,
            subjectId: id,
            userId: PERSON,
            workspaceId: WS,
            eventId: randomUUID(),
            data: { sessionId: id, playbookId, toStage },
          } as never,
        });
      const steps = (await inputsOf(mine)).map(
        (input) => (input.data as { toStage?: string }).toStage ?? null
      );
      expect(steps.sort()).toEqual([null, null, null, "prep"].sort());
    });

    it("a goal's event follows who reads the goal", async () => {
      const type = "track.signal.completed";
      const config = { eventPattern: type };
      const mine = await automation({ filters: {}, config });
      const theirs = await automation({
        createdBy: OTHER,
        filters: {},
        config,
      });
      const [project, goal] = [randomUUID(), randomUUID()];
      await q(
        `insert into projects (id, user_id, name, status) values ($1, $2, 'Offsite', 'active')`,
        [project, PERSON]
      );
      await q(
        `insert into project_tracks (id, project_id, user_id, name) values ($1, $2, $3, 'Book the lake house')`,
        [goal, project, PERSON]
      );
      const signals = (days: number) =>
        handleAutomationTriggerMatch({
          data: {
            eventType: type,
            subjectId: goal,
            userId: PERSON,
            workspaceId: WS,
            eventId: randomUUID(),
            data: {
              subjectId: goal,
              signal: "late",
              headline: `Book the lake house is ${days} days late`,
            },
          } as never,
        });
      await signals(1);
      expect([fired(mine), fired(theirs)]).toEqual([1, 0]);
      expect((await inputsOf(mine))[0]!.data).toEqual({
        subjectId: goal,
        signal: "late",
      });

      await q(
        `insert into project_members (id, project_id, user_id, role) values ($1, $2, $3, 'viewer')`,
        [randomUUID(), project, OTHER]
      );
      await signals(2);
      expect([fired(mine), fired(theirs)]).toEqual([2, 1]);
      expect((await inputsOf(theirs))[0]!.data).toMatchObject({
        headline: "Book the lake house is 2 days late",
      });
    });

    it("one that is gone starts nobody else's", async () => {
      const theirs = await onClose(OTHER);
      await closes(randomUUID());
      expect(fired(theirs)).toBe(0);
    });
  });

  it("one that reads the whole pod starts only on a record the pod's members read too", async () => {
    const MEMBER = randomUUID(); // on the pod, with no seat in the space
    const pod = await automation({ filters: {}, config: { readScope: "pod" } });
    const space = await automation({ filters: {} });
    await q(
      `insert into users (id, email, user_type) values ($1, 'm@x.test', 'human')`,
      [MEMBER]
    );
    await q(`insert into pod_members (user_id) values ($1)`, [MEMBER]);
    try {
      const told = async () =>
        (
          await q<{ to: string; space: string | null; text: string }>(
            `select user_id as "to", workspace_id as space, payload::text as text from event_outbox
              where type = 'automation.conversation_left_out.completed' and payload ->> 'subjectId' in ($1, $2)`,
            [pod, space]
          )
        ).rows;
      // One its own space does not all read: nothing is said.
      await announce(CREATE, await record(null), WS);
      expect(await told()).toEqual([]);
      const ofTheSpace = await record(WS);
      await announce(CREATE, ofTheSpace, WS);
      expect([fired(pod), fired(space)]).toEqual([0, 1]);
      // Its person is told, in no space, and no record is named.
      const [said, ...more] = await told();
      expect(more).toEqual([]);
      expect(said).toMatchObject({ to: PERSON, space: null });
      expect(said!.text).toMatch(/record_start/);
      expect(said!.text).toContain(pod);
      expect(said!.text).not.toContain(ofTheSpace);
      // CONTROL: once they sit in the space, they read its records.
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'viewer')`,
        [randomUUID(), WS, MEMBER]
      );
      await announce(CREATE, await record(WS), WS);
      expect([fired(pod), fired(space)]).toEqual([1, 2]);
    } finally {
      await q(`delete from pod_members where user_id = $1`, [MEMBER]);
    }
  });

  it("starts its person's automation in no space, and in a space where they are alone", async () => {
    const noSpace = await automation({ workspaceId: null, filters: {} });
    await announce(CREATE, await record(null), null);
    expect(fired(noSpace)).toBe(1);

    const ALONE = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Mine', $2, '{}'::jsonb)`,
      [ALONE, PERSON]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), ALONE, PERSON]
    );
    const alone = await automation({ workspaceId: ALONE, filters: {} });
    await announce(CREATE, await record(null), ALONE);
    expect(fired(alone)).toBe(1);
  });

  it("moved to the trash, starts another member's automation only on a record they read", async () => {
    const DELETE = "entity.delete.completed";
    const theirs = await automation({
      createdBy: OTHER,
      filters: {},
      config: { eventPattern: DELETE },
    });
    const trashed = async (workspaceId: string | null) => {
      const id = await record(workspaceId);
      await q(`update entities set deleted_at = now() where id = $1`, [id]);
      return id;
    };
    await announce(DELETE, await trashed(null), WS);
    expect(fired(theirs)).toBe(0);
    // A record of the space in the trash still starts it: the read floor
    // keeps a deleted record readable to who read it.
    await announce(DELETE, await trashed(WS), WS);
    expect(fired(theirs)).toBe(1);
  });

  it("an owner who lost their seat is not skipped in silence: the automation is paused, no run holds the record", async () => {
    const GONE = randomUUID(); // owns an automation of the space, no seat left
    await q(
      `insert into users (id, email, user_type) values ($1, 'g@x.test', 'human')`,
      [GONE]
    );
    const gone = await automation({ createdBy: GONE, filters: {} });
    const seated = await automation({ createdBy: OTHER, filters: {} });
    const id = await record(null);
    await handleAutomationTriggerMatch({
      data: {
        eventType: CREATE,
        subjectId: id,
        userId: PERSON,
        workspaceId: WS,
        data: { entityId: id, profileSlug: "task", title: "Quarterly plan" },
      } as never,
    });

    expect([fired(seated), fired(gone)]).toEqual([0, 0]);
    const { rows } = await q<{ id: string; status: string; error: string }>(
      `select id, status, error_message as error from automations where id in ($1, $2)`,
      [gone, seated]
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(gone)).toMatchObject({
      status: "paused",
      error: AUTOMATION_OWNER_LEFT_SPACE,
    });
    expect(byId.get(seated)?.status).toBe("active");
    // Nothing of the record is kept: no run, no claim.
    const kept = await q<{ n: number }>(
      `select (select count(*) from automation_runs) + (select count(*) from automation_claims) as n`
    );
    expect(Number(kept.rows[0]!.n)).toBe(0);
    const stored = await q<{ row: unknown }>(
      `select to_jsonb(a) as row from automations a`
    );
    expect(JSON.stringify(stored.rows)).not.toContain("Quarterly plan");
  });

  it("one in no space: its person removed from the pod, it is paused; with no place on it, it only starts nothing", async () => {
    const GONE = randomUUID();
    const BETWEEN = randomUUID();
    await q(
      `insert into users (id, email, user_type) values ($1, 'g@x.test', 'human'), ($2, 'b@x.test', 'human')`,
      [GONE, BETWEEN]
    );
    await q(
      `insert into events (id, subject_type, subject_id, type, "timestamp", user_id, data)
         values ($1, 'workspaceMember', $2, 'workspaceMember.removeFromPod.completed', now(), $3, '{"errors":[]}')`,
      [randomUUID(), GONE, PERSON]
    );
    const everywhere = (createdBy: string) =>
      automation({
        createdBy,
        workspaceId: null,
        filters: {},
        config: { audience: "everyone" },
      });
    const gone = await everywhere(GONE);
    const between = await everywhere(BETWEEN);
    const here = await everywhere(OTHER);
    const states = async () =>
      Object.fromEntries(
        (
          await q<{ id: string; status: string; error: string | null }>(
            `select id, status, error_message as error from automations`
          )
        ).rows.map((r) => [r.id, [r.status, r.error]])
      );
    // An event in no space starts nobody else's automation, so it asks nothing.
    await announce(CREATE, await record(null), null);
    expect([fired(gone), fired(between), fired(here)]).toEqual([0, 0, 0]);
    expect((await states())[gone]).toEqual(["active", null]);

    // Asked of a record everybody in its space reads.
    const id = await record(WS);
    const kept = async () =>
      (
        await dropNotReadingTheRecord(
          [
            { id: gone, createdBy: GONE, workspaceId: null },
            { id: between, createdBy: BETWEEN, workspaceId: null },
            { id: here, createdBy: OTHER, workspaceId: null },
          ],
          [PERSON],
          id
        )
      ).map((a) => a.id);
    // A failed read stops the event, and pauses nothing.
    await q(`alter table pod_members rename to pod_members_away`);
    try {
      await expect(kept()).rejects.toThrow();
    } finally {
      await q(`alter table pod_members_away rename to pod_members`);
    }
    expect((await states())[gone]).toEqual(["active", null]);

    expect(await kept()).toEqual([here]);
    expect(await states()).toEqual({
      [gone]: ["paused", AUTOMATION_OWNER_LEFT_POD],
      [between]: ["active", null],
      [here]: ["active", null],
    });
  });

  it("the space's own named owner holds no member row and still counts as seated", async () => {
    const OWNS = randomUUID(); // owns a space by name, holds no member row in it
    const THEIRS_WS = randomUUID();
    await q(
      `insert into users (id, email, user_type) values ($1, 'n@x.test', 'human')`,
      [OWNS]
    );
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Theirs', $2, '{}'::jsonb)`,
      [THEIRS_WS, OWNS]
    );
    const theirs = await automation({
      createdBy: OWNS,
      workspaceId: THEIRS_WS,
      filters: {},
    });
    await announce(CREATE, await record(THEIRS_WS), THEIRS_WS);
    expect(fired(theirs)).toBe(1);
    const { rows } = await q<{ status: string }>(
      `select status from automations where id = $1`,
      [theirs]
    );
    expect(rows[0]?.status).toBe("active");
  });

  describe("a message: the conversation decides, not the record it is filed on", () => {
    const MESSAGE = "external_message.received.completed";
    const conversation = async (
      type: "group" | "thread",
      space: string = WS
    ) => {
      const id = randomUUID();
      await q(
        `insert into channels (id, user_id, workspace_id, title, channel_type, status, metadata)
         values ($1, $2, $3, 'c', $4, 'active', '{}'::jsonb)`,
        [id, PERSON, space, type]
      );
      return id;
    };
    const arrives = (
      contact: string,
      channelId: string | undefined,
      space: string = WS
    ) =>
      handleAutomationTriggerMatch({
        data: {
          eventType: MESSAGE,
          // As the recorder owes it: the record the conversation is filed on.
          subjectId: contact,
          userId: PERSON,
          workspaceId: space,
          eventId: randomUUID(),
          data: {
            entityId: contact,
            channelId,
            content: "hello",
            participantName: "Ada",
            // Fields of the record, which no message carries.
            title: "Record title",
            profileSlug: "task",
            properties: { stage: "won" },
          },
        } as never,
      });
    /** Everything kept of an automation's one run: its row, and its claim. */
    const kept = async (automationId: string) => {
      const { rows } = await q<{
        input: Record<string, unknown>;
        subject: string | null;
        all: unknown;
      }>(
        `select r.trigger_payload as input, r.subject_entity_id as subject,
                jsonb_build_array(to_jsonb(r), (select jsonb_agg(to_jsonb(c)) from automation_claims c where c.owner_run_id = r.id)) as all
         from automation_runs r where r.automation_id = $1`,
        [automationId]
      );
      expect(rows).toHaveLength(1);
      return { ...rows[0]!, text: JSON.stringify(rows[0]!.all) };
    };
    const onMessage = (createdBy: string) =>
      automation({
        createdBy,
        filters: {},
        config: { eventPattern: "message.received" },
      });

    it("shared with the space, on a contact the colleague cannot read: theirs starts, handed the message and no contact", async () => {
      const theirs = await onMessage(OTHER);
      const contact = await record(null);
      const channelId = await conversation("group");
      await arrives(contact, channelId);
      expect(fired(theirs)).toBe(1);

      const run = await kept(theirs);
      expect(run.text).not.toContain(contact);
      expect(run.text).not.toMatch(/Record title|profileSlug|won/);
      expect(run.subject).toBeNull();
      expect(run.input).toMatchObject({
        subjectId: channelId,
        recordWithheld: true,
        data: { channelId, content: "hello", participantName: "Ada" },
        message: { channelId, content: "hello", participant: "Ada" },
      });
    });

    it("on a contact everybody in the space reads, each is handed it whole; on one they do not, nobody's run there names it", async () => {
      const mine = await onMessage(PERSON);
      const theirs = await onMessage(OTHER);
      const shared = await record(WS);
      const own = await record(null);
      const channelId = await conversation("group");
      const whole = (contact: string) => ({
        subject: contact,
        input: {
          subjectId: contact,
          data: {
            entityId: contact,
            title: "Record title",
            properties: { stage: "won" },
          },
          message: { entityId: contact },
        },
      });

      await arrives(shared, channelId);
      for (const id of [mine, theirs]) {
        const run = await kept(id);
        expect(run).toMatchObject(whole(shared));
        expect(run.input).not.toHaveProperty("recordWithheld");
      }

      await h.client!.exec(
        "delete from automation_runs; delete from automation_claims;"
      );
      await arrives(own, channelId);
      const run = await kept(mine);
      expect(run.text).not.toContain(own);
      expect(run.subject).toBeNull();
      expect(run.input).toMatchObject({
        subjectId: channelId,
        recordWithheld: true,
        data: { content: "hello" },
      });

      // CONTROL: where its person is alone, their run is handed it whole.
      const ALONE = randomUUID();
      await q(
        `insert into workspaces (id, name, owner_id, settings) values ($1, 'Mine', $2, '{}'::jsonb)`,
        [ALONE, PERSON]
      );
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
        [randomUUID(), ALONE, PERSON]
      );
      const alone = await automation({
        workspaceId: ALONE,
        filters: {},
        config: { eventPattern: "message.received" },
      });
      await arrives(own, await conversation("thread", ALONE), ALONE);
      const theirOwn = await kept(alone);
      expect(theirOwn).toMatchObject(whole(own));
      expect(theirOwn.input).not.toHaveProperty("recordWithheld");
    });

    it("a message event no conversation rule judges follows its record: a private one starts nobody's", async () => {
      const type = "channel_message.created.completed";
      const config = { eventPattern: type };
      const mine = await automation({ filters: {}, config });
      const theirs = await automation({
        createdBy: OTHER,
        filters: {},
        config,
      });
      const channelId = await conversation("group");
      const arrivesOn = (entityId: string) =>
        handleAutomationTriggerMatch({
          data: {
            eventType: type,
            subjectId: randomUUID(),
            userId: PERSON,
            workspaceId: WS,
            data: { entityId, channelId, messageRole: "user" },
          } as never,
        });
      await arrivesOn(await record(null));
      expect([fired(mine), fired(theirs)]).toEqual([0, 0]);
      // CONTROL: on a record of the space, the same event starts both.
      await arrivesOn(await record(WS));
      expect([fired(mine), fired(theirs)]).toEqual([1, 1]);
    });

    it("CONTROL: a conversation only its person reads starts nobody's, as before", async () => {
      const theirs = await onMessage(OTHER);
      const mine = await onMessage(PERSON);
      await arrives(await record(null), await conversation("thread"));
      expect([fired(theirs), fired(mine)]).toEqual([0, 0]);
    });

    it("naming no conversation, on a private record: a colleague's does not start", async () => {
      const theirs = await onMessage(OTHER);
      await arrives(await record(null), undefined);
      expect(fired(theirs)).toBe(0);
    });
  });

  it("reaching every space (a role attach), starts no automation of a space where others do not read it", async () => {
    const mine = await automation({
      filters: {},
      config: { eventPattern: ATTACH },
    });
    const theirs = await automation({
      createdBy: OTHER,
      filters: {},
      config: { eventPattern: ATTACH },
    });
    await announce(ATTACH, await record(null), null);
    expect([fired(mine), fired(theirs)]).toEqual([0, 0]);
    // CONTROL: a record of the space, the same event, starts both.
    await announce(ATTACH, await record(WS), null);
    expect([fired(mine), fired(theirs)]).toEqual([1, 1]);
  });
});
