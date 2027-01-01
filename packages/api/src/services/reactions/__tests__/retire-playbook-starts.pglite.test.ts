/**
 * `builtin:left-playbook-retires-its-starts`, through the REAL pieces on one
 * PGlite: the fact owed in the write of `playbooks.status`
 * (`owePlaybookStatusChanges`), the event outbox, the real reactions reactor and
 * job (`handleReactions`), the real effect (`applyPlaybookActivators`,
 * `retireOnly`) and the REAL rule door and gate (`updateRuleGoverned`: no
 * permission mock). The starts are `approved = false`, made by an agent, each
 * with an active automation, as on a live pod (an agent's own edit of such a
 * rule is held as a request by `ruleEditHold`; the reaction runs as the owner
 * with no agent, so nothing is asked).
 *
 * NOT driven here: the archive / update tRPC doors themselves (the fact is owed
 * by the same helper they call, in their write's transaction; their wiring is
 * read, not run), nor the other writers of `playbooks.status`.
 *
 * WHAT BREAKS EACH:
 *  - retires: drop the `retireOnly` pass in `retire-playbook-starts-effect.ts`.
 *  - twice: make the effect return `applied` unconditionally, or re-create a
 *    rule, and the second delivery changes the rows.
 *  - re-activated in between: drop the `pb.status === "active"` return in
 *    `applyOnce` (and the plan's own check).
 *  - another playbook's / a hand-made rule: retire every rule of the space, or
 *    match on anything but the playbook's own seed namespaces.
 *  - no proposal: run the pass with an acting agent (then `ruleEditHold` files
 *    a `LIVE_RULE_AUTOMATION_EDIT` request).
 *  - owed once per real change: owe without the `from === to` check in
 *    `playbook-status-fact.ts`.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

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
        // What the repositories append their own `events` row through.
        sql: {
          unsafe: async (text: string, params: unknown[]) =>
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

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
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
    // The REAL repository on this PGlite, as on a pod.
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  handleReactions,
  registerReactionsReactor,
  REACTIONS_QUEUE,
  type ReactionsJobData,
} from "@synap/jobs/workers/reactions.js";
import { REACTION_AREA_EFFECTS } from "../areas/index.js";
import { db, drizzleSql } from "@synap/database";
import { dispatchOwed } from "@synap/events";
import { buildRuleMetadata } from "../../rules/index.js";
import { activatorSeedTemplate } from "../../playbooks/playbook-activators.js";
import { owePlaybookStatusChanges } from "../../playbooks/playbook-status-fact.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (name: string) =>
  readFileSync(
    resolve(HERE, "../../../../../database/migrations", name),
    "utf8"
  );

const OWNER = randomUUID();
const AGENT = randomUUID();
const W = randomUUID();
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const jobs: ReactionsJobData[] = [];
const sentIds = new Set<string>();

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(migration("0502_event_outbox.sql"));
  await h.client!.exec(
    `create unique index if not exists links_active_uq_test on links (from_type, from_id, to_type, to_id, link_type) where state = 'active';
     create unique index if not exists write_receipts_claim_uq
       on write_receipts (principal, door, key, request_hash);`
  );
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async (
      queue: string,
      data: unknown,
      opts?: { id?: string; startAfter?: number }
    ) => {
      if (opts?.id && sentIds.has(opts.id)) return null;
      if (opts?.id) sentIds.add(opts.id);
      if (queue === REACTIONS_QUEUE) jobs.push(data as ReactionsJobData);
      return "job";
    },
  };
  // As apps/api registers them at boot.
  for (const effect of REACTION_AREA_EFFECTS) registerReactionEffect(effect);
  registerReactionsReactor();
  await q(
    `insert into users (id, email, name, user_type) values ($1,'o@x.test','Owner','human')`,
    [OWNER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type) values ($1,'ag@x.test','agent',$2,'claude-code')`,
    [AGENT, OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, provisioning_status, settings) values ($1,'W',$2,'ready','{}'::jsonb)`,
    [W, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), W, OWNER]
  );
}, 180_000);

async function playbook(status: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into playbooks (id, name, workspace_id, created_by, status, stages) values ($1,$2,$3,$4,$5,'[]'::jsonb)`,
    [id, `Weekly ${id.slice(0, 4)}`, W, OWNER, status]
  );
  return id;
}

/** An UNAPPROVED rule an agent made, with an active automation. */
async function start(template: string | null) {
  const ruleId = randomUUID();
  const meta = {
    ...buildRuleMetadata({
      intent: "Weekly start.",
      scope: { kind: "workspace", workspaceId: W },
      behaviours: [],
    }),
    ...(template ? { seed: { template, key: "weekly", hash: "h" } } : {}),
  };
  await q(
    `insert into skills (id, user_id, agent_user_id, workspace_id, kind, scope, category, name, description, body, status, approved, tags, metadata)
     values ($1,$2,$3,$4,'instruction','workspace','rule','Weekly','Weekly start.','Weekly start.','active',false,'{rule}',$5::jsonb)`,
    [
      ruleId,
      OWNER,
      AGENT,
      W,
      JSON.stringify({ rule: meta, strength: "guidance" }),
    ]
  );
  const automationId = randomUUID();
  await q(
    `insert into automations (id, created_by, workspace_id, name, trigger_type, trigger_config, flow_definition, status, metadata)
     values ($1,$2,$3,'r','event','{"eventPattern":"entity.create.completed"}'::jsonb,
             '{"nodes":[],"edges":[]}'::jsonb,'active',$4::jsonb)`,
    [automationId, OWNER, W, JSON.stringify({ ruleId, kind: "rule" })]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, created_by, workspace_id)
     values (gen_random_uuid(),'skill',$1,'automation',$2,'activates',$3,$4)`,
    [ruleId, automationId, OWNER, W]
  );
  return { ruleId, automationId };
}

type Tx = {
  execute: (query: ReturnType<typeof drizzleSql>) => Promise<unknown>;
};

/** What a status writer does: the write and its fact, in one transaction. */
async function setStatus(playbookId: string, from: string, to: string) {
  const owed = await (
    db as unknown as {
      transaction: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
    }
  ).transaction(async (tx) => {
    // On `tx`, never `q`: PGlite has one connection, and a query beside an
    // open transaction waits for it forever.
    await tx.execute(
      drizzleSql`update playbooks set status = ${to} where id = ${playbookId}`
    );
    return owePlaybookStatusChanges(tx as never, {
      changes: [{ playbookId, from, to }],
      userId: OWNER,
      workspaceId: W,
    });
  });
  await dispatchOwed(owed);
  return owed.length;
}

const factRows = (playbookId: string) =>
  q<{ id: string }>(
    `select id from event_outbox where type = 'playbook.status_changed.completed' and subject_key = $1 order by created_at`,
    [`playbook:${playbookId}`]
  );
const jobOfFact = (eventId: string) => {
  const job = jobs.find((j) => j.eventId === eventId);
  expect(job, "a reactions job for the fact").toBeTruthy();
  return job!;
};
const isDraft = async (id: string) =>
  (
    await q<{ d: boolean }>(
      `select coalesce((metadata->'rule'->>'draft')::boolean,false) as d from skills where id = $1`,
      [id]
    )
  )[0]!.d;
const automationStatus = async (id: string) =>
  (
    await q<{ status: string }>(
      `select status from automations where id = $1`,
      [id]
    )
  )[0]!.status;
const proposalCount = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from proposals`))[0]!.n;

