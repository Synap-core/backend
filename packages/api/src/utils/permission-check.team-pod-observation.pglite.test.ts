/**
 * The team-pod memory rule (R4 wave 1, founder 17 Dec 2026: "team-pod memory
 * is work-relevant only"; R4 rev 2: "instructions are not enforcement"). On a
 * `team` pod a `user_observation` never auto-applies, even one marked
 * user-stated (`uo_validated: true`, the one signal policy rung 2.6 lets
 * execute): it is filed for review, from every door.
 *
 * Driven through the REAL gate (`previewPermissionDecision`: the same ladder
 * `checkPermissionOrPropose` runs, without filing), the real agent row and
 * membership and the real `pod_settings` row, on PGlite.
 *
 * Rows, each ruling out a wrong outcome:
 *  - control: on a personal pod and on a pod with no purpose, the agent's
 *    user-stated observation executes (rules out "this setup proposes every
 *    observation", which would make the team row prove nothing; and "an
 *    unset pod changed behaviour");
 *  - on a team pod the same write is proposed, through the agent ladder AND
 *    the unattributed AI path (`source: "intelligence"`, no agent: the IS);
 *  - on a team pod an INFERRED observation stays proposed.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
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
  };
  return state;
});

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: "event" }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { previewPermissionDecision } from "./permission-check.js";
import { invalidatePodPurposeCache } from "../services/pod-purpose/pod-purpose.js";

const USER = randomUUID();
const AGENT = randomUUID();
const W = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email, user_type) values ($1, $2, 'human')`, [
    USER,
    `${USER}@x.test`,
  ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type) values ($1, $2, 'agent', $3, 'claude-code')`,
    [AGENT, `${AGENT}@x.test`, USER]
  );
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'Space', '{}'::jsonb)`,
    [W, USER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role)
     values (gen_random_uuid(), $1, $2, 'owner'), (gen_random_uuid(), $1, $3, 'editor')`,
    [W, USER, AGENT]
  );
  // The kind every observation is written as: a system, pod-wide profile, as
  // `ensure-system-profiles.ts` seeds it (and as the sibling
  // create.write-time-validation.pglite.test.ts does). Without it the gate's
  // profile guardrail denies before governance is asked at all.
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values (gen_random_uuid(),'user_observation','User observation','kind','system','pod',null,true,'{}'::jsonb)`
  );
}, 120_000);

/** The pod's purpose, as `setPodPurpose` stores it; null = never set. */
async function podIs(kind: "personal" | "team" | null) {
  await q(`delete from pod_settings`);
  if (kind) {
    await q(
      `insert into pod_settings (id, settings) values (gen_random_uuid(), $1::jsonb)`,
      [
        JSON.stringify({
          purpose: {
            kind,
            ...(kind === "team" ? { subject: { name: "Sillage" } } : {}),
            setBy: USER,
            setAt: "2026-12-18T00:00:00.000Z",
            source: "admin",
          },
        }),
      ]
    );
  }
  invalidatePodPurposeCache();
}

const observe = (
  validated: boolean,
  who: Record<string, unknown>,
  profileSlug = "user_observation"
) =>
  previewPermissionDecision({
    userId: USER,
    workspaceId: W,
    subjectType: "entity",
    action: "create",
    ...who,
    data: {
      id: randomUUID(),
      profileSlug,
      title: "Prefers async reviews",
      workspaceId: W,
      properties: {
        uo_observation: "Prefers async reviews",
        uo_validated: validated,
      },
    },
  } as never);

const AS_AGENT = { agentUserId: AGENT, source: "intelligence" };
const AS_IS = { source: "intelligence" };

describe("a team pod files every observation about a member for review", () => {
  it("control: a personal pod executes a user-stated observation", async () => {
    await podIs("personal");
    expect(await observe(true, AS_AGENT)).toEqual({ decision: "execute" });
  });

  it("control: a pod with no purpose behaves as before (executes it)", async () => {
    await podIs(null);
    expect(await observe(true, AS_AGENT)).toEqual({ decision: "execute" });
  });

  it("a team pod proposes the same user-stated observation (agent ladder)", async () => {
    await podIs("team");
    expect(await observe(true, AS_AGENT)).toEqual({ decision: "propose" });
  });

  it("a team pod proposes it on the unattributed AI path too (the IS)", async () => {
    await podIs("team");
    expect(await observe(true, AS_IS)).toEqual({ decision: "propose" });
    await podIs("personal");
    expect(await observe(true, AS_IS)).toEqual({ decision: "execute" });
  });

  it("an inferred observation stays proposed on a team pod", async () => {
    await podIs("team");
    expect(await observe(false, AS_AGENT)).toEqual({ decision: "propose" });
  });
});
