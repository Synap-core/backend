/**
 * What an automation writes on a record and the fact it owes commit together
 * (`entity_create`, `entity_update`): one owed fact per write, none when the
 * write or the owe fails, one when a redelivered run writes the same values.
 *
 * Real: the step, the repositories, the owe (`event_outbox`, with 0502's
 * dedupe index), on PGlite. Stubbed: the governance verdict (granted), the
 * event log, and the delivery (events' own tests).
 *
 * NEGATIVE CONTROL: owe on `db` after `commitOwedWrite` instead of in its
 * transaction and "a fact that cannot be owed takes the write back" fails;
 * drop `dedupeKey` and the redelivery case fails.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** The rows the repositories logged, in order. */
  logged: [] as Array<{ id: string; type: string }>,
  dispatched: [] as string[],
  refuseOwe: false,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema: schema as never }),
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
    dispatchOwed: async (owed: Array<{ id: string }>) => {
      h.dispatched.push(...owed.map((o) => o.id));
      return owed.length;
    },
  };
});
vi.mock("../../utils/automation-governance.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkAutomationWriteOrPropose: async () => ({ granted: true }),
}));

import { is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import { executeOutputStep } from "./output.js";
import type { StepContext } from "../automation-executor-types.js";

const OWNER = randomUUID();
const SPACE = randomUUID();
const KIND = randomUUID();
const THING = randomUUID();
/** The runs that write: a run's id is what its records' changes share. */
const RUN = randomUUID();
const OTHER_RUN = randomUUID();

const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;
const owed = () =>
  q<{
    id: string;
    type: string;
    payload: { subjectId: string; data: Record<string, unknown> };
    cause: { transitionId: string } | null;
  }>(`select id, type, payload, cause from event_outbox`);

const run = (
  outputType: string,
  config: Record<string, unknown>,
  automationRunId: string = RUN
) =>
  executeOutputStep(
    { outputType, config },
    {
      trigger: { payload: {}, subject: null },
      steps: {},
      automation: { id: "a1", state: {} },
    } as unknown as StepContext,
    SPACE,
    {
      automationRunId,
      automationId: "auto-1",
      chainDepth: 0,
      rootRunId: automationRunId,
      chainAutomationIds: [],
    },
    OWNER,
    OWNER,
    { nodeId: "node-1", stepRunId: "sr-1" }
  );

const rename = (title: string, runId?: string) =>
  run("entity_update", { entityId: THING, title }, runId);

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(pgliteTableDdl(value));
  }
  await h.client!.exec(
    `create unique index event_outbox_dedupe on event_outbox (dedupe_key) where dedupe_key is not null`
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, is_active, scope) values ($1, 'thing', 'Thing', 'kind', true, 'system')`,
    [KIND]
  );
}, 120_000);

beforeEach(async () => {
  h.logged = [];
  h.dispatched = [];
  h.refuseOwe = false;
  await h.client!.exec("delete from event_outbox; delete from entities;");
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, properties)
     values ($1, $2, $3, 'thing', $4, 'Before', '{}'::jsonb)`,
    [THING, OWNER, SPACE, KIND]
  );
});

const titleOf = async (id: string) =>
  (await q<{ title: string }>(`select title from entities where id = $1`, [id]))
    .map((r) => r.title)
    .join();

describe("entity_update", () => {
  it("owes one fact with the write, and delivers it", async () => {
    await rename("After");
    const rows = await owed();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: "entity.update.completed",
      payload: { subjectId: THING, data: { titleChanged: true } },
      cause: { transitionId: RUN },
    });
    expect(h.dispatched).toEqual([rows[0]!.id]);
    // The delivery appends the one log row; the repository adds none.
    expect(h.logged).toEqual([]);
    expect(await titleOf(THING)).toBe("After");
  });

  it("a fact that cannot be owed takes the write back", async () => {
    h.refuseOwe = true;
    await expect(rename("After")).rejects.toThrow("outbox refused");
    expect(await titleOf(THING)).toBe("Before");
    expect(await owed()).toEqual([]);
    expect(h.dispatched).toEqual([]);
  });

  it("a write that fails owes nothing", async () => {
    await expect(
      run("entity_update", { entityId: randomUUID(), title: "x" })
    ).rejects.toThrow("Entity not found");
    expect(await owed()).toEqual([]);
  });

  it("a redelivered run owes the same change once, another run its own", async () => {
    await rename("After");
    await rename("After");
    expect(await owed()).toHaveLength(1);
    await rename("Later");
    await rename("After", OTHER_RUN);
    expect(await owed()).toHaveLength(3);
  });
});

describe("entity_create", () => {
  const create = () =>
    run("entity_create", { profileSlug: "thing", title: "Made" });

  it("owes one fact, and the repository's log row is that fact's own", async () => {
    const made = (await create()) as { entityId: string };
    const rows = await owed();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: "entity.create.completed",
      payload: { subjectId: made.entityId, data: { profileSlug: "thing" } },
    });
    expect(h.logged).toEqual([
      { id: rows[0]!.id, type: "entity.create.completed" },
    ]);
    expect(h.dispatched).toEqual([rows[0]!.id]);
  });

  it("a fact that cannot be owed leaves no record, no log row", async () => {
    h.refuseOwe = true;
    await expect(create()).rejects.toThrow("outbox refused");
    expect(
      await q(`select id from entities where id <> $1`, [THING])
    ).toHaveLength(0);
    expect(h.logged).toEqual([]);
    expect(await owed()).toEqual([]);
  });
});
