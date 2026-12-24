/**
 * An entity opens on the surface attached to it (decision D2 of the Display
 * wave, 29 Nov 2026), on PGlite, through the REAL doors: `surfaces.attach |
 * detach` write the `attaches` edge, `profiles.getEffectiveRenderers` with
 * `subjectId` answers the entity's looks (`readEntityLooks`), and that answer
 * goes through the ONE resolution (`resolveObjectRenderer`) as pod admin
 * hands it over. Governance is stubbed: a person's call is allowed.
 *
 *   W  — Alice owns it. Deal E lives in W; deal P is Alice's, in no space.
 *
 * Reachability, not shape: the attached cell must WIN over the entity's
 * legacy mirror (`systemData.renderer`), and once detached the mirror must
 * not come back.
 *
 * A kind that leads its page with an attached page (`presentation.detail:
 * attached-page`, the ui-design kind): its record's first attached HTML page
 * is its detail look with no slot named; a kind that declares nothing keeps
 * its fields.
 *
 * Not seen: production Postgres constraints, the proposal an agent's attach
 * files, a host's own drawing of the answer.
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
vi.mock("../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ allowed: true })),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../../utils/domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));

import {
  resolveObjectRenderer,
  type InstalledRenderer,
} from "@synap-core/types/renderer-resolution";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { surfacesRouter } from "../../routers/surfaces.js";
import { profilesRouter } from "../../routers/profiles.js";

const ALICE = randomUUID();
const CAROL = randomUUID(); // sees nothing of W
const W = randomUUID();
const E = randomUUID(); // a deal in W
const P = randomUUID(); // Alice's deal in no space
const LOOK = randomUUID(); // a cell instance in W: the deal's own page
const VIEW = randomUUID(); // a board in W
const DESIGN_KIND = randomUUID(); // a kind whose page leads with its page
const D = randomUUID(); // a design in W, of that kind
const PAGE = randomUUID(); // an HTML page in W
const NOTES = randomUUID(); // a markdown document in W

const PAGE_CELL = "cell:acme:deal-page";
const MIRROR_CELL = "cell:acme:legacy-page";
const installed: InstalledRenderer[] = [PAGE_CELL, MIRROR_CELL].map((key) => ({
  key,
  runtime: "frame",
  contentKind: "entity-detail",
  viewTypes: [],
}));
const HOST_PAGE = { kind: "cell", cellKey: "cell:bundle:entity-detail" };

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const ctx = (userId: string) =>
  ({ authenticated: true, userId, workspaceId: null }) as never;
const surfaces = (userId = ALICE) => surfacesRouter.createCaller(ctx(userId));
const looksOf = (subjectId: string | undefined, userId = ALICE) =>
  profilesRouter.createCaller(ctx(userId)).getEffectiveRenderers({
    profileSlug: "deal",
    contentKind: "entity-detail",
    ...(subjectId ? { subjectId } : {}),
  });

/** What pod admin draws for the deal's page, from the door's answer. */
async function drawn(entityId: string) {
  const answer = await looksOf(entityId);
  const [row] = (
    await q<{ system_data: unknown }>(
      `select system_data from entities where id=$1`,
      [entityId]
    )
  ).rows;
  return resolveObjectRenderer({
    subject: {
      kind: "entity",
      slot: "entity-detail",
      entityId,
      profileSlug: "deal",
      systemData: row!.system_data,
    },
    effective: { state: "ok", result: answer },
    installed: (key) => installed.find((c) => c.key === key),
    host: { localFallback: () => HOST_PAGE },
  });
}

const mirror = JSON.stringify({
  renderer: { kind: "cell", cellKey: MIRROR_CELL },
});

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The one production constraint the attachment's ON CONFLICT names.
  await h.client!.exec(
    `create unique index on links (from_type, from_id, to_type, to_id, link_type)`
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [W, ALICE]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner')`,
    [W, ALICE]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, system_data)
     values ($1,$2,$3,'deal','Seed round',$5::jsonb), ($4,$2,null,'deal','Side deal',$5::jsonb)`,
    [E, ALICE, W, P, mirror]
  );
  await q(
    `insert into cell_instances (id, workspace_id, user_id, cell_type, config) values ($1,$2,$3,$4,'{"tone":"warm"}'::jsonb)`,
    [LOOK, W, ALICE, PAGE_CELL]
  );
  await q(
    `insert into views (id, workspace_id, user_id, name, type, category) values ($1,$2,$3,'Deal room','bento','structured')`,
    [VIEW, W, ALICE]
  );
  await q(
    `insert into profiles (id, slug, display_name, scope, ui_hints) values ($1,'ui-design','UI Design','system',$2::jsonb)`,
    [
      DESIGN_KIND,
      JSON.stringify({
        presentation: { family: "media", detail: "attached-page" },
      }),
    ]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, profile_id) values ($1,$2,$3,'ui-design','Storage page',$4)`,
    [D, ALICE, W, DESIGN_KIND]
  );
  await q(
    `insert into documents (id, user_id, workspace_id, title, type) values ($1,$2,$3,'Storage page, 3 variants','html'), ($4,$2,$3,'Design notes','markdown')`,
    [PAGE, ALICE, W, NOTES]
  );
}, 60_000);

