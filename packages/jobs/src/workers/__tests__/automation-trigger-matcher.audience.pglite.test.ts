/**
 * A POD-WIDE automation answers to its PERSON (decision 782c862e, founder
 * 2026-11-16; finding 54095e11).
 *
 * The defect: the pod-wide branch matched `automations.created_by = <event
 * userId>`. An agent-authored automation stores the AGENT as `created_by`, and
 * a fact recorded by another automation carries THAT automation's owning agent
 * as its userId — so agent ≠ agent ≠ person and nothing ever fired: the two
 * "Fix a finding" automations (3640f738 PR merged → merged, 2261b04b deployed →
 * verified, both by agent c340f738) sat active for nine days at runCount 0
 * while agent 0e0403a8's dev-loop automation recorded every `dev.pr_merged`.
 *
 * Proved through the REAL `handleAutomationTriggerMatch` against PGlite (the
 * real users / automations / workspace tables, the real
 * `podWideAutomationAnswersTo` SQL, the real `actorsOfSamePerson`):
 *   (a) an agent-authored pod-wide automation fires on an event by its person;
 *   (b) it fires on an event by ANOTHER agent of the same person (the
 *       finding's exact shape: 3640f738's config, a `dev.pr_merged` fact
 *       recorded by a second agent of the same person);
 *   (c) with audience `me` (the default) it does NOT fire on another person's
 *       event;
 *   (d) with audience `everyone` it DOES fire on another member's event, in a
 *       space its person can see — and not in a space its person cannot see
 *       (no data access widens);
 *   (e) an event by an agent nobody owns resolves to no person: fails closed.
 *
 * Stubbed (seams with their own suites): the pg-boss transport (captured), the
 * process engine (`syncProcessOnEvent`). What this does NOT cover: the executor
 * running the dispatched job; the dry-run half is
 * `services/rules/dry-run.audience.pglite.test.ts` in @synap/api.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  sent: [] as Array<{ queue: string; automationId: string }>,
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
vi.mock("@synap/events", () => ({
  getBoss: () => ({
    send: async (queue: string, payload: { automationId: string }) => {
      h.sent.push({ queue, automationId: payload.automationId });
      return "job-id";
    },
  }),
}));
// Who reads the record is asked of the rule the API registers, which has its
// own suite on records that exist (`creation-field-filters.pglite.test.ts`,
// @synap/api). Here nobody else is asked: these rows judge WHERE it may run.
vi.mock("../entity-query-scope.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../entity-query-scope.js")>()),
  runReaders: async () => null,
}));
vi.mock("../../utils/process-sync.js", () => ({
  syncProcessOnEvent: async () => undefined,
}));

import { is, SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { handleAutomationTriggerMatch } from "../automation-trigger-matcher.js";
import {
  executeClaimStep,
  executeEntityReadStep,
  executeRelatedEntitiesStep,
} from "../steps/entity-lookup.js";
import {
  AUTOMATION_WRITE_NEEDS_SPACE,
  decideAutomationWrite,
} from "../../utils/automation-governance.js";
import { reactionUsedIn } from "@synap-core/types/automations";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function sqlDefault(d: unknown): string {
  if (is(d, SQL)) {
    return (d as SQL).queryChunks
      .map((c) => {
        const v = (c as { value?: unknown }).value;
        return Array.isArray(v) ? v.join("") : "";
      })
      .join("");
  }
  if (typeof d === "string") return `'${d.replace(/'/g, "''")}'`;
  if (typeof d === "number" || typeof d === "boolean") return String(d);
  if (d && typeof d === "object") return `'${JSON.stringify(d)}'::jsonb`;
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]")
      ? t
      : BASIC.test(t)
        ? t.replace(/\(.*\)/, "")
        : "text";
    const def =
      !c.hasDefault ||
      (c.default !== null &&
        typeof c.default === "object" &&
        !is(c.default, SQL) &&
        !/^json/.test(type))
        ? ""
        : sqlDefault(c.default);
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def ? ` default ${def}` : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** The space the dev-loop facts land in (Builder, on the live pod). */
const WS = "22222222-2222-4222-8222-222222222222";
/** A space the automation's person is NOT a member of. */
const WS_FOREIGN = "33333333-3333-4333-8333-333333333333";
/** The person (the founder). */
const PERSON = "44444444-4444-4444-8444-444444444444";
/** The agent that AUTHORED the automation (c340f738 on the live pod). */
const AUTHOR_AGENT = "55555555-5555-4555-8555-555555555555";
/** Another agent of the same person, recording the fact (0e0403a8). */
const RECORDER_AGENT = "66666666-6666-4666-8666-666666666666";
/** Another pod member. */
const OTHER = "77777777-7777-4777-8777-777777777777";
/** An agent nobody owns. */
const ORPHAN_AGENT = "88888888-8888-4888-8888-888888888888";

