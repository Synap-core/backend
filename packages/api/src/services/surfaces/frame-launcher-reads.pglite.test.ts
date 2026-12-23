/**
 * The command bar at rest (frame contract 58) on PGlite, through the REAL
 * frame read table (`runFrameReadOp`), the real `signals.needsYou`, the real
 * floors and the real preference readers.
 *
 *   W1, W2  Alice's spaces. WB: Bob's alone.
 *
 * Rows, each ruling out a wrong outcome:
 *  - needs-you: Alice's two owed things count 2 pod-wide whatever space the
 *    bar is drawn on, `top` is the needs-you list's first row, Bob's does not
 *    count (rules out "the page's space narrows it" and "another person's");
 *    a key bound to W2 counts W2 only, and with no space is refused;
 *  - recent: what Alice OPENED, newest first; never Bob's opens, a record she
 *    cannot read, a deleted one, or one pinned but never opened; `limit` and
 *    `kinds` hold;
 *  - launcher: Alice's pins in her order and her tool websites, never Bob's;
 *  - a key bound to a space or bounded by a grant reads neither her opens nor
 *    her pins: FORBIDDEN, never an empty list.
 *
 * Stubbed: `db`/`getDb` → a PGlite drizzle over every schema table; the event
 * repository (no-op); the read-only and audit middlewares.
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
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const noop = new Proxy(
    {},
    { get: (_t, k) => (k === "then" ? undefined : async () => undefined) }
  );
  return { ...actual, db, getDb: async () => db, eventRepository: noop };
});
vi.mock("../../middleware/read-only-guard.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../middleware/audit-log.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { runWithGrant } from "@synap/database";
import type {
  CellBridgeLauncherAnswer,
  CellBridgeNeedsYouCountAnswer,
  CellBridgeReadOp,
  CellBridgeRecentOpenedAnswer,
} from "@synap-core/types/cell-bridge";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const ALICE = randomUUID();
const BOB = randomUUID();
const W1 = randomUUID();
const W2 = randomUUID();
const WB = randomUUID();
const NOTE = randomUUID();
const BOOKMARK = randomUUID();
const E1 = randomUUID(); // W1
const E2 = randomUUID(); // W2
const GONE = randomUUID(); // deleted
const HIDDEN = randomUUID(); // Bob's, in WB
const PINNED = randomUUID(); // pinned, never opened
const BOBS_OPEN = randomUUID(); // Alice's thing that only Bob's state names
const V1 = randomUUID();
const TOOL = randomUUID();
const BOB_TOOL = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const alice = (over: Record<string, unknown> = {}) =>
  ({
    authenticated: true,
    userId: ALICE,
    workspaceId: null,
    ...over,
  }) as unknown as Context;

const read = <T>(
  op: CellBridgeReadOp,
  params: Record<string, string | number> = {},
  ws: string | null = null,
  ctx: Context = alice()
) => runFrameReadOp(ctx, op, params, ws) as Promise<T>;

/** A grant that names one space: what a connected app holds. */
const APP_GRANT = {
  scopes: [{ permissions: ["entity.*.read"], workspaceIds: [W1] }],
  clientId: "app",
};

async function seedOwed(
  user: string,
  ws: string,
  label: string,
  hoursAgo: number
) {
  const slot = {
    kind: "document",
    label,
    status: "pending",
    owner: "human",
    owedSince: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
  };
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, title, status, expected_outputs, agent_ids, metadata, criteria, created_at, updated_at, started_at)
     values ($1,$2,$3,$4,$6,'active',$5::jsonb,'{}','{}'::jsonb,'[]'::jsonb,now(),now(),now())`,
    // goal and title get a parameter each: one text/varchar parameter has no
    // single deduced type.
    [randomUUID(), user, ws, label, JSON.stringify([slot]), label]
  );
}

async function seedEntity(
  id: string,
  user: string,
  ws: string | null,
  title: string,
  profile: [string, string] = [NOTE, "note"],
  properties: Record<string, unknown> = {},
  deleted = false
) {
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, deleted_at, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,now(),now())`,
    [
      id,
      user,
      ws,
      profile[0],
      profile[1],
      title,
      JSON.stringify(properties),
      deleted ? new Date().toISOString() : null,
    ]
  );
}

async function seedOpen(
  user: string,
  id: string,
  type: "entity" | "view",
  minutesAgo: number | null
) {
  await q(
    `insert into user_entity_state (user_id, item_id, item_type, starred, pinned, view_count, last_viewed_at, created_at, updated_at)
     values ($1,$2,$3,false,$4,1,$5,now(),now())`,
    [
      user,
      id,
      type,
      minutesAgo === null,
      minutesAgo === null
        ? null
        : new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    ]
  );
}

