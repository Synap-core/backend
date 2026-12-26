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
  db: null as unknown,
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
  h.db = db;
  return {
    ...actual,
    db,
    getDb: async () => db,
    getCatalogSyncStamps: async () => ({}),
    pendingTemplateDataChanges: async () => [],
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
import {
  answerForNow,
  syncSpaceUpdateNotices,
} from "./space-update-notices.js";
import { latestBaseDefaultsVersion } from "../template-apply/base-defaults.js";
import { sayNotNow } from "./owner-update.js";
import { listPackageUpdates } from "./plan.js";
import { listInstalledPackages } from "./standing.js";
import { notifCenterRouter } from "../../routers/notif-center.js";

const CP = "https://cp.example.test";
process.env.CONTROL_PLANE_URL = CP;

const OWNER = randomUUID();
const OTHER = randomUUID();
const ADMIN = randomUUID();
const SPACE = randomUUID();
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const seat = (space: string, user: string, role: string) =>
  q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
    [randomUUID(), space, user, role]
  );
/** A space with its owner in it; `private_` = no pod admin is. */
const space = async (
  id: string,
  owner: string,
  name: string,
  template: Record<string, unknown>,
  private_ = false
) => {
  await q(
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
  await seat(id, owner, "owner");
  if (!private_) await seat(id, ADMIN, "editor");
};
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
    `delete from notifications; delete from workspace_members; delete from workspaces; delete from cp_catalog_cache; delete from pod_members; delete from users;`
  );
  for (const id of [OWNER, OTHER, ADMIN])
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,'P','human')`,
      [id, `${id}@x.test`]
    );
  await q(`select 1`);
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
  await q(
    `delete from workspace_members where workspace_id in (select id from workspaces where system_slug = 'pod-admin')`
  );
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

  it("reading it or clearing the bell is no answer: it stays the person's, and a newer version is news", async () => {
    await catalog("crm", "h-2");
    await syncSpaceUpdateNotices();
    const needsYou = async () =>
      (
        await notifCenterRouter
          .createCaller({
            db: h.db,
            userId: ADMIN,
            authenticated: true,
          } as never)
          .list({ workspaceId: [], status: "unread", unanswered: true })
      ).notifications.map((n) => n.title);
    for (const status of ["read", "dismissed"]) {
      await q(`update notifications set status = $1`, [status]);
      expect(await syncSpaceUpdateNotices()).toEqual(NOTHING);
      expect(await needsYou()).toEqual(["1 space has an update waiting"]);
    }
    await catalog("crm", "h-3");
    expect(await syncSpaceUpdateNotices()).toEqual({
      ...NOTHING,
      refreshed: 1,
    });
    expect(await open()).toEqual(["1 space has an update waiting"]);
    expect(await notices()).toHaveLength(1);
    await accept("h-3");
    await syncSpaceUpdateNotices();
    expect((await notices()).map((n) => n.status)).toEqual(["actioned"]);
    expect(await needsYou()).toEqual([]);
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
    await seat(SPACE, OTHER, "editor");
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

  describe("a private space no pod admin is in", () => {
    const PRIVATE = randomUUID();
    const wait = async (owner = OTHER) => {
      await accept("h-1");
      await space(
        PRIVATE,
        owner,
        "Journal",
        { slug: "brand-library", version: "h-1", state: "active", at },
        true
      );
      await catalog("brand-library", "h-2");
    };
    const said = async () =>
      (
        await q<{ user_id: string; title: string; body: string; url: string }>(
          `select user_id, title, body, workspace_url as url from notifications where status = 'unread' order by title`
        )
      ).rows;

    it("its owner is told by its name, with the door to it; the admins are not", async () => {
      await wait();
      expect(await syncSpaceUpdateNotices()).toEqual({ ...NOTHING, sent: 1 });
      expect(await said()).toEqual([
        expect.objectContaining({
          user_id: OTHER,
          title: '"Journal" has an update waiting',
          url: expect.stringMatching(
            new RegExp(`/open/update/brand-library\\?space=${PRIVATE}$`)
          ),
        }),
      ]);
      expect(await syncSpaceUpdateNotices()).toEqual(NOTHING);
    });

    /** It has all of this version but a key of the person's. */
    const lacksKey = (id: string, slug: string) =>
      q(
        `update workspaces set settings = jsonb_set(settings, '{template}', $2::jsonb) where id = $1`,
        [
          id,
          JSON.stringify({
            slug,
            version: null,
            pendingVersion: "h-2",
            state: "partial",
            needsSetup: ["capabilities:apify: Needs setup: Apify API token."],
            at,
          }),
        ]
      );

    it("one that only waits for its owner's key: they are told for what, with the door, until it is there", async () => {
      await wait();
      await lacksKey(PRIVATE, "brand-library");
      expect(await syncSpaceUpdateNotices()).toEqual({ ...NOTHING, sent: 1 });
      expect(await said()).toEqual([
        {
          user_id: OTHER,
          title: '"Journal" waits for your setup',
          body: expect.stringContaining("It waits for: Apify API token."),
          url: expect.stringMatching(
            new RegExp(`/open/update/brand-library\\?space=${PRIVATE}$`)
          ),
        },
      ]);
      expect(await syncSpaceUpdateNotices()).toEqual(NOTHING);
      await q(
        `update workspaces set settings = jsonb_set(settings, '{template}', $2::jsonb) where id = $1`,
        [
          PRIVATE,
          JSON.stringify({
            slug: "brand-library",
            version: "h-2",
            state: "active",
            at,
          }),
        ]
      );
      expect(await syncSpaceUpdateNotices()).toEqual({ ...NOTHING, closed: 1 });
    });

    it('…and their "Not now" closes it', async () => {
      await wait();
      await lacksKey(PRIVATE, "brand-library");
      await syncSpaceUpdateNotices();
      await sayNotNow({ userId: OTHER } as never, {
        slug: "brand-library",
        workspaceId: PRIVATE,
      });
      expect(await said()).toEqual([]);
    });

    it("one an admin is in that only waits for a key: no notice, no update to count", async () => {
      await catalog("crm", "h-2");
      await lacksKey(SPACE, "crm");
      expect(await syncSpaceUpdateNotices()).toEqual(NOTHING);
      // It is on their Updates page instead.
      const seen = (await listPackageUpdates({ userId: ADMIN })).spacesToSetUp;
      expect(seen).toMatchObject([{ workspaceId: SPACE, slug: "crm" }]);
      // Not for one who may only look at it: they could not finish it.
      await q(
        `update workspace_members set role = 'viewer' where workspace_id = $1 and user_id = $2`,
        [SPACE, ADMIN]
      );
      expect(
        (await listPackageUpdates({ userId: ADMIN })).spacesToSetUp
      ).toBeUndefined();
    });

    it("beside one the admins can act on: each is said once, to one of them", async () => {
      await wait();
      await catalog("crm", "h-2");
      expect(await syncSpaceUpdateNotices()).toEqual({ ...NOTHING, sent: 2 });
      expect((await said()).map((n) => [n.user_id, n.title])).toEqual([
        [OTHER, '"Journal" has an update waiting'],
        [ADMIN, "1 space has an update waiting"],
      ]);
    });

    it("an owner who is a pod admin gets the grouped notice alone", async () => {
      await wait(ADMIN);
      await catalog("crm", "h-2");
      expect(await syncSpaceUpdateNotices()).toEqual({ ...NOTHING, sent: 1 });
      expect((await said()).map((n) => [n.user_id, n.title])).toEqual([
        [ADMIN, "2 spaces have an update waiting"],
      ]);
    });

    it.each([
      [
        "left the space",
        () =>
          q(`delete from workspace_members where workspace_id = $1`, [PRIVATE]),
      ],
      [
        "was removed from the pod",
        () =>
          q(
            `insert into pod_members (id, user_id, pod_role, removed_at) values ($1,$2,'member',now())`,
            [randomUUID(), OTHER]
          ),
      ],
    ])(
      "an owner who %s: said to the admins, without the space's name",
      async (_how, gone) => {
        await wait();
        await syncSpaceUpdateNotices();
        await gone();
        expect(await syncSpaceUpdateNotices()).toEqual({
          ...NOTHING,
          sent: 1,
          closed: 1,
        });
        const [notice, ...others] = await said();
        expect(others).toEqual([]);
        expect(notice).toMatchObject({
          user_id: ADMIN,
          title: "1 private space has no owner who can accept an update",
        });
        expect(JSON.stringify(notice)).not.toContain("Journal");
        // Beside a space they can act on, it is said in the same notice.
        await catalog("crm", "h-2");
        await syncSpaceUpdateNotices();
        expect(await said()).toEqual([
          expect.objectContaining({
            title: "1 space has an update waiting",
            body: expect.stringContaining(
              "1 private space has no owner who can accept."
            ),
          }),
        ]);
      }
    );
  });

  it('"Not now": that person is told no more of this version, the others are, and a newer one asks again', async () => {
    await admins(ADMIN, OTHER);
    await catalog("crm", "h-2");
    await syncSpaceUpdateNotices();
    await answerForNow(ADMIN, "crm", [SPACE], "h-2");
    const told = async () =>
      (await notices())
        .filter((n) => n.status === "unread")
        .map((n) => n.user_id);
    expect(await told()).toEqual([OTHER]);
    expect(await syncSpaceUpdateNotices()).toEqual(NOTHING);
    // It stays offered.
    expect(
      (await listInstalledPackages()).find((p) => p.slug === "crm")!.hasUpdate
    ).toBe(true);
    await catalog("crm", "h-3");
    await syncSpaceUpdateNotices();
    expect((await told()).sort()).toEqual([ADMIN, OTHER].sort());
  });

  it("Synap's own defaults are the admins' to accept, on a private space too: one line, never its owner's", async () => {
    await space(
      randomUUID(),
      OTHER,
      "Journal",
      { slug: "crm", version: "h-1", state: "active", at },
      true
    );
    await q(`update workspaces set settings = settings - 'baseDefaults'`);
    expect(await syncSpaceUpdateNotices()).toEqual({ ...NOTHING, sent: 1 });
    expect((await notices()).map((n) => [n.user_id, n.title])).toEqual([
      [ADMIN, "Synap's defaults have an update waiting"],
    ]);
  });

  describe("beside spaces: skills, automations, views, agents and capabilities", () => {
    const FIELD = { base: { description: "old" }, to: "new" };
    /** Installed from the marketplace; the catalog has another text now. */
    const skill = async (slug: string, live = "old") => {
      await q(
        `insert into skills (id, user_id, slug, kind, scope, status, approved, name, description, metadata) values ($1,$2,$3,'instruction','pod','active',true,$3,$4,$5::jsonb)`,
        [
          randomUUID(),
          OWNER,
          slug,
          live,
          JSON.stringify({
            marketSource: {
              packageSlug: slug,
              packageVersion: "h-1",
              installedAt: at,
              baseline: FIELD.base,
            },
          }),
        ]
      );
      await q(
        `insert into cp_catalog_cache (source, kind, slug, name, version, definition) values ($1,'skill',$2,$2,'h-2',$3::jsonb)`,
        [
          CP,
          slug,
          JSON.stringify({ skill: { name: slug, description: FIELD.to } }),
        ]
      );
    };
    const capability = async (slug: string) => {
      await q(
        `insert into capabilities (id, name, created_by, template_key, metadata) values ($1,$2,$3,$2,'{"contentHash":"aaaa"}'::jsonb)`,
        [randomUUID(), slug, OWNER]
      );
      await q(
        `insert into cp_catalog_cache (source, kind, slug, name, version, content_hash) values ($1,'capability',$2,$2,'h-2','bbbb')`,
        [CP, slug]
      );
    };
    beforeEach(() =>
      h.client!.exec(`delete from skills; delete from capabilities;`)
    );

    it("many updates are one line, whose number is the rows of the Updates page", async () => {
      await catalog("crm", "h-2");
      for (const slug of ["tone", "facts", "plans"]) await skill(slug);
      // Already as the catalog has it: only its version moved.
      await skill("current", FIELD.to);
      await capability("mail");
      expect(await syncSpaceUpdateNotices()).toEqual({ ...NOTHING, sent: 1 });
      const rows = (await listPackageUpdates({ userId: ADMIN })).updates.filter(
        (u) => u.needs !== "nothing"
      );
      expect(rows.map((u) => u.slug).sort()).toEqual([
        "crm",
        "facts",
        "mail",
        "plans",
        "tone",
      ]);
      expect(await open()).toEqual([`${rows.length} updates are waiting`]);
      // Told once, and nothing more until something new comes.
      expect(await syncSpaceUpdateNotices()).toEqual(NOTHING);
      await skill("news");
      expect(await syncSpaceUpdateNotices()).toEqual({
        ...NOTHING,
        refreshed: 1,
      });
      expect(await open()).toEqual(["6 updates are waiting"]);
    });

    describe("one no admin may write", () => {
      /** Whom each open line is for. */
      const lines = async () =>
        (await notices())
          .filter((n) => n.status === "unread")
          .map((n) => [n.user_id, n.title]);

      it("somebody's own skill: they are told, on the same page, and the admin is not", async () => {
        await skill("tone");
        await q(`update skills set scope = 'user' where slug = 'tone'`);
        expect(await syncSpaceUpdateNotices()).toEqual({ ...NOTHING, sent: 1 });
        expect(await lines()).toEqual([[OWNER, "1 update is waiting"]]);
        expect((await notices())[0]!.workspace_url).toContain("/open/updates");
        expect(await syncSpaceUpdateNotices()).toEqual(NOTHING);
        // "Not now" is theirs alone to say.
        await expect(
          sayNotNow({ userId: OTHER }, { slug: "tone" })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        await sayNotNow({ userId: OWNER }, { slug: "tone" });
        expect(await lines()).toEqual([]);
      });

      it("an automation of a private space: its owner is told; with nobody there, no one is", async () => {
        const PRIVATE = randomUUID();
        await space(PRIVATE, OTHER, "Journal", { slug: "none" }, true);
        await q(
          `insert into automations (id, workspace_id, created_by, name, description, trigger_type, trigger_config, flow_definition, status, metadata) values ($1,$2,$3,'Digest','old','cron','{}'::jsonb,'{"nodes":[],"edges":[]}'::jsonb,'active',$4::jsonb)`,
          [
            randomUUID(),
            PRIVATE,
            OWNER,
            JSON.stringify({
              marketSource: {
                packageSlug: "digest",
                packageVersion: "h-1",
                installedAt: at,
                baseline: FIELD.base,
              },
            }),
          ]
        );
        await q(
          `insert into cp_catalog_cache (source, kind, slug, name, version, definition) values ($1,'automation','digest','digest','h-2',$2::jsonb)`,
          [
            CP,
            JSON.stringify({
              automations: [{ name: "Digest", description: FIELD.to }],
            }),
          ]
        );
        await syncSpaceUpdateNotices();
        expect(await lines()).toEqual([[OTHER, "1 update is waiting"]]);
        await q(
          `insert into pod_members (id, user_id, pod_role, removed_at) values ($1,$2,'member',now())`,
          [randomUUID(), OTHER]
        );
        await syncSpaceUpdateNotices();
        expect(await lines()).toEqual([]);
        await q(`delete from automations`);
      });
    });

    it('"Not now" to one takes it off that person\'s line until its next version', async () => {
      await skill("tone");
      await syncSpaceUpdateNotices();
      expect(await open()).toEqual(["1 update is waiting"]);
      await sayNotNow({ userId: ADMIN }, { slug: "tone" });
      expect(await open()).toEqual([]);
      expect(await syncSpaceUpdateNotices()).toEqual(NOTHING);
      await q(
        `update cp_catalog_cache set version = 'h-3' where slug = 'tone'`
      );
      await syncSpaceUpdateNotices();
      expect(await open()).toEqual(["1 update is waiting"]);
    });

    it("the capabilities' own notice of before is closed: they are in the line", async () => {
      await q(
        `insert into notifications (id, user_id, type, title, body, category, status, group_key, source_type) values ($1,$2,'system.capability_update_available','2 capability updates available','x','system','unread','system:capability_update_available','system')`,
        [randomUUID(), ADMIN]
      );
      await capability("mail");
      await syncSpaceUpdateNotices();
      expect(await open()).toEqual(["1 update is waiting"]);
    });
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
