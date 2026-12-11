/**
 * The ONE events row of an owed fact (durable-events plan E2), on PGlite
 * against the baseline's own `events` table, through the REAL
 * `EventRepository.append`:
 *  - a second append under the same (id, timestamp) is a unique violation
 *    the caller can still TELL (`isUniqueViolation` walks the error's
 *    `cause`): the outbox dispatchers adopt the row instead of retrying it
 *    until it parks;
 *  - `owedEventLogged` sees the row by its id and its own timestamp, and only
 *    at that timestamp;
 *  - the three session facts the door owes in shadow parse through the
 *    repository's schema (`SynapEventSchema`) with their real shapes.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { SynapEvent } from "@synap-core/core";
import { EventRepository } from "../event-repository.js";
import { isUniqueViolation } from "../../utils/pg-errors.js";
import { owedEventLogged } from "../../services/event-outbox.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const BASELINE = readFileSync(
  resolve(HERE, "../../../migrations/0000_baseline_schema.sql"),
  "utf8"
);

let pg: PGlite;
let db: any;
let repo: EventRepository;

beforeAll(async () => {
  const start = BASELINE.indexOf('CREATE TABLE IF NOT EXISTS "events" (');
  expect(start).toBeGreaterThan(-1);
  const create = BASELINE.slice(start, BASELINE.indexOf("\n);", start) + 3);
  pg = new PGlite();
  await pg.exec(create);
  db = drizzle(pg);
  repo = new EventRepository({
    unsafe: async (sql: string, params: unknown[]) =>
      (await pg.query(sql, params)).rows,
  } as never);
});

const SESSION = randomUUID();
const fact = (type: string, data: Record<string, unknown>): SynapEvent =>
  ({
    id: randomUUID(),
    version: "v1",
    type,
    subjectId: SESSION,
    subjectType: "focus_session",
    data,
    metadata: {},
    userId: "person-1",
    workspaceId: randomUUID(),
    sessionId: SESSION,
    source: "api",
    timestamp: new Date("2026-12-10T10:00:00.000Z"),
  }) as SynapEvent;

describe("the owed fact's one events row", () => {
  it("a second append under the same id and time is a unique violation the caller can tell", async () => {
    const e = fact("focus_session.closed.completed", { status: "closed" });
    await repo.append(e);
    let thrown: unknown;
    try {
      await repo.append(e);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(String((thrown as Error).message)).toMatch(/Failed to append event/);
    expect(isUniqueViolation(thrown)).toBe(true);
  });

  it("owedEventLogged sees the row by its id and its own time, only then", async () => {
    const e = fact("focus_session.slot_answered.completed", { text: "yes" });
    expect(await owedEventLogged(db, e.id, e.timestamp as Date)).toBe(false);
    await repo.append(e);
    expect(await owedEventLogged(db, e.id, e.timestamp as Date)).toBe(true);
    expect(
      await owedEventLogged(
        db,
        e.id,
        new Date((e.timestamp as Date).getTime() + 1)
      )
    ).toBe(false);
  });

  it("the three session facts parse and land with their real shapes", async () => {
    const shapes: Array<[string, Record<string, unknown>]> = [
      [
        "focus_session.closed.completed",
        {
          sessionId: SESSION,
          workspaceId: null,
          projectId: null,
          userId: "person-1",
          subjectId: null,
          playbookId: null,
          origin: "manual",
          goal: "g",
          status: "closed",
          verdict: { requiredUnmet: 0 },
          closedAs: "done",
          attached: false,
        },
      ],
      [
        "focus_session.slot_answered.completed",
        { sessionId: SESSION, expectedLabel: "Pick", text: "yes" },
      ],
      [
        "focus_session.stage_changed.completed",
        {
          sessionId: SESSION,
          subjectId: null,
          playbookId: null,
          fromStage: "a",
          toStage: "b",
          workspaceId: null,
          userId: "person-1",
        },
      ],
    ];
    for (const [type, data] of shapes) {
      const e = { ...fact(type, data), id: randomUUID() } as SynapEvent;
      await repo.append(e);
      const r = await pg.query<{ type: string }>(
        "SELECT type FROM events WHERE id = $1",
        [e.id]
      );
      expect(r.rows).toEqual([{ type }]);
    }
  });
});
