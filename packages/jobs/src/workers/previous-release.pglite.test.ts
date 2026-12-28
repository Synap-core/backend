/**
 * WHAT AN OLDER VERSION LEFT IN ITS QUEUES IS DONE, ONCE.
 *
 * Each old job reaches what replaced its worker, under the key the built-in
 * rule itself uses, so an event that the rule hears too shows once.
 *
 * Real: the drains, the reads of the owed facts and the moves that find an old
 * job's event, the reactor's own send for the key compare. Replaced: the queue
 * (recorded), the two @synap/database doors (recorded; each has its own test
 * that a second call changes nothing), and the two api-side effects, by
 * stand-ins that record the id they were asked to key on (the real ones build
 * their message id from it: api `converted-notice-reactors.pglite.test.ts`).
 *
 * Reverts that turn it red: return `job.id` from `toldFactId` (the edit and
 * the move cases); send the fact with another key in `queueFactReactions`
 * (the outside fact case); return instead of throwing in `runEffect` (the last).
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    sent: [] as unknown[][],
    approved: [] as unknown[],
    noted: [] as unknown[],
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
    applyConnectionSyncApprovalForProposal: async (input: unknown) => {
      h.approved.push(input);
      return { applied: false, skipped: "not-connection-sync" };
    },
    noteInteractionsFrom: async (_db: unknown, scope: unknown) => {
      h.noted.push(scope);
      return { evidence: 0, moved: [] };
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getBoss: () => ({
      send: async (...args: unknown[]) => {
        h.sent.push(args);
        return "job";
      },
    }),
  };
});

import { factJobId } from "@synap/events";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import {
  channelContextItems,
  eventOutbox,
  lifecycleTransitionOutbox,
} from "@synap/database/schema";
import {
  registerReactionEffect,
  resetReactionEffectsForTests,
  type ReactionEffect,
} from "../utils/reaction-effects.js";
import { PREVIOUS_RELEASE_QUEUES } from "./previous-release.js";
import { REACTIONS_QUEUE, reactionsReactor } from "./reactions.js";

const rows = (sql: string, params: unknown[] = []) =>
  h.client!.query(sql, params);

const drain = (queue: string, data: unknown, id: string = randomUUID()) =>
  PREVIOUS_RELEASE_QUEUES.drains[queue]!({ id, data, createdOn: new Date() });

/** Stand-ins for the two api-side effects: what each was asked to key on. */
let acted: Array<{ effect: string; factId: string; data: unknown }> = [];
function standIn(key: ReactionEffect["key"]): ReactionEffect {
  return {
    key,
    plan: async () => [],
    planFact: async (fact) => [
      {
        kind: "act",
        target: { subjectType: "hydration", subjectId: fact.subjectId },
        to: key,
        toCategory: "active",
        expectedFrom: null,
        ownerUserId: fact.userId,
        detail: { factId: fact.transitionId, data: fact.data },
        say: { name: "it", applied: "Done." },
      },
    ],
    apply: async (write) => {
      acted.push({
        effect: key,
        factId: String(write.detail.factId),
        data: write.detail.data,
      });
      return { status: "applied", transitionIds: [] };
    },
  };
}

beforeAll(async () => {
  for (const t of [
    channelContextItems,
    eventOutbox,
    lifecycleTransitionOutbox,
  ]) {
    await h.client!.exec(pgliteTableDdl(t));
  }
}, 120_000);

beforeEach(() => {
  h.sent = [];
  h.approved = [];
  h.noted = [];
  acted = [];
  registerReactionEffect(standIn("welcome_import"));
  registerReactionEffect(standIn("tell_other_rooms"));
});
afterEach(() => resetReactionEffectsForTests());