/** 3640f738's trigger + flow shape (the guard + session_update), verbatim. */
const PR_MERGED_FLOW = {
  nodes: [
    {
      id: "t",
      type: "trigger",
      data: { triggerType: "event", config: { eventPattern: "dev.pr_merged" } },
    },
    {
      id: "to-merged",
      type: "output",
      data: { outputType: "session_update", config: {} },
    },
  ],
  edges: [{ id: "e1", source: "t", target: "to-merged" }],
};

async function podWideAutomation(
  triggerConfig: Record<string, unknown>,
  createdBy = AUTHOR_AGENT
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, success_count, failure_count, run_count, version, metadata, state)
     values ($1, NULL, $2, $3, 'event', $4::jsonb, $5::jsonb, 'active', 0, 0, 0, 1, '{}'::jsonb, '{}'::jsonb)`,
    [
      id,
      createdBy,
      `rule-${id}`,
      JSON.stringify(triggerConfig),
      JSON.stringify(PR_MERGED_FLOW),
    ]
  );
  return id;
}

/** A `dev.pr_merged` fact as `recordObservation` emits it: userId = the recorder. */
const prMerged = (userId: string, workspaceId: string = WS) =>
  handleAutomationTriggerMatch({
    data: {
      eventType: "dev.pr_merged",
      subjectId: randomUUID(),
      userId,
      workspaceId,
      eventId: randomUUID(),
      data: {
        sessionId: randomUUID(),
        intoDefault: true,
        repo: "Synap-core/backend",
        number: 1,
      },
    } as never,
  });

const fired = (automationId: string) =>
  h.sent.filter(
    (s) => s.queue === "automation-execute" && s.automationId === automationId
  ).length;

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value as PgTable));
  }
  // The exactly-once key (migration 0202): a NULL space is one space in it.
  await h.client!.exec(
    "create unique index automation_claims_uniq on automation_claims (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), namespace, claim_key)"
  );
}, 120_000);

beforeEach(async () => {
  h.sent.length = 0;
  await h.client!.exec(
    "delete from automations; delete from playbook_automations; delete from focus_sessions; delete from entities; delete from relations; delete from automation_runs; delete from automation_claims; delete from users; delete from workspace_members; delete from workspaces;"
  );
  await q(
    `insert into users (id, email, user_type) values ($1, 'p@x.test', 'human'), ($2, 'o@x.test', 'human')`,
    [PERSON, OTHER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values
       ($1, 'a@x.test', 'agent', $3), ($2, 'r@x.test', 'agent', $3), ($4, 'z@x.test', 'agent', NULL)`,
    [AUTHOR_AGENT, RECORDER_AGENT, PERSON, ORPHAN_AGENT]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Builder', $3, '{}'::jsonb), ($2, 'Theirs', $4, '{}'::jsonb)`,
    [WS, WS_FOREIGN, PERSON, OTHER]
  );
  // PERSON and OTHER share WS; WS_FOREIGN is OTHER's alone.
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       ($1, $3, $5, 'owner'), ($2, $3, $6, 'editor'), ($4, $7, $6, 'owner')`,
    [randomUUID(), randomUUID(), WS, randomUUID(), PERSON, OTHER, WS_FOREIGN]
  );
});

describe("a pod-wide automation answers to its person", () => {
  it("(a) fires an agent-authored automation on an event by its person", async () => {
    const auto = await podWideAutomation({ eventPattern: "dev.pr_merged" });
    await prMerged(PERSON);
    expect(fired(auto)).toBe(1);
  });

  it("(b) fires it on a fact recorded by ANOTHER agent of the same person (finding 54095e11)", async () => {
    // 3640f738's exact config: no audience → the default `me`.
    const auto = await podWideAutomation({ eventPattern: "dev.pr_merged" });
    await prMerged(RECORDER_AGENT);
    expect(fired(auto)).toBe(1);
  });

  it("(c) audience `me` does NOT fire on another person's event", async () => {
    const implicit = await podWideAutomation({ eventPattern: "dev.pr_merged" });
    const explicit = await podWideAutomation({
      eventPattern: "dev.pr_merged",
      audience: "me",
    });
    await prMerged(OTHER);
    expect(fired(implicit)).toBe(0);
    expect(fired(explicit)).toBe(0);
  });

  it("(d) audience `everyone` fires on another member's event in a space its person can see", async () => {
    const auto = await podWideAutomation({
      eventPattern: "dev.pr_merged",
      audience: "everyone",
    });
    await prMerged(OTHER, WS);
    expect(fired(auto)).toBe(1);
  });

  it("(d') audience `everyone` does NOT run in a space its person cannot see", async () => {
    const auto = await podWideAutomation({
      eventPattern: "dev.pr_merged",
      audience: "everyone",
    });
    await prMerged(OTHER, WS_FOREIGN);
    expect(fired(auto)).toBe(0);
    // CONTROL: the same event in the shared space does fire it.
    await prMerged(OTHER, WS);
    expect(fired(auto)).toBe(1);
  });

  it("(e) an event by an agent nobody owns resolves to no person (fails closed)", async () => {
    const auto = await podWideAutomation({ eventPattern: "dev.pr_merged" });
    await prMerged(ORPHAN_AGENT);
    expect(fired(auto)).toBe(0);
  });

  it("a pod-wide rule a space's views do not show (reactionUsedIn) still FIRES in that space", async () => {
    // It watches no kind and is scoped to nothing in the space, so the
    // space's map and process list hide it (it belongs to the pod view) …
    const triggerConfig = {
      eventPattern: "dev.pr_merged",
      filters: { repo: "Synap-core/backend" },
    };
    const auto = await podWideAutomation(triggerConfig);
    expect(
      reactionUsedIn(
        {
          workspaceId: null,
          status: "active",
          triggerType: "event",
          triggerConfig,
        },
        {
          workspaceId: WS,
          declaredKinds: new Set(),
          homedProjectIds: new Set(),
          homedEntityIds: new Set(),
          homedChannelIds: new Set(),
        }
      )
    ).toBeNull();
    // … and the matcher, which never reads that rule, fires it there.
    await prMerged(PERSON, WS);
    expect(fired(auto)).toBe(1);
  });

  it("a person's OWN automation still fires on their own event (the pre-decision case)", async () => {
    const auto = await podWideAutomation(
      { eventPattern: "dev.pr_merged" },
      PERSON
    );
    await prMerged(PERSON);
    expect(fired(auto)).toBe(1);
  });
});

/** An event automation of one space, or of all (`workspaceId` null). */
async function eventAutomation(input: {
  eventPattern: string;
  workspaceId?: string | null;
  createdBy?: string;
  config?: Record<string, unknown>;
}): Promise<string> {
  const id = await podWideAutomation(
    { eventPattern: input.eventPattern, ...input.config },
    input.createdBy ?? PERSON
  );
  await q(`update automations set workspace_id = $2 where id = $1`, [
    id,
    input.workspaceId ?? null,
  ]);
  return id;
}

const noSpace = (
  eventType: string,
  extra: Record<string, unknown> = {},
  userId = PERSON
) =>
  handleAutomationTriggerMatch({
    data: {
      eventType,
      subjectId: randomUUID(),
      userId,
      workspaceId: null,
      data: { profileSlug: "note" },
      ...extra,
    } as never,
  });

const CREATE = "entity.create.completed";

describe("a thing that belongs to no space", () => {
  it("starts its person's all-spaces automation once, in no space", async () => {
    const auto = await eventAutomation({ eventPattern: CREATE });
    const subjectId = randomUUID();
    await noSpace(CREATE, { subjectId });
    await noSpace(CREATE, { subjectId }); // redelivered
    expect(fired(auto)).toBe(1);
    const { rows } = await q<{ workspace_id: string | null }>(
      `select workspace_id from automation_runs where status = 'running'`
    );
    expect(rows).toEqual([{ workspace_id: null }]);
  });

  it("does not start a single-space automation", async () => {
    const auto = await eventAutomation({
      eventPattern: CREATE,
      workspaceId: WS,
    });
    await noSpace(CREATE);
    expect(fired(auto)).toBe(0);
    // CONTROL: the same thing in that space does.
    await noSpace(CREATE, { workspaceId: WS });
    expect(fired(auto)).toBe(1);
  });

  it("does not start one composed into the session's playbook either", async () => {
    const auto = await eventAutomation({
      eventPattern: CREATE,
      workspaceId: WS,
    });
    const playbookId = randomUUID();
    const sessionId = randomUUID();
    await q(`insert into focus_sessions (id, playbook_id) values ($1, $2)`, [
      sessionId,
      playbookId,
    ]);
    await q(
      `insert into playbook_automations (playbook_id, automation_id) values ($1, $2)`,
      [playbookId, auto]
    );
    await noSpace(CREATE, { sessionId });
    expect(fired(auto)).toBe(0);
    // CONTROL: in its space, the same event does start it.
    await noSpace(CREATE, { sessionId, workspaceId: WS });
    expect(fired(auto)).toBe(1);
  });

  it("never starts another member's all-spaces automation, `everyone` included", async () => {
    const theirs = await eventAutomation({
      eventPattern: CREATE,
      createdBy: OTHER,
    });
    const everyone = await eventAutomation({
      eventPattern: CREATE,
      createdBy: OTHER,
      config: { audience: "everyone" },
    });
    await noSpace(CREATE);
    expect(fired(theirs)).toBe(0);
    expect(fired(everyone)).toBe(0);
    // CONTROL: their own thing starts both.
    await noSpace(CREATE, {}, OTHER);
    expect(fired(theirs)).toBe(1);
    expect(fired(everyone)).toBe(1);
  });

  it("a synced one starts only an automation that opted in", async () => {
    const plain = await eventAutomation({ eventPattern: CREATE });
    const optedIn = await eventAutomation({
      eventPattern: CREATE,
      config: { includeSyncOrigin: true },
    });
    await noSpace(CREATE, { origin: "sync" });
    expect(fired(plain)).toBe(0);
    expect(fired(optedIn)).toBe(1);
  });

  it("an inbound message that names no conversation starts nothing", async () => {
    // A conversation from outside is its owner's: one the message does not
    // name cannot be shown to be shared with the space
    // (`dropUnsharedConversation`; a named one: automation-reads-its-persons-
    // conversations).
    const spaced = await eventAutomation({
      eventPattern: "external_message.received.completed",
      workspaceId: WS,
    });
    await noSpace("external_message.received.completed", {});
    expect(fired(spaced)).toBe(0);
  });

  it.each([
    ["a role attach", "entity_facet.attach.completed", {}],
    ["a pod-wide subject", CREATE, { podWideSubject: true }],
    ["an observation", "dev.pr_merged", {}],
  ])("%s still reaches a space's automation", async (_name, type, extra) => {
    const spaced = await eventAutomation({
      eventPattern: type,
      workspaceId: WS,
    });
    await noSpace(type, extra);
    expect(fired(spaced)).toBe(1);
  });
});

describe("a run in no space", () => {
  async function record(userId: string, workspaceId: string | null) {
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, $3, 'note', 't', '{}'::jsonb)`,
      [id, userId, workspaceId]
    );
    return id;
  }
  const context = { trigger: {}, steps: {} } as never;
  const read = (entityId: string) =>
    executeEntityReadStep({ entityId }, context, null, PERSON);

  it("reads only its owner's no-space records", async () => {
    const mine = await record(PERSON, null);
    const spaced = await record(PERSON, WS);
    const theirs = await record(OTHER, null);
    await expect(read(mine)).resolves.toMatchObject({ entity: { id: mine } });
    await expect(read(spaced)).rejects.toThrow("not visible");
    await expect(read(theirs)).rejects.toThrow("not visible");

    for (const target of [spaced, theirs]) {
      await q(
        `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type) values ($1, $2, NULL, $3, $4, 'related_to')`,
        [randomUUID(), PERSON, mine, target]
      );
    }
    await expect(
      executeRelatedEntitiesStep({ entityId: mine }, context, null, PERSON)
    ).resolves.toEqual({ entities: [], relations: [], count: 0 });
  });

  it("claims a key once", async () => {
    const claim = (runId: string) =>
      executeClaimStep({ namespace: "n", key: "k" }, context, null, runId);
    await expect(claim(randomUUID())).resolves.toMatchObject({ claimed: true });
    await expect(claim(randomUUID())).resolves.toMatchObject({
      claimed: false,
    });
  });

  it("refuses a record write with a reason a person can act on", async () => {
    await expect(
      decideAutomationWrite({
        ownerId: PERSON,
        workspaceId: null,
        subjectType: "entity",
        action: "create",
        data: {},
      })
    ).resolves.toEqual({
      verdict: "denied",
      reason: AUTOMATION_WRITE_NEEDS_SPACE,
    });
  });
});