describe("an entity opens on the surface attached to it", () => {
  it("before anything is attached, the answer says so and the legacy mirror is not read", async () => {
    const answer = await looksOf(E);
    expect(answer.attached).toEqual({
      "entity-detail": null,
      "entity-card": null,
    });
    // A space's entity had its mirror folded into an attachment
    // (conversion p3.surfaces.entity-renderer): a mirror with no attachment
    // is stale, so it does not draw.
    expect(await drawn(E)).toMatchObject({ via: "host-fallback" });
  });

  it("a cell attached in the detail slot wins over the mirror, with its instance's props", async () => {
    const res = await surfaces().attach({
      anchor: { kind: "entity", id: E },
      surface: { type: "cell_instance", id: LOOK },
      slot: "detail",
    });
    expect(res).toMatchObject({ status: "attached" });
    const answer = await looksOf(E);
    expect(answer.attached?.["entity-detail"]).toEqual({
      surface: { type: "cell_instance", id: LOOK },
      body: "cell",
      cellKey: PAGE_CELL,
      props: { tone: "warm" },
    });
    expect(await drawn(E)).toEqual({
      kind: "cell",
      ref: { kind: "cell", cellKey: PAGE_CELL, props: { tone: "warm" } },
      via: "attached-surface",
      readFailed: false,
    });
  });

  it("detached, the look is gone: the mirror does not come back", async () => {
    const res = await surfaces().detach({
      anchor: { kind: "entity", id: E },
      surface: { type: "cell_instance", id: LOOK },
    });
    expect(res).toMatchObject({ status: "detached" });
    expect((await looksOf(E)).attached?.["entity-detail"]).toBe(null);
    expect(await drawn(E)).toMatchObject({ via: "host-fallback" });
  });

  it("a board attached in the detail slot opens the deal on that board", async () => {
    await surfaces().attach({
      anchor: { kind: "entity", id: E },
      surface: { type: "view", id: VIEW },
      slot: "detail",
    });
    expect(await drawn(E)).toEqual({
      kind: "surface",
      surface: { type: "view", id: VIEW },
      body: "bento",
      title: "Deal room",
      via: "attached-surface",
      readFailed: false,
    });
    await surfaces().detach({
      anchor: { kind: "entity", id: E },
      surface: { type: "view", id: VIEW },
    });
  });

  it("an entity in no space keeps its legacy mirror (it could not be folded)", async () => {
    expect((await looksOf(P)).attached?.["entity-detail"]).toEqual({
      surface: null,
      body: "cell",
      cellKey: MIRROR_CELL,
      props: {},
    });
    expect(await drawn(P)).toMatchObject({
      kind: "cell",
      ref: { cellKey: MIRROR_CELL },
      via: "entity-override",
    });
  });

  it("no object named, or one the caller cannot see: no looks in the answer", async () => {
    expect((await looksOf(undefined)).attached).toBe(null);
    expect((await looksOf(E, CAROL)).attached).toBe(null);
    expect((await looksOf("not-a-uuid")).attached).toBe(null);
  });
});

describe("a kind that leads its page with its attached page", () => {
  const designLooks = (subjectId: string) =>
    profilesRouter.createCaller(ctx(ALICE)).getEffectiveRenderers({
      profileSlug: "ui-design",
      contentKind: "entity-detail",
      subjectId,
    });

  it("a design with only a markdown document attached keeps its fields", async () => {
    await surfaces().attach({
      anchor: { kind: "entity", id: D },
      surface: { type: "document", id: NOTES },
    });
    expect((await designLooks(D)).attached?.["entity-detail"]).toBe(null);
  });

  it("its first attached HTML page, in no slot, is its detail look", async () => {
    await surfaces().attach({
      anchor: { kind: "entity", id: D },
      surface: { type: "document", id: PAGE },
    });
    const answer = await designLooks(D);
    expect(answer.attached?.["entity-detail"]).toEqual({
      surface: { type: "document", id: PAGE },
      body: "html",
      title: "Storage page, 3 variants",
    });
    // Through the one resolution, as pod admin hands it over: the design
    // opens on its page.
    expect(
      resolveObjectRenderer({
        subject: {
          kind: "entity",
          slot: "entity-detail",
          entityId: D,
          profileSlug: "ui-design",
        },
        effective: { state: "ok", result: answer },
        installed: (key) => installed.find((c) => c.key === key),
        host: { localFallback: () => HOST_PAGE },
      })
    ).toMatchObject({
      kind: "surface",
      surface: { type: "document", id: PAGE },
      body: "html",
      via: "attached-surface",
    });
  });

  it("a kind that declares no lead keeps its fields with the same page attached", async () => {
    await surfaces().attach({
      anchor: { kind: "entity", id: E },
      surface: { type: "document", id: PAGE },
    });
    expect((await looksOf(E)).attached?.["entity-detail"]).toBe(null);
    await surfaces().detach({
      anchor: { kind: "entity", id: E },
      surface: { type: "document", id: PAGE },
    });
  });
});

