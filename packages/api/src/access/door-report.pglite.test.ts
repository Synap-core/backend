/**
 * THE DOOR REPORT at its two seams, on PGlite: the real base procedures with a
 * context from the real `createContext`, and the real Hub middleware on a
 * small app. The counts are read back from the `health_snapshots` row the
 * report writes. Stubbed: the split-brain probe.
 *
 * Each claim has its control beside it: the same call with reporting on is
 * counted, so "nothing changed" is never "nothing ran".
 *
 * NOT COVERED: the served Hub app and its sign-in (a stub sets the person),
 * and production Postgres.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** Every statement the code under test sent (not the test's own). */
  queries: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, {
    schema,
    logger: {
      logQuery: (sql: string) => {
        h.queries.push(sql);
      },
    },
  });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { recordFiledProposal } from "@synap/database";
import { TRPCError } from "@trpc/server";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { createContext } from "../context.js";
import { doorReportHubMiddleware } from "../routers/hub-protocol/_middleware/door-report.js";
import type { HubVariables } from "../routers/hub-protocol/rest/_shared.js";
import { protectedProcedure, router } from "../trpc.js";
import {
  DOOR_REPORT_KEY,
  doorReport,
  forgetDoorReportSetting,
  SAMPLES_PER_DOOR_AND_REASON,
  type DoorSample,
} from "./door-report.js";
import { doorMeta, hubDoor, type DoorRule } from "./door-rule.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const VIEWER = randomUUID();
const SPACE = randomUUID();
const RECORD = randomUUID();
const TITLE = "the title nobody may keep";

const CHANGE: DoorRule = {
  class: "governed",
  act: "record.change",
  target: { on: "row", table: "entities", field: "id" },
};

interface Input {
  id: string;
  title?: string;
}
type Caller = Record<string, (i: Input) => Promise<unknown>>;

/** Set below: a router cannot name itself while it is built. */
const self = {} as { caller: (ctx: unknown) => Caller };
const input = (v: unknown) => v as Input;
const ruled = protectedProcedure.meta(doorMeta(CHANGE)).input(input);
const doors = router({
  change: ruled.mutation(({ input: i }) => ({ changed: i.id, title: i.title })),
  sampled: ruled.mutation(() => "done"),
  refuses: ruled.mutation(() => {
    throw new TRPCError({ code: "FORBIDDEN", message: "No, said the body" });
  }),
  files: ruled.mutation(() => {
    recordFiledProposal(randomUUID(), null);
    return { status: "proposed" };
  }),
  outer: ruled.mutation(({ ctx, input: i }) => self.caller(ctx).change!(i)),
  bare: protectedProcedure.input(input).mutation(({ input: i }) => i.id),
});
self.caller = (ctx) => doors.createCaller(ctx as never) as unknown as Caller;

/** One served request of `userId`. */
async function as(userId: string): Promise<Caller> {
  return self.caller(
    await createContext(new Request("http://pod.test/trpc"), {
      get: (key: string) =>
        key === "session"
          ? { identity: { id: userId, traits: { email: `${userId}@x.test` } } }
          : undefined,
    })
  );
}

/** What a call gives its caller, an error included. */
const reply = (p: Promise<unknown>) =>
  p.then(
    (data) => ({ data }),
    (e: TRPCError) => ({ code: e.code, message: e.message })
  );

async function turn(on: boolean) {
  await q(`delete from pod_settings`);
  await q(`insert into pod_settings (settings) values ($1::jsonb)`, [
    JSON.stringify(on ? {} : { doorReport: { enabled: false } }),
  ]);
  forgetDoorReportSetting();
}

interface Detail {
  breakdown: Record<string, number>;
  sample: DoorSample[];
}
/** What was counted since the last look, read back from its stored row. */
async function report(): Promise<{ value: number; raw: string } & Detail> {
  await doorReport.flushNow();
  const { rows } = await q<{ value: number; detail: Detail }>(
    `select value, detail from health_snapshots where metric_key = $1`,
    [DOOR_REPORT_KEY]
  );
  await q(`delete from health_snapshots`);
  expect(rows.length).toBeLessThanOrEqual(1);
  const row = rows[0] ?? { value: 0, detail: { breakdown: {}, sample: [] } };
  return { value: row.value, raw: JSON.stringify(row), ...row.detail };
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const u of [OWNER, VIEWER])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [u, `${u}@t`]
    );
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'space', '{}'::jsonb)`,
    [SPACE, OWNER]
  );
  for (const [user, role] of [
    [OWNER, "owner"],
    [VIEWER, "viewer"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)`,
      [SPACE, user, role]
    );
  await q(
    `insert into entities (id, user_id, workspace_id, title) values ($1, $2, $3, $4)`,
    [RECORD, OWNER, SPACE, TITLE]
  );
}, 120_000);

beforeEach(async () => {
  await turn(true);
  await report();
});

const REFUSED = "refuse|may_not_act|person";