describe("a decided personal request", () => {
  const decided = async (targetType: string, space = WS) => {
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data, subject_user_id, created_by)
       values ($1, $2, $3, $4, 'x.send', 'approved', '{}'::jsonb, $5, $5)`,
      [id, space, targetType, randomUUID(), PERSON]
    );
    await handleAutomationTriggerMatch({
      data: {
        eventType: "proposal.approved.completed",
        subjectId: id,
        userId: PERSON,
        workspaceId: space,
        eventId: randomUUID(),
        data: { proposalStatus: "approved" },
      } as never,
    });
  };
  const rule = (workspaceId: string | null, createdBy: string) =>
    eventAutomation({
      eventPattern: "proposal.approved.completed",
      workspaceId,
      createdBy,
      config: { audience: "everyone" },
    });

  it("starts its person's own automations, never a space's or a colleague's", async () => {
    const spaces = await rule(WS, PERSON);
    const colleagues = await rule(null, OTHER);
    const own = await rule(null, AUTHOR_AGENT);
    const count = () => [spaces, colleagues, own].map(fired);
    await decided("messaging");
    expect(count()).toEqual([0, 0, 1]);
    // CONTROL: an ordinary request starts all three.
    await decided("entity");
    expect(count()).toEqual([1, 1, 2]);
  });

  it("starts the rules of a space only that person reads, until somebody joins", async () => {
    const home = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'Home',$2,'{}'::jsonb)`,
      [home, PERSON]
    );
    const join = (user: string) =>
      q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
        [randomUUID(), home, user]
      );
    await join(PERSON);
    // Their agent there reads as them.
    await join(AUTHOR_AGENT);
    const homes = await rule(home, PERSON);
    await decided("messaging", home);
    expect(fired(homes)).toBe(1);
    await join(OTHER);
    await decided("messaging", home);
    expect(fired(homes)).toBe(1);
    // CONTROL: an ordinary request starts it, whoever reads there.
    await decided("entity", home);
    expect(fired(homes)).toBe(2);
  });
});
