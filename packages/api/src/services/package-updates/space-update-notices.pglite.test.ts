/**
 * The pod's admins are told, in ONE notice for the whole pod, that updates of
 * spaces wait; it is refreshed while unread and closes itself. Driven through the real standing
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
import { latestBaseDefaultsVersion } from "../template-apply/base-defaults.js";
import { listInstalledPackages } from "./standing.js";

const CP = "https://cp.example.test";
process.env.CONTROL_PLANE_URL = CP;

const OWNER = randomUUID();
const OTHER = randomUUID();
const ADMIN = randomUUID();
const SPACE = randomUUID();
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** Up to date on Synap's defaults, as a space is from its birth. */
const space = async (
  id: string,
  owner: string,
  name: string,
  template: Record<string, unknown>
) =>
  q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,$4::jsonb)`,
    [
      id,
      name,
      owner,
      JSON.stringify({
        template,
        keep: "me",
        baseDefaults: { version: await latestBaseDefaultsVersion() },
      }),
    ]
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

/** The pod's admins: the seats of its Pod Admin space. */
const admins = async (...ids: string[]) => {
  await q(`delete from workspace_members`);
  await q(`delete from workspaces where system_slug = 'pod-admin'`);
  const id = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1,'Pod Admin',$2,'pod-admin',$3::jsonb)`,
    [
      id,
      ids[0],
      JSON.stringify({
        systemSlug: "pod-admin",
        baseDefaults: { version: await latestBaseDefaultsVersion() },
      }),
    ]
  );
  for (const user of ids)
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'admin')`,
      [randomUUID(), id, user]
    );
};
const NOTHING = { sent: 0, refreshed: 0, closed: 0 };

describe("updates that wait on spaces", () => {
  beforeEach(() => admins(ADMIN));

  it("tells the pod's admins, once, with a number and no name; never the space's owner", async () => {
    expect(await syncSpaceUpdateNotices()).toEqual(NOTHING);
    await space(randomUUID(), OTHER, "Brand", {
      slug: "brand-library",
      version: "h-1",
      state: "active",
      at,
      packs: [{ slug: "business-model", version: "h-1" }],
    });
    await catalog("crm", "h-2");
    await catalog("brand-library", "h-2");
    await catalog("business-model", "h-2");
    expect(await syncSpaceUpdateNotices()).toEqual({ ...NOTHING, sent: 1 });
    // Three updates, two spaces.
    expect(await notices()).toEqual([
      {
        user_id: ADMIN,
        title: "2 spaces have an update waiting",
        status: "unread",
        workspace_url: expect.stringMatching(/\/open\/updates$/),
      },
    ]);
    // The next start, the next sync: nothing more, read or deleted included.
    expect(await syncSpaceUpdateNotices()).toEqual(NOTHING);
    await q(`delete from notifications`);
    expect(await syncSpaceUpdateNotices()).toEqual(NOTHING);
    const { rows } = await q<{ settings: Record<string, unknown> }>(
      `select settings from workspaces where id = $1`,
      [SPACE]
    );
    expect(rows[0]!.settings).toMatchObject({
      keep: "me",
      updateNotices: { crm: { version: "h-2", to: [ADMIN] } },
    });
  });

  it("a newer version refreshes the notice nobody read; once read, it is new news", async () => {
    await catalog("crm", "h-2");
    await syncSpaceUpdateNotices();
    await catalog("crm", "h-3");
    expect(await syncSpaceUpdateNotices()).toEqual({
      ...NOTHING,
      refreshed: 1,
    });
    expect(await notices()).toHaveLength(1);
    await q(`update notifications set status = 'read'`);
    await catalog("crm", "h-4");
    expect(await syncSpaceUpdateNotices()).toEqual({ ...NOTHING, sent: 1 });
    expect(await open()).toEqual(["1 space has an update waiting"]);
  });

  it("closes once nothing waits: accepted, or the space archived", async () => {
    for (const settle of [
      () => accept("h-2"),
      () =>
        q(`update workspaces set archived_at = now() where id = $1`, [SPACE]),
    ]) {
      await q(
        `update workspaces set archived_at = null, settings = settings - 'updateNotices'`
      );
      await accept("h-1");
      await catalog("crm", "h-2");
      expect(await syncSpaceUpdateNotices()).toEqual({ ...NOTHING, sent: 1 });
      await settle();
      expect(await syncSpaceUpdateNotices()).toEqual({ ...NOTHING, closed: 1 });
      expect(await open()).toEqual([]);
    }
  });

  it("the number follows what waits, with no new notice", async () => {
    const second = randomUUID();
    await space(second, OTHER, "Second", {
      slug: "brand-library",
      version: "h-1",
      state: "active",
      at,
    });
    await catalog("crm", "h-2");
    await catalog("brand-library", "h-2");
    await syncSpaceUpdateNotices();
    await accept("h-2");
    expect(await syncSpaceUpdateNotices()).toEqual({
      ...NOTHING,
      refreshed: 1,
    });
    expect(await open()).toEqual(["1 space has an update waiting"]);
  });

  it("counts the spaces the Updates page offers, one with no recorded version included", async () => {
    await space(randomUUID(), OTHER, "Not stamped", {
      slug: "brand-library",
      state: "active",
      at,
    });
    await catalog("crm", "h-2");
    await catalog("brand-library", "h-1");
    await syncSpaceUpdateNotices();
    const offered = (await listInstalledPackages()).filter(
      (p) => p.kind === "workspace" && p.hasUpdate === true
    );
    expect(new Set(offered.flatMap((p) => p.workspaceIds)).size).toBe(2);
    expect(await open()).toEqual(["2 spaces have an update waiting"]);
  });

  it("Synap's defaults are one line, as on the Updates page, however many spaces are behind on them", async () => {
    const said = async () =>
      (
        await q<{ title: string; body: string }>(
          `select title, body from notifications where status = 'unread'`
        )
      ).rows.map((n) => [n.title, n.body.includes("Synap's defaults")]);
    await q(`update workspaces set settings = settings - 'baseDefaults'`);
    expect(await syncSpaceUpdateNotices()).toEqual({ ...NOTHING, sent: 1 });
    const offered = (await listInstalledPackages()).filter(
      (p) => p.hasUpdate === true
    );
    expect(offered.map((p) => [p.name, p.workspaceIds.length])).toEqual([
      ["Synap's defaults", 2],
    ]);
    expect(await said()).toEqual([
      ["Synap's defaults have an update waiting", false],
    ]);
    // Beside a space's own update: the number is the spaces', the defaults a line.
    await catalog("crm", "h-2");
    await syncSpaceUpdateNotices();
    expect(await said()).toEqual([["1 space has an update waiting", true]]);
    // The defaults are accepted: the number stays, the line goes.
    await q(
      `update workspaces set settings = settings || jsonb_build_object('baseDefaults', jsonb_build_object('version', $1::text))`,
      [await latestBaseDefaultsVersion()]
    );
    expect(await syncSpaceUpdateNotices()).toEqual({
      ...NOTHING,
      refreshed: 1,
    });
    expect(await said()).toEqual([["1 space has an update waiting", false]]);
  });

  it("an admin who leaves is told no more, and a new one is told", async () => {
    await catalog("crm", "h-2");
    await syncSpaceUpdateNotices();
    await admins(OTHER);
    expect(await syncSpaceUpdateNotices()).toEqual({
      ...NOTHING,
      sent: 1,
      closed: 1,
    });
    expect(
      (await notices())
        .filter((n) => n.status === "unread")
        .map((n) => n.user_id)
    ).toEqual([OTHER]);
  });

  it("a start and a sync at the same moment leave one notice", async () => {
    // The rule the real table has (migration 0281).
    await h.client!.exec(
      `create unique index if not exists one_open on notifications (user_id, dedupe_key) where dedupe_key is not null and status in ('unread','snoozed')`
    );
    await catalog("crm", "h-2");
    await Promise.all([syncSpaceUpdateNotices(), syncSpaceUpdateNotices()]);
    expect(await open()).toHaveLength(1);
  });
});
