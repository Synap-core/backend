/**
 * `defaultPaletteRouteDeps` on PGlite: the REAL SQL of `palette.route`'s two
 * reads. Rows where naive rules disagree, each with its control (the caller's
 * live sessions DO come back, so a narrower answer is the rule at work):
 *  - another person's live session is never read (the owner floor, the same
 *    `sessionReadableWhere` the palette's session rows use);
 *  - a finished, failed, cancelled, stale or not-yet-started session is never
 *    read, whatever its words;
 *  - newest first, cut at the cap given;
 *  - a project lens reads the sessions of its spaces only;
 *  - a link to the anchor counts live and either way, never a released one,
 *    never another anchor's, and only among the sessions asked about.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const pg = drizzle(client);
  return { ...actual, db: pg, getDb: async () => pg };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { focusSessions, links } from "@synap/database";
import { defaultPaletteRouteDeps } from "./palette-route.deps.js";
import type { Principal } from "../../access/door.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const ME = "user-me";
const OTHER = "someone-else";
const W1 = randomUUID();
const W2 = randomUUID();
const P1 = randomUUID();
const ANCHOR = randomUUID();
const ELSEWHERE = randomUUID();
const S: Record<string, string> = {};
const me: Principal = { userId: ME, grant: null };

async function session(
  key: string,
  opts: {
    user?: string;
    status?: string;
    ageHours?: number;
    workspaceId?: string;
    projectId?: string;
  } = {}
) {
  S[key] = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, workspace_id, project_id, metadata, started_at, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, '{}'::jsonb, now(), now(), now() - ($8::text || ' hours')::interval)`,
    [
      S[key],
      opts.user ?? ME,
      `goal ${key}`,
      `title ${key}`,
      opts.status ?? "active",
      opts.workspaceId ?? W1,
      opts.projectId ?? null,
      String(opts.ageHours ?? 1),
    ]
  );
}

async function link(
  from: [string, string],
  to: [string, string],
  state = "active"
) {
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, state, created_at)
     values ($1, $2, $3, $4, $5, 'targets', '{}'::jsonb, $6, now())`,
    [randomUUID(), from[0], from[1], to[0], to[1], state]
  );
}

beforeAll(async () => {
  for (const t of [focusSessions, links]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
  await session("newest", { ageHours: 1 });
  await session("paused", { status: "paused", ageHours: 2 });
  await session("oldest", { ageHours: 9 });
  await session("w2", { workspaceId: W2, ageHours: 3, projectId: P1 });
  await session("foreign", { user: OTHER, ageHours: 1 });
  for (const status of [
    "closed",
    "failed",
    "cancelled",
    "stale",
    "scheduled",
    "forming",
  ]) {
    await session(`ended-${status}`, { status, ageHours: 1 });
  }
  await link(["session", S.newest!], ["entity", ANCHOR]);
  await link(["entity", ANCHOR], ["session", S.paused!]);
  await link(["session", S.oldest!], ["entity", ANCHOR], "released");
  await link(["session", S.w2!], ["entity", ELSEWHERE]);
  await link(["session", S["foreign"]!], ["entity", ANCHOR]);
});

const pod = { kind: "pod" } as const;
const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

describe("defaultPaletteRouteDeps.sessions", () => {
  it("returns the caller's live sessions, newest first; never another person's or an ended one", async () => {
    const rows = await defaultPaletteRouteDeps.sessions(me, pod, 200);
    expect(ids(rows)).toEqual([S.newest, S.paused, S.w2, S.oldest]);
    // The row the choice reads, in full.
    expect(rows[0]).toMatchObject({
      title: "title newest",
      goal: "goal newest",
      status: "active",
      workspaceId: W1,
      projectId: null,
      subjectEntityId: null,
    });
    expect(rows[0]!.updatedAt).toBeInstanceOf(Date);
  });

  it("the other person reads their own session and none of the caller's", async () => {
    const rows = await defaultPaletteRouteDeps.sessions(
      { userId: OTHER, grant: null },
      pod,
      200
    );
    expect(ids(rows)).toEqual([S["foreign"]]);
  });

  it("cuts at the cap, keeping the newest", async () => {
    const rows = await defaultPaletteRouteDeps.sessions(me, pod, 2);
    expect(ids(rows)).toEqual([S.newest, S.paused]);
  });

  it("a project lens reads the sessions of its spaces only", async () => {
    const lens = (spaceIds: string[]) =>
      ({
        kind: "project",
        projectId: P1,
        spaceIds,
        limited: false,
        lens: null,
      }) as const;
    expect(
      ids(await defaultPaletteRouteDeps.sessions(me, lens([W2]), 200))
    ).toEqual([S.w2]);
    expect(
      ids(await defaultPaletteRouteDeps.sessions(me, lens([W1]), 200))
    ).toEqual([S.newest, S.paused, S.oldest]);
    // A lens that reaches no space reads no session.
    expect(await defaultPaletteRouteDeps.sessions(me, lens([]), 200)).toEqual(
      []
    );
  });
});

describe("defaultPaletteRouteDeps.linked", () => {
  const asked = () => [S.newest!, S.paused!, S.oldest!, S.w2!];

  it("a live link to the anchor counts either way; a released one, another anchor's and an unasked session do not", async () => {
    const got = await defaultPaletteRouteDeps.linked(asked(), {
      kind: "entity",
      id: ANCHOR,
    });
    // newest: session -> anchor. paused: anchor -> session. oldest: released.
    // w2: linked to another anchor. foreign: linked, but never asked about.
    expect([...got].sort()).toEqual([S.newest, S.paused].sort());
  });

  it("another anchor kind with the same id matches nothing", async () => {
    const got = await defaultPaletteRouteDeps.linked(asked(), {
      kind: "document",
      id: ANCHOR,
    });
    expect(got.size).toBe(0);
  });

  it("no session asked about is an empty set", async () => {
    const got = await defaultPaletteRouteDeps.linked([], {
      kind: "entity",
      id: ANCHOR,
    });
    expect(got.size).toBe(0);
  });
});
