/**
 * RECURRING ITEMS, THE CLOSE HALF, as a declared built-in rule
 * (`builtin:closed-repeat-makes-next`, its `create_next_occurrence` effect),
 * driven from a move by the REAL reactions job (`handleReactions`: the rule
 * list, the via, the plan, the guards, the apply, the log) into the REAL
 * next-item door (`createNextOccurrence`) over the REAL unique index of
 * migration 0523, on one PGlite:
 *  - a repeating thing closed gets exactly ONE next item, announced to the
 *    reactors (`action: create`); a redelivered move makes no second one;
 *  - a thing that does not repeat, or that was reopened before the job ran,
 *    plans nothing;
 *  - a close ANOTHER rule made without `chains` (a stage's approved work, a
 *    roll-up) still makes the next item (`hearsUnchained`, acts only).
 *
 * Stubbed, and why: the door's production dependencies (the kind's dated
 * fields, the owner's zone, the filings and `materializeEntity`) are replaced
 * by a create that inserts the row, as the door's own PGlite suite does. The
 * announce is the fact owed with the item, read from `event_outbox`.
 *
 * NEGATIVE CONTROL (`negctl/` branch): with `hearsUnchained` honoured for no
 * write, "a close another rule made" fails (not_chained, no next item); with
 * the plan not reading the thing's category, "reopened" fails.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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
    /** The door's deps: a create that inserts the row (see the header). */
    deps(db: unknown) {
      return {
        db,
        kindFields: async () => ({ due: "dueDate", lifecycleSlug: "status" }),
        timeZoneOf: async () => "Europe/Paris",
        projectsOf: async () => [],
        async create(input: {
          userId: string;
          profileSlug: string;
          title: string;
          properties: Record<string, unknown>;
          systemData: Record<string, unknown>;
          workspaceId: string | null;
        }) {
          const { randomUUID: uuid } = await import("node:crypto");
          const id = uuid();
          await state.client!.query(
            `insert into entities (id, user_id, workspace_id, type, title, properties, system_data, status_category, created_at, updated_at)
             values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, 'open', now(), now())`,
            [
              id,
              input.userId,
              input.workspaceId,
              input.profileSlug,
              input.title,
              JSON.stringify(input.properties),
              JSON.stringify(input.systemData),
            ]
          );
          return { id };
        },
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    emitMessageEvent: async () => undefined,
    defaultRepeatNextDeps: (db: unknown) => h.deps(db),
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { registerInertProposalRules } from "../../../__tests__/inert-proposal-rules.js";
import { handleReactions } from "@synap/jobs/workers/reactions.js";
import {
  REPEAT_NEXT_REACTION_ID,
  resetReactionRegistryForTests,
} from "@synap/jobs/utils/reactions.js";
import {
  registerReactionEffect,
  resetReactionEffectsForTests,
} from "@synap/jobs/utils/reaction-effects.js";
import { createNextOccurrenceReactionEffect } from "../create-next-occurrence-effect.js";
import { tellUnblockedReactionEffect } from "../unblock-effects.js";
import { readStatusReactions } from "../../status/status-reactions.js";
import {
  thingPropertyKeysSelect,
  thingPropertyKeysSql,
} from "../../status/status-read.js";
import { entities, inArray } from "@synap/database";

const MIGRATION_0523 = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../database/migrations/0523_entities_repeat_previous_unique.sql"
);

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const SPACE = randomUUID();

/** How many `entity.create` facts are owed about this item. */
const announced = async (id: string) =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from event_outbox
       where subject_key = $1 and type like 'entity.create%'`,
      [`entity:${id}`]
    )
  ).rows[0]!.n;

/** A task, closed (`done`) unless told otherwise. */
async function task(opts: {
  repeat?: string | null;
  statusCategory?: string;
}): Promise<string> {
  const id = randomUUID();
  const properties: Record<string, unknown> = {
    dueDate: "2026-12-14",
    status: "done",
  };
  if (opts.repeat !== null) properties.repeat = opts.repeat ?? "FREQ=WEEKLY";
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, system_data, status, status_category, created_at, updated_at)
     values ($1, $2, $3, 'task', 'Water the plants', $4::jsonb, '{}'::jsonb, 'done', $5, now(), now())`,
    [
      id,
      OWNER,
      SPACE,
      JSON.stringify(properties),
      opts.statusCategory ?? "done",
    ]
  );
  return id;
}

/** The thing's own close, as the status door logs it (what the job reads). */
async function closed(
  entityId: string,
  cause: Record<string, unknown> | null = null
): Promise<string> {
  const transitionId = randomUUID();
  const at = new Date().toISOString();
  await q(
    `insert into lifecycle_transition_outbox (transition_id, transition, created_at)
     values ($1, $2::jsonb, now())`,
    [
      transitionId,
      JSON.stringify({
        transitionId,
        subjectType: "entity",
        subjectId: entityId,
        entityId,
        profileSlug: "task",
        role: null,
        facetId: null,
        property: "status",
        from: "todo",
        to: "done",
        fromCategory: "active",
        category: "done",
        actorKind: cause ? "system" : "human",
        actorClass: cause ? "system" : "human",
        appId: null,
        userId: OWNER,
        agentUserId: null,
        sessionId: null,
        proposalId: null,
        workspaceId: SPACE,
        reason: null,
        staleExpected: false,
        occurredAt: at,
        recordedAt: at,
        backdated: false,
        hold: null,
        ...(cause ? { cause } : {}),
      }),
    ]
  );
  return transitionId;
}