describe("an old job is handed to what replaced its worker", () => {
  it("an approved import, a meeting and an outreach go to their one door", async () => {
    await drain("connection-sync-approval", { proposalId: "p", userId: "u" });
    expect(h.approved).toEqual([{ proposalId: "p", userId: "u" }]);
    await drain("interaction-note", { relationIds: ["r"] });
    await drain("interaction-note", { touchIds: ["t"] });
    expect(h.noted).toEqual([{ relationIds: ["r"] }, { touchIds: ["t"] }]);
  });

  it("an outside fact becomes the fact's own reactions job, under the reactor's key", async () => {
    const eventId = randomUUID();
    await drain("dev-loop-observation", {
      eventId,
      eventType: "dev.pr_merged",
    });
    // What the reactor sends when this version delivers the same fact.
    await reactionsReactor.handler(
      {
        subjectType: "observation",
        action: "observed",
        subjectId: "s",
        userId: "u",
        eventId,
        durable: true,
        owedDelivery: "full",
        observationType: "dev.pr_merged",
        observationContext: { podActs: true },
        data: {},
      } as never,
      { boss: { send: async (...a: unknown[]) => h.sent.push(a) } as never }
    );
    expect(h.sent).toHaveLength(2);
    expect(h.sent[0]).toEqual([
      REACTIONS_QUEUE,
      { eventId },
      expect.objectContaining({
        singletonKey: `reaction:fact:${eventId}`,
        singletonSeconds: expect.any(Number),
      }),
    ]);
    // The same job: pg-boss keeps one.
    expect(h.sent[1]).toEqual(h.sent[0]);
  });

  it("a reviewed import is summed up once per old job", async () => {
    const id = randomUUID();
    const data = { totalCreated: 3 };
    await drain("hydration-summary-post", { userId: "u", data }, id);
    await drain("hydration-summary-post", { userId: "u", data }, id);
    expect(acted).toEqual([
      { effect: "welcome_import", factId: id, data },
      { effect: "welcome_import", factId: id, data },
    ]);
  });
});

describe("an edit an older version heard is told under the id the rule uses", () => {
  const edited = (subjectType: string, subjectId: string, id?: string) =>
    drain(
      "cross-thread-notify",
      { subjectType, subjectId, userId: "u", workspaceId: null },
      id
    );
  const nameInARoom = (type: string, id: string) =>
    rows(
      `insert into channel_context_items (id, channel_id, object_type, object_id) values ($1, $2, $3, $4)`,
      [randomUUID(), randomUUID(), type, id]
    );

  it("an owed edit: the fact its job id was derived from, not another edit's", async () => {
    const doc = randomUUID();
    await nameInARoom("document", doc);
    const [mine, other] = [randomUUID(), randomUUID()];
    for (const id of [other, mine]) {
      await rows(
        `insert into event_outbox (id, seq, type, subject_key, payload, user_id, created_at)
         values ($1, 1, 'document.update.completed', $2, '{}'::jsonb, 'u', now())`,
        [id, `document:${doc}`]
      );
    }
    const q = "cross-thread-notify";
    await edited("document", doc, factJobId(mine, q, q, 0));
    expect(acted.map((a) => a.factId)).toEqual([mine]);
  });

  it("a status move: the move's own id, the last one of the thing itself", async () => {
    const thing = randomUUID();
    await nameInARoom("entity", thing);
    const [move, roleMove, stale] = [randomUUID(), randomUUID(), randomUUID()];
    const insert = (id: string, role: string | null, ago: string) =>
      rows(
        `insert into lifecycle_transition_outbox (transition_id, transition, created_at)
         values ($1, $2::jsonb, now() - $3::interval)`,
        [id, JSON.stringify({ subjectId: thing, role }), ago]
      );
    await insert(stale, null, "1 hour");
    await insert(move, null, "10 seconds");
    await insert(roleMove, "client", "5 seconds");
    await edited("entity", thing);
    expect(acted.map((a) => a.factId)).toEqual([move]);
  });

  it("neither: the job itself; and a thing no room names tells nobody", async () => {
    const thing = randomUUID();
    const id = randomUUID();
    await edited("entity", thing, id);
    expect(acted).toEqual([]);
    await nameInARoom("entity", thing);
    await edited("entity", thing, id);
    expect(acted.map((a) => a.factId)).toEqual([id]);
  });

  it("an effect that is not registered fails the job, so it is tried again", async () => {
    resetReactionEffectsForTests();
    const thing = randomUUID();
    await nameInARoom("entity", thing);
    await expect(edited("entity", thing)).rejects.toThrow("not registered");
  });
});
