/**
 * A proposal's decision, through the real status door, transition outbox and
 * rule on PGlite: approving owes the transition, its delivery settles the
 * bell once and enqueues one channel message, and a redelivery changes
 * nothing. A reopened proposal keeps its bell row.
 *
 * W1 S2: the settle reactor became the rule `builtin:decided-proposal-settles`.
 * A delivery now queues the move's reactions job (the REAL reactions reactor
 * in the fan-out), and the test runs each queued job (`handleReactions`), a
 * redelivery's included: that is the only change to how it is triggered.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

vi.setConfig({ testTimeout: 180_000 });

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
        state.db = drizzle(client, { schema });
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

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  const EventRepository = actual.EventRepository as new (
    sql: unknown
  ) => unknown;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});

import { db, eq, proposals, transitionProposal } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { dispatchLifecycleTransition } from "@synap/events";
import { deliverOwedProposalMove } from "../proposal-settle-reactor.js";
import { settleProposalReactionEffect } from "../../services/reactions/settle-proposal-effect.js";
import {
  REACTIONS_QUEUE,
  handleReactions,
  registerReactionsReactor,
  type ReactionsJobData,
} from "@synap/jobs/workers/reactions.js";
import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { registerInertProposalRules } from "../../__tests__/inert-proposal-rules.js";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "user-proposal-settle";
const sends: Array<{ queue: string; data: unknown; id?: string }> = [];

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async (queue: string, data: unknown, opts?: { id?: string }) => {
      sends.push({ queue, data, id: opts?.id });
      return "job";
    },
  };
  registerReactionsReactor();
  // Only the settle rule is under test; the other two W1 S2 rules plan nothing.
  registerInertProposalRules();
  registerReactionEffect(settleProposalReactionEffect);
}, 180_000);

let ran = 0;
/** Run every reactions job queued since the last call (pg-boss's worker). */
async function runReactionJobs(): Promise<void> {
  const jobs = sends.filter((s) => s.queue === REACTIONS_QUEUE);
  for (const job of jobs.slice(ran)) {
    await handleReactions(job.data as ReactionsJobData);
  }
  ran = jobs.length;
}

async function pendingProposal(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, created_by, created_at, updated_at)
     values ($1, 'entity', $2, 'create', '{}'::jsonb, 'pending', $3, now(), now())`,
    [id, randomUUID(), USER]
  );
  await q(
    `insert into notifications (id, user_id, source_type, source_id, status, created_at)
     values ($1, $2, 'proposal', $3, 'unread', now())`,
    [randomUUID(), USER, id]
  );
  return id;
}

const approve = (id: string) =>
  transitionProposal(db, {
    to: ProposalStatus.APPROVED,
    set: { reviewedBy: USER, reviewedAt: new Date() },
    where: eq(proposals.id, id),
  });

const bell = async (id: string) =>
  (
    await q<{ status: string; read_at: unknown }>(
      `select status, read_at from notifications where source_id = $1`,
      [id]
    )
  ).rows[0]!;

const owedMoves = async (id: string) =>
  (
    await q<{ id: string; emitted: boolean }>(
      `select transition_id as id, emitted_at is not null as emitted
         from lifecycle_transition_outbox where transition ->> 'subjectId' = $1`,
      [id]
    )
  ).rows;

const messagesFor = (id: string) =>
  sends.filter(
    (s) =>
      s.queue === "proposal-reviewed-notify" &&
      (s.data as { proposalId: string }).proposalId === id
  );

describe("a proposal's decision settles as reactions", () => {
  it("owes the transition, settles the bell once, and a redelivery changes nothing", async () => {
    const id = await pendingProposal();
    await approve(id);
    const [move] = await owedMoves(id);
    expect(move!.emitted).toBe(false);
    expect((await bell(id)).status).toBe("unread");

    await deliverOwedProposalMove(id);
    await runReactionJobs();
    const settled = await bell(id);
    expect(settled.status).toBe("actioned");
    expect((await owedMoves(id))[0]!.emitted).toBe(true);
    expect(messagesFor(id)).toEqual([
      expect.objectContaining({
        data: { proposalId: id, status: "approved" },
        id: expect.any(String),
      }),
    ]);

    // Delivered again (a dispatcher that died before its settle).
    await q(
      `update lifecycle_transition_outbox set emitted_at = null, claimed_until = null, delivered = '{}' where transition_id = $1`,
      [move!.id]
    );
    await dispatchLifecycleTransition(move!.id);
    await runReactionJobs();
    expect(await bell(id)).toEqual(settled);
    const sent = messagesFor(id);
    // One job id, so pg-boss keeps one job.
    expect(new Set(sent.map((s) => s.id)).size).toBe(1);
  });

  it("leaves the bell row of a proposal reopened before delivery", async () => {
    const id = await pendingProposal();
    await approve(id);
    await transitionProposal(db, {
      to: ProposalStatus.PENDING,
      from: [ProposalStatus.APPROVED],
      where: eq(proposals.id, id),
    });
    await deliverOwedProposalMove(id);
    await runReactionJobs();
    expect((await bell(id)).status).toBe("unread");
    expect(messagesFor(id)).toEqual([]);
  });
});
