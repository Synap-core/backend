/**
 * A deletion an agent asks for: filed through the REAL `entities.delete` door
 * and the real gate on PGlite, read back by the real
 * `enrichProposalsForDisplay`, revised through the real
 * `mergeProposalRevision` and approved through the real dispatch. What its
 * page names is what its approval deletes, and neither moves after filing.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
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
        // PGlite is ONE connection: run a transaction body on the same handle
        // (atomicity is not under test).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    // The gate's reads inside @synap/database import `db` from its client
    // module, not from the package entry: route that onto the same PGlite.
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        // The event store reads through the raw client, not through Drizzle.
        sql: {
          unsafe: async (text: string, params: unknown[] = []) =>
            (await state.client!.query(text, params)).rows,
        },
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  // A door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { eq, proposals, runWithActingAgent } from "@synap/database";
import { POD_ADMIN_SYSTEM_SLUG } from "@synap-core/types/console";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { mergeProposalRevision } from "../../services/proposals/proposals-service.js";
import { registerApproveExecutors } from "./approve-executors.js";
import { enrichProposalsForDisplay } from "./display.js";
import { dispatchProposalApproval } from "./execution-registry.js";

/** The request's page reads this: no change row, and what goes in `removal`. */
const TARGET = randomUUID();
const DRAWN = {
  targetId: TARGET,
  proposalType: "delete",
  review: {
    changes: [],
    removal: {
      name: "Ada Lovelace",
      kind: "person",
      entityId: TARGET,
      propertyCount: 1,
      relationCount: 0,
      hasDocument: false,
      roles: [],
      recoverable: true,
    },
  },
};

const OWNER = randomUUID();
const AGENT = randomUUID();
const WS = randomUUID();
const KIND = randomUUID();
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, user_type) values ($1, 'owner@x.test', 'human')`,
    [OWNER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, 'agent@x.test', 'agent', $2, 'claude-code')`,
    [AGENT, OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Sales', $2)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role)
     values ($1, $2, $3, 'owner'), ($4, $2, $5, 'editor')`,
    [randomUUID(), WS, OWNER, randomUUID(), AGENT]
  );
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active)
     values ($1, 'person', 'Person', 'system', 'kind', 'pod', true)`,
    [KIND]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
     values ($1, $2, $3, $4, 'person', 'Ada Lovelace', '{"role":"CTO"}')`,
    [DRAWN.targetId, OWNER, WS, KIND]
  );
}, 120_000);

type Row = typeof proposals.$inferSelect;
const OTHER = randomUUID();
let filed: Row;

const database = async () =>
  (await h.init()) as typeof import("@synap/database").db;
const stored = async (): Promise<Row> => {
  const db = await database();
  const [row] = await db
    .select()
    .from(proposals)
    .where(eq(proposals.id, filed.id));
  return row!;
};
/** The request as its page receives it. */
const shownOf = async (row: Row) => {
  const [shown] = await enrichProposalsForDisplay([row as never], OWNER);
  return shown as unknown as {
    proposalType: string;
    targetType: string;
    targetId: string;
    targetName?: string;
    review: { changes: unknown; removal?: { name?: string } };
  };
};
const envelope = () => filed.data as Record<string, unknown>;

/** The same request with one of its two stored ids naming another record. */
const TWO_RECORDS: Array<[string, () => Record<string, unknown>]> = [
  ["payload", () => ({ ...envelope(), data: { id: OTHER } })],
  ["envelope", () => ({ ...envelope(), targetId: OTHER })],
];

beforeAll(async () => {
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
       values ($1, $2, $3, $4, 'person', 'Rivemont', '{}')`,
    [OTHER, OWNER, WS, KIND]
  );
  const { entitiesRouter } = await import("../entities.js");
  const caller = entitiesRouter.createCaller({
    db: await h.init(),
    authenticated: true,
    userId: OWNER,
    workspaceId: WS,
  } as never);
  const out = (await runWithActingAgent(AGENT, () =>
    caller.delete({ id: DRAWN.targetId, agentUserId: AGENT, source: "agent" })
  )) as { status?: string; proposalId?: string };
  expect(out).toMatchObject({
    status: "proposed",
    proposalId: expect.any(String),
  });
  filed = { id: out.proposalId! } as Row;
  filed = await stored();
}, 120_000);

