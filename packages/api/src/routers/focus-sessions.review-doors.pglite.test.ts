/**
 * The two doors of the review bundle (`review-bundle.ts`): tRPC
 * `focusSessions.reviewBundle` and Hub `GET /focus-sessions/:id/review`.
 * Each answers the owner's bundle, and refuses the same way: another
 * person's session is not found (the session read floor), an output the
 * session does not declare, or an input slot (a criterion's grade), is not
 * found, and no output key is a bad request. Through the real doors on
 * PGlite.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { OpenAPIHono } from "@hono/zod-openapi";
import { TRPCError } from "@trpc/server";
import * as schema from "@synap/database/schema";
import type { HubHono, HubVariables } from "./hub-protocol/rest/_shared.js";

const { focusSessionsRouter } = await import("./focus-sessions.js");
const { registerFocusSessionsRoutes } =
  await import("./hub-protocol/rest/focus-sessions.js");

const OWNER = "user-owner";
const STRANGER = "user-stranger";
const SESSION = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const trpc = (userId: string) =>
  focusSessionsRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
  } as never);

async function hub(userId: string, query: string) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", userId);
    c.set("scopes", ["hub-protocol.read"]);
    await next();
  });
  registerFocusSessionsRoutes(app);
  return app.request(`/focus-sessions/${SESSION}/review${query}`);
}

async function trpcCode(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "OK";
  } catch (err) {
    return err instanceof TRPCError ? err.code : `THREW ${String(err)}`;
  }
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  await h.client!.query(
    `insert into users (id, user_type) values ($1, 'human'), ($2, 'human')`,
    [OWNER, STRANGER]
  );
  await h.client!.query(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs, criteria, metadata, origin, created_at, updated_at, started_at)
     values ($1, $2, 'Write the brief', 'active', $3::jsonb, $4::jsonb, '{}'::jsonb, 'human', now(), now(), now())`,
    [
      SESSION,
      OWNER,
      JSON.stringify([
        { key: "brief", kind: "document", label: "Client brief" },
        {
          key: "check-brief",
          kind: "criterion",
          label: "Check: The brief names the price",
          criterionKey: "brief-names-price",
          outputKey: "brief",
          owner: "human",
          status: "pending",
        },
      ]),
      JSON.stringify([
        {
          key: "brief-names-price",
          statement: "The brief names the price",
          check: { kind: "human" },
          outputKey: "brief",
        },
      ]),
    ]
  );
});

describe("tRPC focusSessions.reviewBundle", () => {
  it("answers the owner's bundle of a declared output", async () => {
    const b = await trpc(OWNER).reviewBundle({
      sessionId: SESSION,
      outputKey: "brief",
    });
    expect(b).toMatchObject({
      version: 1,
      sessionId: SESSION,
      output: { key: "brief", label: "Client brief", reviewKind: "pod_data" },
    });
  });

  it("another person's session is not found", async () => {
    expect(
      await trpcCode(
        trpc(STRANGER).reviewBundle({ sessionId: SESSION, outputKey: "brief" })
      )
    ).toBe("NOT_FOUND");
  });

  it("an undeclared output, or an input slot, is not found", async () => {
    for (const outputKey of ["nope", "check-brief"]) {
      expect(
        await trpcCode(
          trpc(OWNER).reviewBundle({ sessionId: SESSION, outputKey })
        )
      ).toBe("NOT_FOUND");
    }
  });

  it("no output key is a bad request", async () => {
    expect(
      await trpcCode(
        trpc(OWNER).reviewBundle({ sessionId: SESSION, outputKey: "" })
      )
    ).toBe("BAD_REQUEST");
  });
});

describe("Hub GET /focus-sessions/:id/review", () => {
  it("answers the owner's bundle of a declared output", async () => {
    const res = await hub(OWNER, "?outputKey=brief");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      version: 1,
      sessionId: SESSION,
      output: { key: "brief", reviewKind: "pod_data" },
    });
  });

  it("another person's session is 404", async () => {
    expect((await hub(STRANGER, "?outputKey=brief")).status).toBe(404);
  });

  it("an undeclared output, or an input slot, is 404", async () => {
    expect((await hub(OWNER, "?outputKey=nope")).status).toBe(404);
    expect((await hub(OWNER, "?outputKey=check-brief")).status).toBe(404);
  });

  it("no output key is 400", async () => {
    expect((await hub(OWNER, "")).status).toBe(400);
    expect((await hub(OWNER, "?outputKey=")).status).toBe(400);
  });
});