beforeAll(async () => {
  await import("@synap/database");
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, user_type) values ($1,'a@x.test','human'), ($2,'b@x.test','human')`,
    [ALICE, BOB]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values
       ($1,'Builder',$4,'{}'::jsonb), ($2,'Brand',$4,'{}'::jsonb), ($3,'Bob only',$5,'{}'::jsonb)`,
    [W1, W2, WB, ALICE, BOB]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values
       ($1,$4,'owner'), ($2,$4,'owner'), ($3,$5,'owner')`,
    [W1, W2, WB, ALICE, BOB]
  );
  await q(
    `insert into profiles (id, slug, display_name, scope, is_active) values
       ($1,'note','Note','system',true), ($2,'bookmark','Bookmark','system',true)`,
    [NOTE, BOOKMARK]
  );
  await seedOwed(ALICE, W1, "Key for Builder", 1);
  await seedOwed(ALICE, W2, "Key for Brand", 2);
  await seedOwed(BOB, WB, "Bob's key", 1);

  await seedEntity(E1, ALICE, W1, "First");
  await seedEntity(E2, ALICE, W2, "Second");
  await seedEntity(GONE, ALICE, W1, "Deleted", [NOTE, "note"], {}, true);
  await seedEntity(HIDDEN, BOB, WB, "Bob secret");
  await seedEntity(PINNED, ALICE, W1, "Pinned only");
  await seedEntity(BOBS_OPEN, ALICE, W1, "Opened by Bob");
  await q(
    `insert into views (id, user_id, workspace_id, type, name, created_at, updated_at)
     values ($1,$2,$3,'table','Leads board',now(),now())`,
    [V1, ALICE, W1]
  );
  await seedOpen(ALICE, E1, "entity", 30);
  await seedOpen(ALICE, E2, "entity", 10);
  await seedOpen(ALICE, V1, "view", 20);
  await seedOpen(ALICE, GONE, "entity", 1);
  await seedOpen(ALICE, HIDDEN, "entity", 2);
  await seedOpen(ALICE, PINNED, "entity", null);
  await seedOpen(BOB, BOBS_OPEN, "entity", 1);

  await seedEntity(TOOL, ALICE, null, "Figma", [BOOKMARK, "bookmark"], {
    url: "https://figma.com",
    tags: ["tool"],
  });
  await seedEntity(BOB_TOOL, BOB, null, "Bob tool", [BOOKMARK, "bookmark"], {
    url: "https://bob.example",
    tags: ["tool"],
  });
  const pin = (slug: string, label: string) => ({
    key: `kind:${slug}`,
    profileSlug: slug,
    viewId: null,
    trackId: null,
    documentId: null,
    label,
    source: "user",
  });
  await q(
    `insert into user_preferences (user_id, ui_preferences, updated_at)
     values ($1,$2::jsonb,now()), ($3,$4::jsonb,now())`,
    [
      ALICE,
      JSON.stringify({
        railPins: {
          pins: [pin("note", "My notes"), pin("bookmark", "Links")],
          seededWorkspaceIds: [],
        },
      }),
      BOB,
      JSON.stringify({
        railPins: {
          pins: [pin("note", "Bob pin")],
          seededWorkspaceIds: [],
        },
      }),
    ]
  );
});

describe("attention.needsYouCount", () => {
  it("counts the person's own, pod-wide, whatever space the bar is on", async () => {
    const podWide = await read<CellBridgeNeedsYouCountAnswer>(
      "attention.needsYouCount"
    );
    expect(podWide.count).toBe(2);
    expect(podWide.top?.title).toBeTruthy();
    expect(JSON.stringify(podWide)).not.toContain("Bob");
    const onW2 = await read<CellBridgeNeedsYouCountAnswer>(
      "attention.needsYouCount",
      {},
      W2
    );
    expect(onW2).toEqual(podWide);
  });

  it("a key bound to one space counts that space, and none with no space", async () => {
    const bound = alice({ keyWorkspaceId: W2, workspaceId: W2 });
    const one = await read<CellBridgeNeedsYouCountAnswer>(
      "attention.needsYouCount",
      {},
      W2,
      bound
    );
    expect(one.count).toBe(1);
    await expect(
      read("attention.needsYouCount", {}, null, alice({ keyWorkspaceId: W2 }))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("resources.recentOpened", () => {
  it("is what the person opened and may still read, newest first", async () => {
    const answer = await read<CellBridgeRecentOpenedAnswer>(
      "resources.recentOpened",
      {},
      W1
    );
    expect(answer.items.map((i) => [i.kind, i.id, i.title])).toEqual([
      ["entity", E2, "Second"],
      ["view", V1, "Leads board"],
      ["entity", E1, "First"],
    ]);
    expect(answer.items[0]!.profileSlug).toBe("note");
    expect(Date.parse(answer.items[0]!.lastOpenedAt)).not.toBeNaN();
  });

  it("holds its limit and its kinds", async () => {
    const two = await read<CellBridgeRecentOpenedAnswer>(
      "resources.recentOpened",
      { limit: 2 }
    );
    expect(two.items.map((i) => i.id)).toEqual([E2, V1]);
    const views = await read<CellBridgeRecentOpenedAnswer>(
      "resources.recentOpened",
      { kinds: "view" }
    );
    expect(views.items.map((i) => i.id)).toEqual([V1]);
  });

  it("is refused to a bound key and to a granted app key", async () => {
    await expect(
      read("resources.recentOpened", {}, W1, alice({ keyWorkspaceId: W1 }))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      runWithGrant(APP_GRANT, () => read("resources.recentOpened", {}, W1))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("launcher.get", () => {
  it("is the person's pins in their order and their apps", async () => {
    const answer = await read<CellBridgeLauncherAnswer>("launcher.get", {}, W1);
    expect(answer.pins).toEqual([
      { kind: "kind", id: "note", title: "My notes" },
      { kind: "kind", id: "bookmark", title: "Links" },
    ]);
    expect(answer.apps).toEqual([
      {
        kind: "website",
        id: TOOL,
        title: "Figma",
        url: "https://figma.com",
      },
    ]);
    expect(answer.truncated).toBeUndefined();
  });

  it("is refused to a bound key and to a granted app key", async () => {
    await expect(
      read("launcher.get", {}, W1, alice({ keyWorkspaceId: W1 }))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      runWithGrant(APP_GRANT, () => read("launcher.get", {}, W1))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
