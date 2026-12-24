/**
 * Pod admin's two Display reads, on PGlite, through the REAL tRPC doors:
 *
 *   - `surfaces.listAttached`: every `attaches` edge in the caller's spaces
 *     (through the access layer: not a space the admin is not a member of,
 *     finding 3dfff220), newest first, paged by a microsecond keyset, narrowed
 *     by slot and space (one, the pod-wide ones, or a project's spaces the
 *     caller reads), with the object's, the surface's and the person's
 *     names; a gone or unreadable name is `null`, never a dropped row.
 *   - `profiles.kindLooks`: a page of kinds, each kind's card and detail
 *     renderer and its source through the one resolution.
 *
 * Both are pod-admin doors: a member who is not an admin is refused.
 *
 * Not seen: production Postgres plans (the `links` type index), and how the
 * page draws the answer (pod admin's own tests).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  admins: new Set<string>(),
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
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: vi.fn(async (userId: string) => h.admins.has(userId)),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { surfacesRouter } from "../../routers/surfaces.js";
import { profilesRouter } from "../../routers/profiles.js";

const ADMIN = randomUUID();
const MEMBER = randomUUID();
const OTHER = randomUUID(); // owns a space the admin is not a member of
const W = randomUUID();
const W2 = randomUUID();
const W3 = randomUUID(); // OTHER's space
const SECRET = randomUUID(); // OTHER's entity in W3
const DEAL = randomUUID();
const NOTE = randomUUID();
const PROJECT = randomUUID();
const BOARD = randomUUID();
const PAGE = randomUUID();
const CELL = randomUUID();
const GONE = randomUUID(); // a document that is not there any more
const [L1, L2, L3, L4] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
  randomUUID(),
];

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const ctx = (userId: string) =>
  ({ authenticated: true, userId, workspaceId: null }) as never;
const surfaces = (userId = ADMIN) => surfacesRouter.createCaller(ctx(userId));
const profiles = (userId = ADMIN) => profilesRouter.createCaller(ctx(userId));

beforeAll(async () => {
  h.admins.add(ADMIN);
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email, name) values ($1,'a@x.test','Ada')`, [
    ADMIN,
  ]);
  await q(`insert into users (id, email, name) values ($1,'o@x.test','Otto')`, [
    OTHER,
  ]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Sales',$3,'{}'::jsonb), ($2,'Builder',$3,'{}'::jsonb)`,
    [W, W2, ADMIN]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Otto''s space',$2,'{}'::jsonb)`,
    [W3, OTHER]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title) values ($1,$2,$3,'deal','Otto private deal')`,
    [SECRET, OTHER, W3]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title) values ($1,$3,$4,'deal','Seed round'), ($2,$3,$4,'note','Kickoff')`,
    [DEAL, NOTE, ADMIN, W]
  );
  await q(
    `insert into projects (id, workspace_id, user_id, name) values ($1,$2,$3,'Display wave')`,
    [PROJECT, W2, ADMIN]
  );
  await q(
    `insert into views (id, workspace_id, user_id, name, type, category) values ($1,$2,$3,'Wave cockpit','bento','structured')`,
    [BOARD, W2, ADMIN]
  );
  await q(
    `insert into documents (id, user_id, workspace_id, title, type) values ($1,$2,$3,'Q4 investor update','html')`,
    [PAGE, ADMIN, W]
  );
  await q(
    `insert into cell_instances (id, workspace_id, user_id, cell_type, config) values ($1,$2,$3,'cell:acme:deal-card','{}'::jsonb)`,
    [CELL, W, ADMIN]
  );
  // Four attachments, oldest first: L1 … L4.
  const edge = (
    id: string,
    ws: string,
    fromType: string,
    fromId: string,
    toType: string,
    toId: string,
    meta: Record<string, unknown>,
    minutesAgo: number
  ) =>
    q(
      `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by, created_at)
       values ($1,$2,$3,$4,$5,$6,'attaches',$7::jsonb,$8, now() - ($9 || ' minutes')::interval)`,
      [
        id,
        ws,
        fromType,
        fromId,
        toType,
        toId,
        JSON.stringify(meta),
        ADMIN,
        String(minutesAgo),
      ]
    );
  await edge(
    L1,
    W,
    "entity",
    DEAL,
    "document",
    PAGE,
    { position: 0, slot: "detail" },
    40
  );
  await edge(
    L2,
    W2,
    "project",
    PROJECT,
    "view",
    BOARD,
    { position: 0, slot: "detail" },
    30
  );
  await edge(
    L3,
    W,
    "entity",
    DEAL,
    "cell_instance",
    CELL,
    { position: 1, slot: "card", label: "Investor card" },
    20
  );
  await edge(L4, W, "entity", NOTE, "document", GONE, { position: 0 }, 10);
  // Not an attachment: never listed.
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, created_at)
     values ($1,'entity',$2,'entity',$3,'related','{}'::jsonb, now())`,
    [randomUUID(), DEAL, NOTE]
  );

  await q(
    `insert into profiles (id, slug, display_name, scope, is_active, default_renderers) values
     ($1,'deal','Deal','system',true,'{"entity-card":{"kind":"cell","cellKey":"deal-card","props":{}}}'::jsonb),
     ($2,'note','Note','system',true,'{}'::jsonb)`,
    [randomUUID(), randomUUID()]
  );
  await q(
    `insert into renderer_bindings (id, scope_kind, user_id, subject_kind, content_kind, surface, ref, created_by)
     values ($1,'pod',null,'note','entity-detail','app','{"kind":"cell","cellKey":"note-page","props":{}}'::jsonb,$2),
            ($3,'user',$2,'deal','entity-detail','app','{"kind":"cell","cellKey":"my-deal-page","props":{}}'::jsonb,$2)`,
    [randomUUID(), ADMIN, randomUUID()]
  );
}, 60_000);

describe("surfaces.listAttached: every attached surface across the pod", () => {
  it("lists the attachments newest first with the names the page shows", async () => {
    const page = await surfaces().listAttached({ limit: 10 });
    expect(page.nextCursor).toBeNull();
    expect(page.rows.map((r) => r.linkId)).toEqual([L4, L3, L2, L1]);
    const [gone, card, board, html] = page.rows;
    expect(html).toMatchObject({
      anchor: {
        kind: "entity",
        id: DEAL,
        title: "Seed round",
        entityKind: "deal",
      },
      surface: {
        type: "document",
        id: PAGE,
        body: "html",
        title: "Q4 investor update",
      },
      slot: "detail",
      workspaceId: W,
      attachedBy: { id: ADMIN, name: "Ada" },
    });
    expect(board).toMatchObject({
      anchor: { kind: "project", title: "Display wave", entityKind: null },
      surface: { body: "bento", title: "Wave cockpit" },
    });
    // The attachment's own label wins over the surface's name.
    expect(card).toMatchObject({
      surface: { type: "cell_instance", body: "cell", title: "Investor card" },
      slot: "card",
    });
    // A surface that is gone is still listed, named null, so it can be seen.
    expect(gone).toMatchObject({
      anchor: { title: "Kickoff" },
      surface: { id: GONE, body: null, title: null },
      slot: null,
    });
  });

  it("pages by keyset without a gap or a repeat", async () => {
    const first = await surfaces().listAttached({ limit: 3 });
    expect(first.rows.map((r) => r.linkId)).toEqual([L4, L3, L2]);
    expect(first.nextCursor).not.toBeNull();
    const second = await surfaces().listAttached({
      limit: 3,
      cursor: first.nextCursor,
    });
    expect(second.rows.map((r) => r.linkId)).toEqual([L1]);
    expect(second.nextCursor).toBeNull();
  });

  it("narrows by slot and by space", async () => {
    const detail = await surfaces().listAttached({ slot: "detail" });
    expect(detail.rows.map((r) => r.linkId)).toEqual([L2, L1]);
    const builder = await surfaces().listAttached({ workspaceId: W2 });
    expect(builder.rows.map((r) => r.linkId)).toEqual([L2]);
  });

  it("is refused to a member who is not a pod admin", async () => {
    await expect(surfaces(MEMBER).listAttached({})).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("refuses a cursor it did not give", async () => {
    await expect(
      surfaces().listAttached({ cursor: "not-a-cursor" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  // The scope is the caller's spaces (the access layer), not the whole pod:
  // finding 3dfff220 (no pod-admin read mode yet). Inserted last, so the
  // tests above see only the four seeded attachments.
  it("lists only the caller's spaces: another's space is not listed, a name the caller cannot read is null", async () => {
    const hidden = randomUUID();
    const unreadable = randomUUID();
    // In OTHER's space: the admin is not a member, the attachment is not listed.
    await q(
      `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by, created_at)
       values ($1,$2,'entity',$3,'document',$4,'attaches','{"slot":"scope"}'::jsonb,$5, now())`,
      [hidden, W3, SECRET, PAGE, OTHER]
    );
    // In the admin's space, anchored on OTHER's private entity: listed, its
    // name unreadable, so null (never the private title).
    await q(
      `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by, created_at)
       values ($1,$2,'entity',$3,'document',$4,'attaches','{"slot":"scope"}'::jsonb,$5, now() - interval '1 minute')`,
      [unreadable, W, SECRET, PAGE, ADMIN]
    );
    const page = await surfaces().listAttached({ slot: "scope" });
    expect(page.rows.map((r) => r.linkId)).toEqual([unreadable]);
    expect(page.rows[0]).toMatchObject({
      anchor: { kind: "entity", id: SECRET, title: null, entityKind: null },
      surface: { id: PAGE, title: "Q4 investor update" },
    });
    // Unfiltered too: the scope is the access layer's, not the slot filter.
    const all = await surfaces().listAttached({ limit: 100 });
    expect(all.rows.map((r) => r.linkId)).not.toContain(hidden);
  });

  it("pages two attachments of the same millisecond without a gap", async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    // Same millisecond, different microseconds: a Date (ms) cursor would cut
    // between them and skip b.
    await q(
      `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by, created_at)
       values ($1,$3,'entity',$4,'document',$5,'attaches','{"slot":"tie"}'::jsonb,$6,'2026-01-01T00:00:00.123456Z'),
              ($2,$3,'entity',$4,'document',$5,'attaches','{"slot":"tie"}'::jsonb,$6,'2026-01-01T00:00:00.123100Z')`,
      [a, b, W, DEAL, PAGE, ADMIN]
    );
    const first = await surfaces().listAttached({ slot: "tie", limit: 1 });
    expect(first.rows.map((r) => r.linkId)).toEqual([a]);
    const second = await surfaces().listAttached({
      slot: "tie",
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(second.rows.map((r) => r.linkId)).toEqual([b]);
    expect(second.nextCursor).toBeNull();
  });

  // Display opened in a space or a project (founder, 15 Dec 2026).
  it("narrows to a project's spaces the caller reads, and to the pod-wide ones with workspaceId null", async () => {
    // The project (homed in Builder) also uses Otto's space, where the admin
    // holds no seat: that space is not read.
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata)
       values ($1,'project',$2,'workspace',$3,'uses','{}'::jsonb)`,
      [randomUUID(), PROJECT, W3]
    );
    const inProject = await surfaces().listAttached({
      projectId: PROJECT,
      limit: 100,
    });
    expect(inProject.rows.map((r) => r.linkId)).toEqual([L2]);
    // A space named outright wins over the project.
    const named = await surfaces().listAttached({
      projectId: PROJECT,
      workspaceId: W,
      slot: "detail",
    });
    expect(named.rows.map((r) => r.linkId)).toEqual([L1]);
    // A project the caller cannot see lists nothing, never the whole pod.
    const unknown = await surfaces().listAttached({ projectId: randomUUID() });
    expect(unknown.rows).toEqual([]);

    const podWide = randomUUID();
    await q(
      `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by, created_at)
       values ($1,null,'entity',$2,'document',$3,'attaches','{"slot":"pod"}'::jsonb,$4, now())`,
      [podWide, DEAL, PAGE, ADMIN]
    );
    const onlyPodWide = await surfaces().listAttached({
      workspaceId: null,
      limit: 100,
    });
    expect(onlyPodWide.rows.map((r) => r.linkId)).toEqual([podWide]);
    // Omitted is everything, the pod-wide one included.
    const all = await surfaces().listAttached({ limit: 100 });
    expect(all.rows.map((r) => r.linkId)).toEqual(
      expect.arrayContaining([podWide, L1, L2])
    );
  });
});

describe("profiles.kindLooks: how a page of kinds looks", () => {
  it("answers each kind's card and detail with where the choice comes from", async () => {
    const { looks } = await profiles().kindLooks({
      profileSlugs: ["deal", "note"],
    });
    expect(looks).toEqual([
      {
        profileSlug: "deal",
        status: "ok",
        card: {
          ref: { kind: "cell", cellKey: "deal-card", props: {} },
          source: "profile",
        },
        // The caller's own choice wins: "yours" is the nearest.
        detail: {
          ref: { kind: "cell", cellKey: "my-deal-page", props: {} },
          source: "user",
        },
      },
      {
        profileSlug: "note",
        status: "ok",
        card: {
          ref: { kind: "cell", cellKey: "__entity-block", props: {} },
          source: "default",
        },
        detail: {
          ref: { kind: "cell", cellKey: "note-page", props: {} },
          source: "pod",
        },
      },
    ]);
  });

  it("is refused to a member who is not a pod admin", async () => {
    await expect(
      profiles(MEMBER).kindLooks({ profileSlugs: ["deal"] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