async function nextItems(previousId: string) {
  return (
    await q<{ id: string; status_category: string | null }>(
      `select id, status_category from entities
        where system_data #>> '{repeat,previousId}' = $1 and deleted_at is null`,
      [previousId]
    )
  ).rows;
}

async function logCodes(): Promise<string[]> {
  return (
    await q<{ code: string }>(
      `select data->>'code' as code from events where subject_id = $1 order by timestamp`,
      [REPEAT_NEXT_REACTION_ID]
    )
  ).rows.map((r) => r.code);
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // THE guarantee is the database's: the migration's own SQL, never a copy.
  await h.client!.exec(readFileSync(MIGRATION_0523, "utf8"));
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [OWNER]
  );
}, 120_000);

beforeEach(async () => {
  await q(`delete from events where subject_id = $1`, [
    REPEAT_NEXT_REACTION_ID,
  ]);
  resetReactionRegistryForTests();
  resetReactionEffectsForTests();
  registerReactionEffect(createNextOccurrenceReactionEffect);
  // The proposal rules' effects are stubbed (`inert-proposal-rules.ts`).
  registerInertProposalRules();
  // A done move also reaches the unblock rule, as at boot.
  registerReactionEffect(tellUnblockedReactionEffect);
});

describe("a repeating thing closed makes its next one (built-in rule)", () => {
  it("exactly ONE next item, born open and announced; a redelivered move makes no second", async () => {
    const id = await task({});
    const transitionId = await closed(id);

    const out = await handleReactions({ transitionId });

    expect(out).toEqual({ applied: 1, proposed: 0, skipped: 0 });
    const made = await nextItems(id);
    expect(made).toHaveLength(1);
    expect(made[0]!.status_category).toBe("open");
    expect(await announced(made[0]!.id)).toBe(1);
    expect(await logCodes()).toEqual(["applied"]);

    // Redelivered: the door answers `exists`, nothing new, nothing logged.
    const again = await handleReactions({ transitionId });
    expect(again.applied).toBe(0);
    expect(await nextItems(id)).toHaveLength(1);
    expect(await announced(made[0]!.id)).toBe(1);
    expect(await logCodes()).toEqual(["applied"]);
  });

  it("a thing that does not repeat plans nothing", async () => {
    const id = await task({ repeat: null });
    const out = await handleReactions({ transitionId: await closed(id) });
    expect(out).toEqual({ applied: 0, proposed: 0, skipped: 0 });
    expect(await nextItems(id)).toEqual([]);
    expect(await logCodes()).toEqual([]);
  });

  it("a thing reopened before the job ran plans nothing (re-read, never the move)", async () => {
    const id = await task({ statusCategory: "active" });
    const out = await handleReactions({ transitionId: await closed(id) });
    expect(out).toEqual({ applied: 0, proposed: 0, skipped: 0 });
    expect(await nextItems(id)).toEqual([]);
    // Planned nothing: no write reached the door, so nothing is logged.
    expect(await logCodes()).toEqual([]);
  });

  it("a close ANOTHER rule made without `chains` still makes the next one (its act hears it)", async () => {
    const id = await task({});
    // A stage's approved work moved the thing to done (D2's rule, which
    // does not chain).
    const transitionId = await closed(id, {
      reactionId: "builtin:approved-output-reaches-status",
      transitionId: randomUUID(),
      chainId: randomUUID(),
      depth: 1,
    });

    const out = await handleReactions({ transitionId });

    expect(out.applied).toBe(1);
    expect(await nextItems(id)).toHaveLength(1);
    expect(await logCodes()).toEqual(["applied"]);
  });
});

describe("the status panel lists the rule only on a thing that carries a repeat", () => {
  it("by the thing's property keys (`when.carries`)", async () => {
    const read = await readStatusReactions(OWNER, [
      { id: "with", type: "entity", propertyKeys: ["dueDate", "repeat"] },
      { id: "without", type: "entity", propertyKeys: ["dueDate"] },
    ]);
    const ids = (id: string) => (read.get(id) ?? []).map((r) => r.ruleId);
    expect(ids("with")).toContain(REPEAT_NEXT_REACTION_ID);
    expect(ids("without")).not.toContain(REPEAT_NEXT_REACTION_ID);
  });

  it("statusOf reads each thing's property keys off its row, keys only", async () => {
    const repeating = await task({});
    const plain = await task({ repeat: null });
    const db = h.db as {
      select: (f: unknown) => {
        from: (t: unknown) => {
          where: (w: unknown) => Promise<Array<{ id: string; keys: string[] }>>;
        };
      };
    };
    const rows = await db
      .select({ id: entities.id, keys: thingPropertyKeysSql() })
      .from(entities)
      .where(inArray(entities.id, [repeating, plain]));
    const keysOf = (id: string) => rows.find((r) => r.id === id)?.keys ?? [];
    expect(keysOf(repeating)).toContain("repeat");
    expect(keysOf(plain)).not.toContain("repeat");
    expect(keysOf(plain)).toContain("dueDate");
  });

  it("statusOf reads the keys only when the reactions part is asked for", async () => {
    const repeating = await task({});
    const db = h.db as {
      select: (f: unknown) => {
        from: (t: unknown) => {
          where: (
            w: unknown
          ) => Promise<Array<{ id: string; keys: string[] | null }>>;
        };
      };
    };
    const read = async (wanted: boolean) =>
      (
        await db
          .select({ id: entities.id, keys: thingPropertyKeysSelect(wanted) })
          .from(entities)
          .where(inArray(entities.id, [repeating]))
      )[0]?.keys;
    expect(await read(false)).toBeNull();
    expect(await read(true)).toContain("repeat");
  });
});