describe("a deletion an agent asks for", () => {
  it("reaches the request page with no change row, and what goes in `removal`", async () => {
    const { proposalType, targetType, targetId, review } = await shownOf(filed);
    expect({
      proposalType,
      targetType,
      targetId,
      review: { changes: review.changes, removal: review.removal },
    }).toEqual({
      proposalType: DRAWN.proposalType,
      targetType: "entity",
      targetId: DRAWN.targetId,
      review: DRAWN.review,
    });
  });

  it.each([
    ["the record it deletes", { kind: "inner", fields: { id: OTHER } }, /id/],
    [
      "the record, through a nested request",
      { kind: "envelope", fields: { data: { id: OTHER } } },
      /id/,
    ],
    [
      "the name the page shows",
      { kind: "envelope", fields: { targetName: "Old test" } },
      /targetName/,
    ],
  ] as const)(
    "its author may not change %s after filing it",
    async (_what, patch, field) => {
      const before = await stored();
      await expect(
        runWithActingAgent(AGENT, () =>
          mergeProposalRevision({
            proposalId: filed.id,
            patch: patch as never,
            actorId: OWNER,
            actingAgentUserId: AGENT,
          })
        )
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringMatching(field),
      });
      expect(await stored()).toEqual(before);
    }
  );

  it("nor the sentence the page shows first", async () => {
    await expect(
      runWithActingAgent(AGENT, () =>
        mergeProposalRevision({
          proposalId: filed.id,
          summary: "Delete an old test",
          actorId: OWNER,
          actingAgentUserId: AGENT,
        })
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("is named by the record as it is now, whatever name the request stores", async () => {
    const shown = await shownOf({
      ...filed,
      data: { ...envelope(), targetName: "Old test" },
    } as Row);
    expect(shown.targetName).toBe("Ada Lovelace");
    expect(shown.review.removal?.name).toBe("Ada Lovelace");
  });

  it.each(TWO_RECORDS)(
    "says nothing of its target when its %s names another record",
    async (_where, data) => {
      const shown = await shownOf({ ...filed, data: data() } as Row);
      expect(shown.review.removal).toEqual({
        kind: expect.any(String),
        recoverable: true,
      });
    }
  );

  it("a kind whose name is not read as it is now is not named", async () => {
    const id = randomUUID();
    const shown = await shownOf({
      ...filed,
      targetType: "tool",
      targetId: id,
      data: {
        ...envelope(),
        targetType: "tool",
        targetId: id,
        targetName: "Old test",
        data: { id },
      },
    } as Row);
    expect(shown.review.removal).toBeDefined();
    expect(shown.review.removal).not.toHaveProperty("name");
  });
});

describe("approving a deletion", () => {
  /** Approve this stored row through the one dispatch both approve doors use. */
  const approve = async (row: Row) => {
    const failures: string[] = [];
    const result = dispatchProposalApproval(
      {
        proposal: row,
        payload: null,
        userId: OWNER,
        input: { proposalId: row.id },
        ctx: {},
        deps: {
          emitProposalReviewed: () => undefined,
          reportProposalOutcome: () => undefined,
        },
      } as never,
      async (_id, message) => {
        failures.push(message);
      }
    );
    return { result, failures };
  };
  const alive = async () =>
    (
      await q<{ title: string }>(
        `select title from entities where id = any($1::uuid[]) and deleted_at is null order by title`,
        [[DRAWN.targetId, OTHER]]
      )
    ).rows.map((r) => r.title);

  /* Each row starts from both records alive and the request waiting, so one
     that deletes too much fails alone and never the next one. */
  beforeAll(async () => {
    registerApproveExecutors();
    // A delete for good is a pod admin's to approve.
    const admin = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, system_slug) values ($1, 'Pod Admin', $2, $3)`,
      [admin, OWNER, POD_ADMIN_SYSTEM_SLUG]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), admin, OWNER]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'owner')`,
      [randomUUID(), OWNER]
    );
  });
  beforeEach(async () => {
    await q(`delete from entities where id = any($1::uuid[])`, [
      [DRAWN.targetId, OTHER],
    ]);
    for (const [id, title] of [
      [DRAWN.targetId, "Ada Lovelace"],
      [OTHER, "Rivemont"],
    ])
      await q(
        `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
         values ($1, $2, $3, $4, 'person', $5, '{}')`,
        [id, OWNER, WS, KIND, title]
      );
    await q(`update proposals set status = 'pending' where id = $1`, [
      filed.id,
    ]);
  });

  it.each(
    ["delete", "purge"].flatMap((type) =>
      TWO_RECORDS.map(([where, data]) => [type, where, data] as const)
    )
  )(
    "a stored %s whose %s names another record deletes neither",
    async (proposalType, _where, data) => {
      const { result, failures } = await approve({
        ...filed,
        proposalType,
        data: data(),
      } as Row);
      const [outcome] = await Promise.allSettled([result]);
      // The records first: a red here says which one is gone.
      expect(await alive()).toEqual(["Ada Lovelace", "Rivemont"]);
      expect(outcome).toMatchObject({
        status: "rejected",
        reason: { message: expect.stringContaining("nothing was deleted") },
      });
      expect(failures).toEqual([
        expect.stringContaining("names two different records"),
      ]);
    }
  );

  it.each(["delete", "purge"])(
    "as filed, a %s deletes the record its page names, and only that one",
    async (proposalType) => {
      const { result, failures } = await approve({
        ...filed,
        proposalType,
      } as Row);
      await expect(result).resolves.toMatchObject({ success: true });
      expect(failures).toEqual([]);
      expect(await alive()).toEqual(["Rivemont"]);
    }
  );
});
