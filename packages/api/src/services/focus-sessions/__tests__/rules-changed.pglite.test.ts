/**
 * THE `rules_changed` FEED EVENT (K2 W5), through the real `listSessionChanges`
 * on PGlite, over real `skills` rows and the 0554 migration's own triggers: the
 * version row IS the write path, so a raw UPDATE of `skills` here is what any
 * door does.
 *
 * Each case is the input where a wrong feed and the right one differ: one event
 * per write on every OPEN session of the person (never on a closed one, never
 * on another person's), `wake: false`, none for a skill that is no rule or a
 * rule never in force, one when a rule is archived, and a space's rule only for
 * work in that space.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import {
  listSessionChanges,
  type SessionChangeKind,
} from "../session-changes.js";

const OWNER = "person-1";
const OTHER = "person-2";
const SPACE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const tick = () => new Promise((r) => setTimeout(r, 5));

async function session(
  owner: string,
  status = "active",
  workspaceId: string | null = null
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status, created_at, updated_at)
     values ($1, $2, $3, 'Ship it', $4, now(), now())`,
    [id, owner, workspaceId, status]
  );
  return id;
}

async function skill(
  over: {
    category?: string | null;
    approved?: boolean;
    scope?: "pod" | "user" | "workspace";
    workspaceId?: string;
  } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into skills (id, user_id, kind, scope, workspace_id, name, body, status, approved, category)
     values ($1, $2, 'instruction', $3, $4, 'Tone', 'Keep it short.', 'active', $5, $6)`,
    [
      id,
      OWNER,
      over.scope ?? "user",
      over.workspaceId ?? null,
      over.approved ?? true,
      over.category === undefined ? "rule" : over.category,
    ]
  );
  return id;
}

const edit = (id: string, body: string) =>
  q(`update skills set body = $2 where id = $1`, [id, body]);

async function read(sessionId: string, since: Date, userId = OWNER) {
  const page = await listSessionChanges({
    sessionId,
    userId,
    kinds: new Set<SessionChangeKind>(["rules_changed"]),
    since,
  });
  return page!;
}

/** The cursor: after everything seeded, before what the test writes. */
async function cursor(): Promise<Date> {
  await tick();
  const now = new Date();
  await tick();
  return now;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    readFileSync(
      resolve(
        __dirname,
        "../../../../../database/migrations/0554_skill_versions.sql"
      ),
      "utf8"
    )
  );
  for (const id of [OWNER, OTHER])
    await q(`insert into users (id) values ($1)`, [id]);
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'Builder', '{}')`,
    [SPACE, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), SPACE, OWNER]
  );
});

beforeEach(async () => {
  await h.client!.exec(`delete from focus_sessions`);
});

describe("rules_changed on the session change feed", () => {
  it("one rule edit: exactly one event on each open session of the person, not waking", async () => {
    const rule = await skill();
    const open = [await session(OWNER), await session(OWNER, "paused")];
    const closed = await session(OWNER, "closed");
    const theirs = await session(OTHER);
    const since = await cursor();

    await edit(rule, "Keep it very short.");

    for (const id of open) {
      const page = await read(id, since);
      expect(page.events).toHaveLength(1);
      expect(page.events[0]).toMatchObject({
        kind: "rules_changed",
        wake: false,
      });
      // The cursor moves past it: heard once.
      expect((await read(id, new Date(page.nextSince!))).events).toEqual([]);
    }
    expect((await read(closed, since)).events).toEqual([]);
    expect((await read(theirs, since, OTHER)).events).toEqual([]);
  });

  it("several writes between two reads are one event, the latest", async () => {
    const rule = await skill();
    const open = await session(OWNER);
    const since = await cursor();
    await edit(rule, "One.");
    await tick();
    await edit(rule, "Two.");
    expect((await read(open, since)).events).toHaveLength(1);
  });

  it("a new rule and an archived one count; a plain skill and a rule not in force do not", async () => {
    const plain = await skill({ category: null });
    const draft = await skill({ approved: false });
    const live = await skill();
    const open = await session(OWNER);

    let since = await cursor();
    await edit(plain, "Changed.");
    await edit(draft, "Changed.");
    expect((await read(open, since)).events).toEqual([]);

    await skill();
    expect((await read(open, since)).events).toHaveLength(1);

    since = await cursor();
    await q(`update skills set status = 'inactive' where id = $1`, [live]);
    expect((await read(open, since)).events).toHaveLength(1);
  });

  it("a space's rule is news only to work in that space", async () => {
    const rule = await skill({ scope: "workspace", workspaceId: SPACE });
    const inSpace = await session(OWNER, "active", SPACE);
    const elsewhere = await session(OWNER);
    const since = await cursor();
    await edit(rule, "Answer in French.");
    expect((await read(inSpace, since)).events).toHaveLength(1);
    expect((await read(elsewhere, since)).events).toEqual([]);
  });
});
