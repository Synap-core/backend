/**
 * An approved request's write and the fact it owes commit together
 * (`materialize-commit.ts`): one fact per approval, none when the write is
 * taken back or there was nothing to write, and a job delivered again after its
 * commit neither writes nor says anything a second time.
 *
 * Real: the worker, the repositories, the owe, on PGlite. Stubbed: the event
 * log (recorded) and the delivery.
 *
 * NEGATIVE CONTROL: owe outside `commitOwedWrite` and "takes the write back"
 * fails; drop `dedupeKey` and "delivered again" fails; ignore the insert's
 * `returning` and "already there" fails.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  logged: [] as Array<{ id: string; type: string }>,
  refuseOwe: false,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema: schema as never });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async (e: { id: string; type: string }) => {
        h.logged.push({ id: e.id, type: e.type });
      },
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/events")>();
  return {
    ...actual,
    oweEvent: async (...args: Parameters<typeof actual.oweEvent>) => {
      if (h.refuseOwe) throw new Error("outbox refused");
      return actual.oweEvent(...args);
    },
    dispatchOwed: async () => 0,
  };
});

import { is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import { handleMaterialize } from "./materializer.js";

const PERSON = randomUUID();
const SPACE = randomUUID();
const PROPOSAL = randomUUID();
const VIEW = randomUUID();

const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;
const owed = () =>
  q<{
    id: string;
    type: string;
    workspace_id: string;
    payload: { subjectId: string; delivery: string; data: unknown };
  }>(`select id, type, workspace_id, payload from event_outbox`);
const viewName = async () =>
  (await q<{ name: string }>(`select name from views where id = $1`, [VIEW]))[0]
    ?.name;

const run = (
  door: string,
  subjectId: string,
  data: Record<string, unknown>,
  eventId = randomUUID()
) => {
  const [subjectType, action] = door.split("/");
  return handleMaterialize({
    id: "job-1",
    name: "materialize",
    data: {
      eventId,
      eventType: `${subjectType}.${action}.validated`,
      subjectType,
      action,
      subjectId,
      userId: PERSON,
      data: { ...data, sourceProposalId: PROPOSAL },
    },
  } as never);
};

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(pgliteTableDdl(value));
  }
  await h.client!.exec(
    `create unique index event_outbox_dedupe on event_outbox (dedupe_key) where dedupe_key is not null`
  );
  await q(
    `insert into proposals (id, workspace_id, status, data) values ($1, $2, 'approved', '{}'::jsonb)`,
    [PROPOSAL, SPACE]
  );
}, 120_000);

beforeEach(async () => {
  h.logged = [];
  h.refuseOwe = false;
  await h.client!.exec(
    `delete from event_outbox; delete from views; delete from relations; delete from project_members;`
  );
  await q(
    `insert into views (id, user_id, workspace_id, type, name) values ($1, $2, $3, 'list', 'Before')`,
    [VIEW, PERSON, SPACE]
  );
});

describe("an approved write and its fact", () => {
  it("commit together, the repository's log row being the fact's own", async () => {
    await run("view/update", VIEW, { name: "After" });
    const facts = await owed();
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      type: "view.update.completed",
      workspace_id: SPACE,
      payload: { subjectId: VIEW },
    });
    expect(h.logged).toEqual([
      { id: facts[0]!.id, type: "view.update.completed" },
    ]);
    expect(await viewName()).toBe("After");
  });

  it("a fact that cannot be owed takes the write back, and the job is retried", async () => {
    h.refuseOwe = true;
    await expect(run("view/update", VIEW, { name: "After" })).rejects.toThrow(
      "outbox refused"
    );
    expect(await viewName()).toBe("Before");
    expect(h.logged).toEqual([]);
    expect(await owed()).toEqual([]);
  });

  it("a job delivered again writes nothing over what a person did since", async () => {
    const eventId = randomUUID();
    await run("view/update", VIEW, { name: "After" }, eventId);
    await q(`update views set name = 'By hand' where id = $1`, [VIEW]);
    await run("view/update", VIEW, { name: "After" }, eventId);
    expect(await viewName()).toBe("By hand");
    expect(await owed()).toHaveLength(1);
    expect(h.logged).toHaveLength(1);
  });

  it("a command that ran is said once, its outcome kept on the request", async () => {
    process.env.SYNAP_LOCAL_TERMINAL = "1";
    await run("command/execute", randomUUID(), { command: "echo hello" });
    const facts = await owed();
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      type: "command.execute.completed",
      payload: {
        delivery: "full",
        data: { command: "echo hello", exitCode: 0 },
      },
    });
    const [request] = await q<{ data: Record<string, unknown> }>(
      `select data from proposals where id = $1`,
      [PROPOSAL]
    );
    expect(request!.data).toMatchObject({
      commandOutcome: { exitCode: 0, stdoutPreview: "hello\n" },
    });
  });

  /** A rule about one kind of thing filters on it. */
  it("a deletion says the kind of what is gone, which the request does not name", async () => {
    const thing = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, $3, 'task', 'Old', '{}'::jsonb)`,
      [thing, PERSON, SPACE]
    );
    await run("entity/delete", thing, { id: thing });
    expect(await owed()).toMatchObject([
      {
        type: "entity.delete.completed",
        payload: { subjectId: thing, data: { profileSlug: "task" } },
      },
    ]);
  });

  it("a project member is owed for every reactor, never logged only", async () => {
    await run("projectMember/create", randomUUID(), {
      projectId: randomUUID(),
      userId: PERSON,
    });
    const [fact] = await owed();
    expect(fact).toMatchObject({
      type: "projectMember.create.completed",
      payload: { delivery: "full" },
    });
  });

  it("a relation names its row; one that is already there owes nothing", async () => {
    const id = randomUUID();
    const edge = {
      id,
      sourceEntityId: randomUUID(),
      targetEntityId: randomUUID(),
      type: "works_with",
    };
    await run("relation/create", id, edge);
    await run("relation/create", id, edge);
    const facts = await owed();
    expect(facts.map((f) => [f.type, f.payload.subjectId])).toEqual([
      ["relation.create.completed", id],
    ]);
  });
});