// `document` is BOTH an entity kind's slug on real pods (the founder's pod
// has one, pod-wide) and, since Look picker slice 3, a renderer target (a
// document's own look). The target is read BY TARGET, so the entity kind
// keeps answering under its slug.
describe("the entity kind `document` and a document's own look", () => {
  const ENTITY_DOC = randomUUID(); // an entity record of kind `document`
  const ENTITY_DOC_LOOK = randomUUID(); // its own page, a cell in W
  const DOC = randomUUID(); // a document (documents table) in W
  const DOC_LOOK = randomUUID(); // its look, a cell in W
  const REPORT_CELL = "cell:acme:report";

  beforeAll(async () => {
    await q(
      `insert into entities (id, user_id, workspace_id, type, title) values ($1,$2,$3,'document','Signed lease')`,
      [ENTITY_DOC, ALICE, W]
    );
    await q(
      `insert into documents (id, user_id, workspace_id, title, type) values ($1,$2,$3,'Board memo','markdown')`,
      [DOC, ALICE, W]
    );
    await q(
      `insert into cell_instances (id, workspace_id, user_id, cell_type, config)
       values ($1,$2,$3,$4,'{}'::jsonb), ($5,$2,$3,$6,'{"tone":"plain"}'::jsonb)`,
      [ENTITY_DOC_LOOK, W, ALICE, PAGE_CELL, DOC_LOOK, REPORT_CELL]
    );
  });

  it("an entity record of kind `document` still opens on its own attached look", async () => {
    await surfaces().attach({
      anchor: { kind: "entity", id: ENTITY_DOC },
      surface: { type: "cell_instance", id: ENTITY_DOC_LOOK },
      slot: "detail",
    });
    const answer = await profilesRouter
      .createCaller(ctx(ALICE))
      .getEffectiveRenderers({
        profileSlug: "document",
        contentKind: "entity-detail",
        subjectId: ENTITY_DOC,
      });
    expect(answer.attached?.["entity-detail"]).toMatchObject({
      surface: { type: "cell_instance", id: ENTITY_DOC_LOOK },
      body: "cell",
      cellKey: PAGE_CELL,
    });
  });

  it("a document's own look is read by target and draws the document", async () => {
    await surfaces().attach({
      anchor: { kind: "document", id: DOC },
      surface: { type: "cell_instance", id: DOC_LOOK },
      slot: "detail",
    });
    const answer = await profilesRouter
      .createCaller(ctx(ALICE))
      .getEffectiveRenderers({
        target: { kind: "document", id: DOC },
        contentKind: "entity-detail",
      });
    expect(answer.attached?.["entity-detail"]).toEqual({
      surface: { type: "cell_instance", id: DOC_LOOK },
      body: "cell",
      cellKey: REPORT_CELL,
      props: { tone: "plain" },
    });
    const editor = { kind: "cell", cellKey: "cell:bundle:document" };
    expect(
      resolveObjectRenderer({
        subject: {
          kind: "document",
          documentId: DOC,
          documentType: "markdown",
        },
        effective: { state: "ok", result: answer },
        installed: (key) =>
          key === REPORT_CELL
            ? { key, runtime: "frame", contentKind: "document", viewTypes: [] }
            : undefined,
        host: { localFallback: () => editor },
      })
    ).toEqual({
      kind: "cell",
      ref: { kind: "cell", cellKey: REPORT_CELL, props: { tone: "plain" } },
      via: "attached-surface",
      readFailed: false,
    });
    // Someone who cannot see the document reads no look.
    const outsider = await profilesRouter
      .createCaller(ctx(CAROL))
      .getEffectiveRenderers({ target: { kind: "document", id: DOC } });
    expect(outsider.attached).toBe(null);
  });

  it("a document's detail slot holds a cell only: a view there is refused", async () => {
    await expect(
      surfaces().attach({
        anchor: { kind: "document", id: DOC },
        surface: { type: "view", id: VIEW },
        slot: "detail",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // The cell look is untouched.
    const answer = await profilesRouter
      .createCaller(ctx(ALICE))
      .getEffectiveRenderers({ target: { kind: "document", id: DOC } });
    expect(answer.attached?.["entity-detail"]).toMatchObject({
      cellKey: REPORT_CELL,
    });
  });

  it("profileSlug and target together are refused", async () => {
    await expect(
      profilesRouter.createCaller(ctx(ALICE)).getEffectiveRenderers({
        profileSlug: "document",
        target: { kind: "document", id: DOC },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
