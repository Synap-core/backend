/**
 * The owner of a space is told ONCE per version that its template's update
 * waits, and the notice closes itself. Driven through the real standing
 * (`listSpacePackages`) and the real `NotificationService.create` over PGlite
 * tables; only the delivery beyond the row (facts, push, socket) is stubbed.
 *
 * NOT covered: the three callers (the start, the catalog sync, a person's
 * apply). They only call it; `whole-package-updates.pglite.test.ts` drives the
 * apply.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
  return {
    ...actual,
    db,
    getDb: async () => db,
    getCatalogSyncStamps: async () => ({}),
    eventRepository: { append: async () => undefined },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
  oweEvent: async () => ({
    id: randomUUID(),
    at: new Date(),
    type: "notification.created.completed",
    duplicate: false,
  }),
  dispatchOwed: async () => 0,
}));
vi.mock("../../notifications/expo-push.js", () => ({
  sendExpoPush: async () => ({ sent: 0, revoked: 0, failed: 0 }),
}));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { syncSpaceUpdateNotices } from "./space-update-notices.js";

const CP = "https://cp.example.test";
process.env.CONTROL_PLANE_URL = CP;

const OWNER = randomUUID();
const OTHER = randomUUID();
const SPACE = randomUUID();
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const space = (
  id: string,
  owner: string,
  name: string,
  template: Record<string, unknown>
) =>
  q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,$4::jsonb)`,
    [id, name, owner, JSON.stringify({ template, keep: "me" })]
  );
const at = "2026-12-20T00:00:00.000Z";
const catalog = async (slug: string, version: string) => {
  await q(`delete from cp_catalog_cache where slug = $1`, [slug]);
  await q(
    `insert into cp_catalog_cache (source, kind, slug, name, version) values ($1,'template',$2,$3,$4)`,
    [CP, slug, slug, version]
  );
};
const notices = async () =>
  (
    await q<{
      user_id: string;
      title: string;
      status: string;
      workspace_url: string;
    }>(
      `select user_id, title, status, workspace_url from notifications order by created_at, title`
    )
  ).rows;
const open = async () =>
  (await notices()).filter((n) => n.status === "unread").map((n) => n.title);
const accept = (version: string) =>
  q(
    `update workspaces set settings = jsonb_set(settings, '{template,version}', to_jsonb($2::text)) where id = $1`,
    [SPACE, version]
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from notifications; delete from workspaces; delete from cp_catalog_cache;`
  );
  await space(SPACE, OWNER, "Clients", {
    slug: "crm",
    version: "h-1",
    state: "active",
    at,
  });
  await catalog("crm", "h-1");
});

describe("an update of a space's template", () => {
  it("tells the owner once, and opens its review page", async () => {
    expect(await syncSpaceUpdateNotices()).toEqual({ sent: 0, closed: 0 });
    await catalog("crm", "h-2");
    expect(await syncSpaceUpdateNotices()).toEqual({ sent: 1, closed: 0 });
    expect(await notices()).toEqual([
      {
        user_id: OWNER,
        title: "An update waits for Clients",
        status: "unread",
        workspace_url: expect.stringMatching(/\/open\/update\/crm$/),
      },
    ]);
    // The next start, the next sync: nothing more.
    expect(await syncSpaceUpdateNotices()).toEqual({ sent: 0, closed: 0 });
    // Nor once the person read or deleted it.
    await q(`delete from notifications`);
    expect(await syncSpaceUpdateNotices()).toEqual({ sent: 0, closed: 0 });
    // The space's other settings are as they were.
    const [row] = (
      await q<{ settings: Record<string, unknown> }>(
        `select settings from workspaces`
      )
    ).rows;
    expect(row!.settings).toMatchObject({
      keep: "me",
      updateNotices: { crm: "h-2" },
    });
  });

  it("a newer version replaces the notice; accepting closes it", async () => {
    await catalog("crm", "h-2");
    await syncSpaceUpdateNotices();
    await catalog("crm", "h-3");
    expect(await syncSpaceUpdateNotices()).toEqual({ sent: 1, closed: 1 });
    expect(await open()).toHaveLength(1);
    await accept("h-3");
    expect(await syncSpaceUpdateNotices()).toEqual({ sent: 0, closed: 1 });
    expect(await open()).toEqual([]);
  });

  it("each owner hears about their own spaces only, and an extension counts too", async () => {
    await space(randomUUID(), OTHER, "Brand", {
      slug: "brand-library",
      version: "h-1",
      state: "active",
      at,
      packs: [{ slug: "business-model", version: "h-1" }],
    });
    await catalog("brand-library", "h-1");
    await catalog("business-model", "h-2");
    await syncSpaceUpdateNotices();
    expect((await notices()).map((n) => [n.user_id, n.title])).toEqual([
      [OTHER, "An update waits for business-model"],
    ]);
  });

  it("an archived space tells nobody, and closes what was open", async () => {
    await catalog("crm", "h-2");
    await syncSpaceUpdateNotices();
    await q(`update workspaces set archived_at = now()`);
    expect(await syncSpaceUpdateNotices()).toEqual({ sent: 0, closed: 1 });
  });
});
