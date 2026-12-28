/**
 * THE edge read (links plan L4), through the REAL `readEdgeViews` and
 * `getLinksFor` on PGlite. Each case rules a wrong reader out:
 *   - a released or voided link never reads as live: not in the default
 *     read, not in the related panel (a reader without the state filter
 *     lists it: the negative control);
 *   - the history read returns it, with who, when and why, `live: false`;
 *   - a successor makes a link `replaced`, not live;
 *   - a settle snapshot is the outcome of a live link;
 *   - `createLink` / `createLinks` write `state = 'active'` themselves, so a
 *     row they make reads as live with no column default to lean on.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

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
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});

import type { PgTable } from "drizzle-orm/pg-core";
import {
  apiKeys,
  links,
  podMembers,
  projectMembers,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database";
import { readEdgeViews } from "../edge-view-read.js";
import { createLink, createLinks, getLinksFor } from "../links-service.js";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";

const USER = "user-edges";
const S = randomUUID();
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function link(
  to: string,
  over: Record<string, unknown> = {}
): Promise<string> {
  const id = randomUUID();
  const cols = {
    id,
    workspace_id: null,
    from_type: "session",
    from_id: S,
    to_type: "session",
    to_id: to,
    link_type: "blocked_by",
    metadata: "{}",
    created_by: USER,
    created_at: new Date().toISOString(),
    state: "active",
    ...over,
  };
  const keys = Object.keys(cols);
  await q(
    `insert into links (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(cols)
  );
  return id;
}

let LIVE: string;
let RELEASED: string;
let VOIDED: string;
let REPLACED: string;
let SETTLED: string;

beforeAll(async () => {
  await h.init();
  // The links, and what the user read floor (`workspaceLensWhere`) reads: a
  // known user who has joined nothing sees the pod-wide rows.
  for (const t of [
    apiKeys,
    links,
    users,
    workspaces,
    workspaceMembers,
    podMembers,
    projectMembers,
  ])
    await h.client!.exec(pgliteTableDdl(t as unknown as PgTable));
  await q(`insert into users (id) values ($1)`, [USER]);
  // A person reads pod-wide rows through their seat (`podReaderWhere`).
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
    [USER]
  );
  LIVE = await link(randomUUID());
  RELEASED = await link(randomUUID(), {
    state: "released",
    released_at: new Date().toISOString(),
    released_by: "agent-1",
    release_reason: "The blocker was dropped",
  });
  VOIDED = await link(randomUUID(), {
    state: "voided",
    released_at: new Date().toISOString(),
    release_reason: "Made by mistake",
  });
  REPLACED = await link(randomUUID(), { replaced_by_link_id: LIVE });
  SETTLED = await link(randomUUID(), {
    settled: JSON.stringify({
      outcome: "delivered",
      at: "2026-12-14T10:00:00.000Z",
      transitionEventId: "e-1",
    }),
  });
}, 120_000);

const read = (history?: boolean) =>
  readEdgeViews({ userId: USER, end: { kind: "session", id: S }, history });

describe("the edge read", () => {
  it("a released, voided or replaced link never reads as live", async () => {
    const live = await read();
    expect(live.map((e) => e.id).sort()).toEqual([LIVE, SETTLED].sort());
    expect(live.every((e) => e.live)).toBe(true);
    const panel = await getLinksFor(USER, "session", S);
    expect(panel.map((l) => l.id).sort()).toEqual([LIVE, SETTLED].sort());
  });

  it("the history read keeps every row, with who, when and why", async () => {
    const all = await read(true);
    const byId = new Map(all.map((e) => [e.id, e]));
    expect(all).toHaveLength(5);
    expect(byId.get(RELEASED)).toMatchObject({
      outcome: "released",
      live: false,
      releasedBy: "agent-1",
      reason: "The blocker was dropped",
    });
    expect(byId.get(RELEASED)!.releasedAt).not.toBeNull();
    expect(byId.get(VOIDED)).toMatchObject({
      outcome: "voided",
      live: false,
      reason: "Made by mistake",
    });
    expect(byId.get(REPLACED)).toMatchObject({
      outcome: "replaced",
      live: false,
      replacedBy: LIVE,
    });
    expect(byId.get(SETTLED)).toMatchObject({
      outcome: "delivered",
      live: true,
      settledAt: "2026-12-14T10:00:00.000Z",
    });
    expect(byId.get(LIVE)).toMatchObject({
      outcome: "open",
      live: true,
      type: "blocked_by",
      from: { kind: "session", id: S },
    });
  });
});

describe("the older link writers", () => {
  it("write the live state themselves: a row they make reads as live with no column default", async () => {
    // Production has the default (0495); a table without it proves the
    // writer, not the default, said `active` (a writer that leaves it out
    // stores NULL here, which no live read returns).
    await h.client!.exec(`alter table links alter column state drop default`);
    await h.client!.exec(
      `create unique index if not exists links_unique_edge_active on links (from_type, from_id, to_type, to_id, link_type) where state = 'active'`
    );
    const child = randomUUID();
    const edge = (to: string) => ({
      workspaceId: null,
      fromType: "session" as const,
      fromId: child,
      toType: "session" as const,
      toId: to,
      linkType: "spawned_from" as const,
    });
    const one = await createLink(edge(randomUUID()));
    const many = await createLinks([edge(randomUUID()), edge(randomUUID())]);
    expect(one?.state).toBe("active");
    expect(many.map((l) => l.state)).toEqual(["active", "active"]);
    const panel = await getLinksFor(USER, "session", child);
    expect(panel).toHaveLength(3);
  });
});