describe("a playbook that leaves active stops what started it", () => {
  it("an agent's archive: its unapproved start is retired by the reaction, as the owner, with no request filed", async () => {
    const pb = await playbook("active");
    const mine = await start(activatorSeedTemplate(pb));
    const otherPb = await playbook("active");
    const others = await start(activatorSeedTemplate(otherPb));
    const byHand = await start(null);
    const before = await proposalCount();

    expect(await setStatus(pb, "active", "archived")).toBe(1);
    const [fact] = await factRows(pb);
    const job = jobOfFact(fact!.id);

    expect((await handleReactions(job)).applied).toBe(1);
    expect(await isDraft(mine.ruleId)).toBe(true);
    expect(await automationStatus(mine.automationId)).not.toBe("active");
    // Another playbook's start and a hand-made rule are not touched.
    for (const r of [others, byHand]) {
      expect(await isDraft(r.ruleId)).toBe(false);
      expect(await automationStatus(r.automationId)).toBe("active");
    }
    expect(await proposalCount()).toBe(before);

    // Redelivered: nothing is left to retire, nothing changes.
    const rows = await q(`select id, metadata from skills order by id`);
    expect((await handleReactions(job)).applied).toBe(0);
    expect(await q(`select id, metadata from skills order by id`)).toEqual(
      rows
    );
  });

  it("a playbook active again before the job runs keeps its starts", async () => {
    const pb = await playbook("active");
    const mine = await start(activatorSeedTemplate(pb));
    await setStatus(pb, "active", "archived");
    await setStatus(pb, "archived", "active");
    const facts = await factRows(pb);
    expect(facts).toHaveLength(2);
    for (const f of facts) await handleReactions(jobOfFact(f.id));
    expect(await isDraft(mine.ruleId)).toBe(false);
    expect(await automationStatus(mine.automationId)).toBe("active");
  });

  it("a paused playbook whose start's automation is already paused (an extension switched off) is left exactly as it is", async () => {
    const pb = await playbook("active");
    const mine = await start(activatorSeedTemplate(pb));
    // What `switchOff` does in its own write: the automation paused with it.
    await q(`update automations set status = 'paused' where id = $1`, [
      mine.automationId,
    ]);
    await setStatus(pb, "active", "paused");
    const [fact] = await factRows(pb);
    expect((await handleReactions(jobOfFact(fact!.id))).applied).toBe(0);
    expect(await isDraft(mine.ruleId)).toBe(false);
    expect(await automationStatus(mine.automationId)).toBe("paused");
  });

  it("the fact is owed once per real change, not on an edit that leaves the status alone", async () => {
    const pb = await playbook("active");
    expect(await setStatus(pb, "active", "active")).toBe(0);
    expect(await factRows(pb)).toHaveLength(0);
    expect(await setStatus(pb, "active", "paused")).toBe(1);
    expect(await factRows(pb)).toHaveLength(1);
  });
});
