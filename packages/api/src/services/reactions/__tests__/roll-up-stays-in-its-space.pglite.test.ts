/**
 * A ROLL-UP MOVES RECORDS, SO IT ASKS EACH SPACE IT TOUCHES — end to end on
 * PGlite, through the real doors.
 *
 *  - Declaring: a roll-up declared on a link (`metadata.reactions`) moves
 *    records of the PARENT kind wherever they live, so `profileRelations.link`
 *    (the tRPC door, real middleware, real gate `assertProfileSchemaWrite`)
 *    asks for the editor level on that kind's schema. A pod-wide kind's is the
 *    pod admin's: an editor of one space cannot declare a roll-up onto it, and
 *    nothing is stored; the pod admin can.
 *  - Removing: unlinking a link that declares a roll-up
 *    (`profileRelations.unlink`) takes that kind's rule away, so it asks the
 *    same: an admin of one space cannot remove a roll-up onto a pod-wide
 *    kind (the link stays); the same admin unlinks a link that declares
 *    none, and the pod admin removes the roll-up.
 *  - Applying: a declared rule belongs to its relation's space
 *    (`reactionRuleScope`). The reactor (`handleReactions`, the one job) and
 *    the `roll_up` effect move a parent in that space and never one in
 *    another space: a roll-up rule acts within its own space.
 *
 * Real: the tRPC router and its middleware, the schema write gate, the
 * status door, the outbox, the reactor's job and guards, the declared source,
 * the effect. Stubbed: post-commit delivery only (as roll-up.pglite.test.ts).
 *
 * NEGATIVE CONTROL: with `assertRelationReactionsWrite` taken out of
 * `linkProfileRelation`, the first test below fails; taken out of
 * `profileRelations.unlink`, the first removal test fails; with the space
 * filter taken out of `parentsOf` (`roll-up-effect.ts`), the roll-up space
 * test fails.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction's body on the handle.
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  await h.init();
  const sql = Object.assign(
    () => {
      throw new Error("tagged sql is not available in this suite");
    },
    {
      unsafe: async (text: string, params: unknown[] = []) =>
        (await h.client!.query(text, params)).rows,
    }
  );
  const EventRepository = actual.EventRepository as new (s: unknown) => {
    append: (e: unknown) => Promise<unknown>;
  };
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    eventRepository: new EventRepository(sql),
    sql,
    registerIdentitySignals: async () => undefined,
  };
});
vi.mock("../../agent-identity-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAgentFocusProjectId: async () => null,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../utils/ai-feedback-events.js", () => ({
  emitAiDecision: vi.fn(async () => undefined),
}));
vi.mock("../../focus-sessions/ensure-session-channel.js", () => ({
  ensureSessionChannel: vi.fn(async () => null),
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));

import type { AnyTransitionPayload } from "@synap-core/types/lifecycle";
import {
  registerReactionSource,
  resetReactionRegistryForTests,
} from "@synap/jobs/utils/reactions.js";
import {
  registerReactionEffect,
  resetReactionEffectsForTests,
} from "@synap/jobs/utils/reaction-effects.js";
import { handleReactions } from "@synap/jobs/workers/reactions.js";
import { moveStatus } from "../../lifecycle/move-status.js";
import { rollUpReactionEffect } from "../roll-up-effect.js";
import { relationReactionSource } from "../relation-reactions.js";
import { registerInertProposalRules } from "../../../__tests__/inert-proposal-rules.js";
import { profileRelationsRouter } from "../../../routers/profile-relations.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const migration = (f: string) =>
  readFileSync(
    fileURLToPath(
      new URL(`../../../../../database/migrations/${f}`, import.meta.url)
    ),
    "utf-8"
  );

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

// People: an editor of space A, an admin of space A, the owner of space B,
// the pod admin.
const EDITOR_A = randomUUID();
const ADMIN_A = randomUUID();
const OWNER_B = randomUUID();
const ADMIN = randomUUID();
const WS_A = randomUUID();
const WS_B = randomUUID();
const WS_POD_ADMIN = randomUUID();

// Two pod-wide kinds: a task is part of a milestone.
const TASK = randomUUID();
const MILESTONE = randomUUID();
// Space A's own kind: a step of a milestone.
const STEP = randomUUID();
const TASK_STATUS = randomUUID();
const MILESTONE_STATUS = randomUUID();
// Relation types made in space A: one for the declaring door, one whose
// link carries a roll-up from the start.
const A_LINKS_TO = randomUUID();
const A_PART_OF = randomUUID();

const SLUG: Record<string, string> = {
  [TASK]: "task_status",
  [MILESTONE]: "milestone_status",
};
const CATEGORY: Record<string, string> = {
  todo: "open",
  finished: "done",
  planned: "open",
  running: "active",
  reached: "done",
  killed: "lost",
};

const ROLLUP_TO_KILLED = {
  reactions: [{ kind: "rollup", to: "killed", terminal: "apply" }],
};

async function thing(
  profileId: string,
  status: string,
  owner: string,
  workspaceId: string
): Promise<string> {
  const id = randomUUID();
  const type = profileId === TASK ? "task" : "milestone";
  await q(
    `insert into entities (id, user_id, type, profile_id, title, workspace_id, status, status_category, properties, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, now(), now())`,
    [
      id,
      owner,
      type,
      profileId,
      `A ${type}`,
      workspaceId,
      status,
      CATEGORY[status],
      JSON.stringify({ [SLUG[profileId]!]: status }),
    ]
  );
  return id;
}

async function partOf(
  child: string,
  parent: string,
  owner: string,
  workspaceId: string
): Promise<void> {
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, source_kind, target_kind, type, metadata, created_at)
     values (gen_random_uuid(), $1, $2, $3, $4, 'entity', 'entity', 'part_of', '{}'::jsonb, now())`,
    [owner, workspaceId, child, parent]
  );
}

const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(`select status from entities where id = $1`, [
      id,
    ])
  ).rows[0]?.status;

async function move(id: string, to: string): Promise<AnyTransitionPayload> {
  const r = await moveStatus({
    entityId: id,
    to,
    actor: { kind: "system", userId: OWNER_B },
  });
  expect(r.status, JSON.stringify(r)).toBe("moved");
  return (r as { transition: AnyTransitionPayload }).transition;
}

const storedLink = async (relationDefId: string) =>
  (
    await q<{ metadata: unknown }>(
      `select metadata from profile_relations
        where source_profile_id = $1 and target_profile_id = $2 and relation_def_id = $3`,
      [TASK, MILESTONE, relationDefId]
    )
  ).rows;

const as = (userId: string) =>
  profileRelationsRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: WS_A,
  } as never);

beforeAll(async () => {
  await h.init();
  // Every table from the schema, with its keys (the link door upserts on
  // the pair's composite key).
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, name] of [
    [EDITOR_A, "Editor of A"],
    [ADMIN_A, "Admin of A"],
    [OWNER_B, "Owner of B"],
    [ADMIN, "Pod admin"],
  ] as const) {
    await q(
      `insert into users (id, name, email, user_type) values ($1, $2, $3, 'human')`,
      [id, name, `${id}@x`]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings, system_slug) values
       ($1, 'A', $4, '{}'::jsonb, null),
       ($2, 'B', $5, '{}'::jsonb, null),
       ($3, 'Pod Admin', $6, '{}'::jsonb, 'pod-admin')`,
    [WS_A, WS_B, WS_POD_ADMIN, EDITOR_A, OWNER_B, ADMIN]
  );
  for (const [ws, user, role] of [
    [WS_A, EDITOR_A, "editor"],
    [WS_A, ADMIN_A, "admin"],
    [WS_A, ADMIN, "owner"],
    [WS_B, OWNER_B, "owner"],
    [WS_POD_ADMIN, ADMIN, "owner"],
  ] as const) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), ws, user, role]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, created_at, updated_at)
     values ($1, 'task', 'Task', 'kind', 'system', 'pod', null, true, '{}'::jsonb, now(), now()),
            ($2, 'milestone', 'Milestone', 'kind', 'system', 'pod', null, true, '{}'::jsonb, now(), now())`,
    [TASK, MILESTONE]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, created_at, updated_at)
     values ($1, 'step', 'Step', 'kind', 'workspace', 'workspace', $2, true, '{}'::jsonb, now(), now())`,
    [STEP, WS_A]
  );
  const options = (keys: string[]) =>
    JSON.stringify({
      enumOptions: keys.map((key) => ({
        key,
        label: key,
        category: CATEGORY[key],
      })),
    });
  await q(
    `insert into property_defs (id, slug, value_type, constraints, created_at, updated_at)
     values ($1, 'task_status', 'enum', $2::jsonb, now(), now()),
            ($3, 'milestone_status', 'enum', $4::jsonb, now(), now())`,
    [
      TASK_STATUS,
      options(["todo", "finished"]),
      MILESTONE_STATUS,
      options(["planned", "running", "reached", "killed"]),
    ]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle)
     values ($1, $2, true), ($3, $4, true)`,
    [TASK, TASK_STATUS, MILESTONE, MILESTONE_STATUS]
  );
  await q(
    `insert into relation_defs (id, slug, display_name, workspace_id, user_id, ui_hints, is_directional, created_at, updated_at)
     values ($1, 'links_to', 'Links to', $3, $4, '{}'::jsonb, true, now(), now()),
            ($2, 'part_of', 'Part of', $3, $4, '{}'::jsonb, true, now(), now())`,
    [A_LINKS_TO, A_PART_OF, WS_A, EDITOR_A]
  );
});

beforeEach(async () => {
  await h.client!.exec(
    "delete from proposals; delete from events; delete from skills; delete from governance_rules where target_pattern = '@reversible';"
  );
  await h.client!.exec(migration("0282_governance_reversible_default.sql"));
  resetReactionRegistryForTests();
  resetReactionEffectsForTests();
  registerReactionSource(relationReactionSource);
  registerReactionEffect(rollUpReactionEffect);
  registerInertProposalRules();
  await q(`delete from profile_relations where relation_def_id = $1`, [
    A_LINKS_TO,
  ]);
});

describe("declaring a roll-up asks for the parent kind's schema", () => {
  it("an editor of one space cannot declare a roll-up onto a pod-wide kind: refused, nothing stored", async () => {
    await expect(
      as(EDITOR_A).link({
        sourceProfileId: TASK,
        targetProfileId: MILESTONE,
        relationDefId: A_LINKS_TO,
        metadata: ROLLUP_TO_KILLED,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await storedLink(A_LINKS_TO)).toEqual([]);
  });

  it("the same editor may still add the link itself (no reactions): additive, as before", async () => {
    const { link } = await as(EDITOR_A).link({
      sourceProfileId: TASK,
      targetProfileId: MILESTONE,
      relationDefId: A_LINKS_TO,
    });
    expect(link).toMatchObject({ relationDefId: A_LINKS_TO });
    expect(await storedLink(A_LINKS_TO)).toHaveLength(1);
  });

  it("the pod admin may declare it", async () => {
    await as(ADMIN).link({
      sourceProfileId: TASK,
      targetProfileId: MILESTONE,
      relationDefId: A_LINKS_TO,
      metadata: ROLLUP_TO_KILLED,
    });
    const rows = await storedLink(A_LINKS_TO);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.metadata).toMatchObject(ROLLUP_TO_KILLED);
  });
});

describe("removing a roll-up asks for the parent kind's schema", () => {
  const stepLinks = async (relationDefId: string) =>
    (
      await q<{ n: number }>(
        `select count(*)::int as n from profile_relations
          where source_profile_id = $1 and target_profile_id = $2 and relation_def_id = $3`,
        [STEP, MILESTONE, relationDefId]
      )
    ).rows[0]!.n;
  const stepLink = (relationDefId: string, metadata: object) =>
    q(
      `insert into profile_relations (source_profile_id, target_profile_id, relation_def_id, display_order, metadata)
       values ($1, $2, $3, 0, $4::jsonb)
       on conflict do nothing`,
      [STEP, MILESTONE, relationDefId, JSON.stringify(metadata)]
    );
  const unlink = (userId: string, relationDefId: string) =>
    as(userId).unlink({
      sourceProfileId: STEP,
      targetProfileId: MILESTONE,
      relationDefId,
    });

  beforeEach(async () => {
    await q(`delete from profile_relations where source_profile_id = $1`, [
      STEP,
    ]);
    // A roll-up from space A's own kind onto the pod-wide milestone, and a
    // plain link that declares none.
    await stepLink(A_LINKS_TO, ROLLUP_TO_KILLED);
    await stepLink(A_PART_OF, {});
  });

  it("an admin of one space cannot remove a roll-up onto a pod-wide kind: refused, the link stays", async () => {
    await expect(unlink(ADMIN_A, A_LINKS_TO)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await stepLinks(A_LINKS_TO)).toBe(1);
  });

  it("the same admin unlinks a link that declares no roll-up", async () => {
    await unlink(ADMIN_A, A_PART_OF);
    expect(await stepLinks(A_PART_OF)).toBe(0);
  });

  it("the pod admin removes the roll-up", async () => {
    await unlink(ADMIN, A_LINKS_TO);
    expect(await stepLinks(A_LINKS_TO)).toBe(0);
  });
});

describe("a declared roll-up moves records of its own space only", () => {
  beforeAll(async () => {
    // A roll-up on space A's relation, between two pod-wide kinds.
    await q(
      `insert into profile_relations (source_profile_id, target_profile_id, relation_def_id, display_order, metadata)
       values ($1, $2, $3, 0, $4::jsonb)`,
      [TASK, MILESTONE, A_PART_OF, JSON.stringify(ROLLUP_TO_KILLED)]
    );
  });

  it("a roll-up moves parents only in its own space", async () => {
    const milestone = await thing(MILESTONE, "running", OWNER_B, WS_B);
    const task = await thing(TASK, "todo", OWNER_B, WS_B);
    await partOf(task, milestone, OWNER_B, WS_B);

    const t = await move(task, "finished");
    const r = await handleReactions({ transitionId: t.transitionId });

    expect(r.applied).toBe(0);
    expect(r.proposed).toBe(0);
    expect(await statusOf(milestone)).toBe("running");
  });

  it("a milestone in the rule's own space is moved (the rule is live)", async () => {
    const milestone = await thing(MILESTONE, "running", EDITOR_A, WS_A);
    const task = await thing(TASK, "todo", EDITOR_A, WS_A);
    await partOf(task, milestone, EDITOR_A, WS_A);

    const t = await move(task, "finished");
    const r = await handleReactions({ transitionId: t.transitionId });

    expect(r.applied).toBe(1);
    expect(await statusOf(milestone)).toBe("killed");
  });
});