describe("app actions", () => {
  it("the reply is the same with reporting on and off; only on is counted", async () => {
    const viewer = await as(VIEWER);
    const calls = async () => [
      await reply(viewer.change!({ id: RECORD, title: TITLE })),
      await reply(viewer.refuses!({ id: RECORD })),
      await reply(viewer.files!({ id: RECORD })),
    ];
    const on = await calls();
    expect(Object.keys((await report()).breakdown)).toHaveLength(3);
    await turn(false);
    const off = await calls();
    expect((await report()).breakdown).toEqual({});
    expect(off).toEqual(on);
    expect(on).toEqual([
      { data: { changed: RECORD, title: TITLE } },
      { code: "FORBIDDEN", message: "No, said the body" },
      { data: { status: "proposed" } },
    ]);
  });

  it("says what really happened beside the verdict", async () => {
    const [viewer, owner] = [await as(VIEWER), await as(OWNER)];
    await viewer.change!({ id: RECORD });
    await viewer.files!({ id: RECORD });
    await reply(viewer.refuses!({ id: RECORD }));
    await owner.change!({ id: RECORD });
    const { breakdown, value } = await report();
    expect(breakdown).toEqual({
      [`app action|change|${REFUSED}|went through`]: 1,
      [`app action|files|${REFUSED}|became a request`]: 1,
      [`app action|refuses|${REFUSED}|refused`]: 1,
      "app action|change|go ahead|may_act|person|went through": 1,
    });
    expect(value).toBe(2);
  });

  it("a reader that fails changes nothing for the caller", async () => {
    const viewer = await as(VIEWER);
    const before = await reply(viewer.change!({ id: RECORD }));
    await report();
    await h.client!.exec(`alter table entities rename to entities_gone`);
    try {
      expect(await reply(viewer.change!({ id: RECORD }))).toEqual(before);
    } finally {
      await h.client!.exec(`alter table entities_gone rename to entities`);
    }
    expect((await report()).breakdown).toEqual({
      "app action|change|unknown|reader_failed|person|went through": 1,
    });
  });

  it("a door called inside another is counted once, as the outer one", async () => {
    const owner = await as(OWNER);
    await owner.outer!({ id: RECORD });
    expect((await report()).breakdown).toEqual({
      "app action|outer|go ahead|may_act|person|went through": 1,
    });
    // Control: the inner door, called alone, is counted.
    await owner.change!({ id: RECORD });
    expect((await report()).breakdown).toEqual({
      "app action|change|go ahead|may_act|person|went through": 1,
    });
  });

  it("no rule: no database read, nothing counted", async () => {
    const owner = await as(OWNER);
    const readsOf = async (door: string) => {
      h.queries.length = 0;
      await owner[door]!({ id: RECORD });
      return [...h.queries];
    };
    // The base's own probes, kept for the rest of this request.
    await readsOf("bare");
    expect(await readsOf("bare")).toEqual([]);
    expect((await report()).breakdown).toEqual({});
    // Control: a rule is read for.
    expect((await readsOf("change")).join()).toContain("pod_settings");
  });

  it("the sample is bounded and holds ids only", async () => {
    const viewer = await as(VIEWER);
    const calls = SAMPLES_PER_DOOR_AND_REASON + 4;
    for (let i = 0; i < calls; i++)
      await viewer.sampled!({ id: RECORD, title: TITLE });
    const { sample, raw, breakdown } = await report();
    expect(Object.values(breakdown)).toEqual([calls]);
    expect(raw).not.toContain(TITLE);
    expect(sample).toEqual(
      Array.from({ length: SAMPLES_PER_DOOR_AND_REASON }, () => ({
        at: expect.any(String),
        door: "app action|sampled",
        verdict: "refuse",
        reason: "may_not_act",
        outcome: "went through",
        userId: VIEWER,
        agentUserId: null,
        rowIds: [RECORD],
      }))
    );
  });
});

describe("Hub routes", () => {
  const slice = new OpenAPIHono<{ Variables: HubVariables }>();
  slice.use("*", async (c, next) => {
    c.set("userId", VIEWER);
    await next();
  });
  slice.use("*", doorReportHubMiddleware);
  slice.get("/things/active", (c) => c.text("active"));
  slice.get("/things/:id", hubDoor(CHANGE), (c) =>
    c.text(c.req.param("id") ?? "")
  );
  slice.post("/things", hubDoor(CHANGE), async (c) =>
    c.text(await c.req.raw.text(), 201)
  );
  slice.post("/refused/:id", hubDoor(CHANGE), (c) =>
    c.json({ error: "no" }, 403)
  );
  const app = new OpenAPIHono();
  app.route("/api/hub", slice);

  async function send(method: string, path: string, body?: string) {
    const res = await app.request(`/api/hub${path}`, {
      method,
      ...(body
        ? {
            body,
            headers: {
              "content-type": "application/json",
              "content-length": String(Buffer.byteLength(body)),
            },
          }
        : {}),
    });
    return [res.status, await res.text()];
  }

  it("the id comes from the path or the body, and the route still reads its own", async () => {
    const body = `{ "id":"${RECORD}",  "title":"${TITLE}" }`;
    const all = async () => [
      await send("GET", `/things/${RECORD}`),
      await send("POST", "/things", body),
      await send("POST", `/refused/${RECORD}`),
    ];
    const on = await all();
    expect((await report()).breakdown).toEqual({
      [`hub route|GET /things/{id}|${REFUSED}|went through`]: 1,
      [`hub route|POST /things|${REFUSED}|went through`]: 1,
      [`hub route|POST /refused/{id}|${REFUSED}|refused`]: 1,
    });
    await turn(false);
    expect(await all()).toEqual(on);
    expect((await report()).breakdown).toEqual({});
    expect(on).toEqual([
      [200, RECORD],
      [201, body],
      [403, `{"error":"no"}`],
    ]);
  });

  it("a route without a rule does not take the rule of one matched after it", async () => {
    h.queries.length = 0;
    expect(await send("GET", "/things/active")).toEqual([200, "active"]);
    expect(h.queries).toEqual([]);
    expect((await report()).breakdown).toEqual({});
  });
});
