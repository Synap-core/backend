/**
 * TEAM ROLES, step 5 — HIDDEN FIELDS in what every person reads alike: the
 * search body (Typesense) and the vector AI recall matches on. Neither can be
 * read per viewer, so a field ANY role of the pod hides is left out of both;
 * changing what a role hides queues the records of its kinds again.
 *
 * WHAT IS REAL: the embedding worker (`handleEntityEmbedding`) and its text,
 * the search indexer's entity read (`fetchDocuments`), the role door
 * (`grantRoles.setHiddenFields`: the field check, the save, the queue), on
 * PGlite. STUBBED: the IS (the vector), the vector upsert, the job queue.
 *
 * THE CONTROL: with no role hiding anything, the same worker and indexer
 * carry the value. NEGATIVE CONTROL: take `maskFields` out of the worker (or
 * the indexer) and its row goes red.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { HIDDEN_FIELDS } from "@synap-core/types/grants";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  embedded: [] as string[],
  sent: [] as Array<{ name: string; data: Record<string, unknown> }>,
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
    // The vector upsert (a raw client): nothing to store here.
    sql: async () => [],
  };
});
vi.mock("@synap/jobs/workers/is-embeddings.js", () => ({
  generateEmbedding: async (text: string) => {
    h.embedded.push(text);
    return [0, 0, 0];
  },
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({
    send: async (name: string, data: Record<string, unknown>) => {
      h.sent.push({ name, data });
      return null;
    },
  }),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { db, fieldsHiddenByAnyRole } from "@synap/database";
import { markServedRequest } from "./guest-containment.js";
import { handleEntityEmbedding } from "@synap/jobs/workers/entity-embedding.js";
import { indexingService } from "@synap/search";
import { grantRolesRouter } from "../routers/grant-roles.js";
import { applyTemplateTeamRoles } from "../services/template-team-roles.js";

const OWNER = "hfi-owner";
const W = randomUUID();
const ENGAGEMENT = randomUUID();
const ROLE = randomUUID();
const ENG = randomUUID();
const VALUE = 987654;
const SITE = "North yard";

const q = <T = unknown>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const setHidden = (specs: string[] | null) =>
  q(`update grant_roles set cannot_see = $2::text[] where id = $1`, [
    ROLE,
    specs,
  ]);

async function embeddedText(): Promise<string> {
  h.embedded = [];
  await handleEntityEmbedding({
    data: { entityId: ENG, userId: OWNER },
  } as never);
  expect(h.embedded).toHaveLength(1);
  return h.embedded[0]!;
}
async function indexedDocument(): Promise<string> {
  const docs = await (
    indexingService as unknown as {
      fetchDocuments: (c: string, ids: string[]) => Promise<unknown[]>;
    }
  ).fetchDocuments("entities", [ENG]);
  expect(docs).toHaveLength(1);
  return JSON.stringify(docs[0]);
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // Active pod role names are distinct (a migration's index, not the schema's).
  await h.client!.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS "grant_roles_pod_name_uniq" ON "grant_roles" (lower(btrim("name"))) WHERE "scope" = 'pod' AND "archived_at" IS NULL`
  );
  await q(`insert into users (id, email, user_type) values ($1, $2, 'human')`, [
    OWNER,
    `${OWNER}@example.test`,
  ]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Field',$2,'{}'::jsonb)`,
    [W, OWNER]
  );
  // The pod admin space: what makes the owner a pod admin (`isPodAdmin`).
  const podAdminSpace = randomUUID();
  await q(
    `insert into workspaces (id, name, system_slug, owner_id, settings) values ($1,'Pod admin','pod-admin',$2,'{}'::jsonb)`,
    [podAdminSpace, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$4,'owner'), ($3,$5,$4,'owner')`,
    [randomUUID(), W, randomUUID(), OWNER, podAdminSpace]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), OWNER]
  );
  // A role nobody holds yet: what it hides is still left out of the index.
  await q(
    `insert into grant_roles (id, scope, name, description, permissions, for_people, base, acts, came_from, never_expires)
     values ($1,'pod','Field worker','',ARRAY['*']::text[],true,'editor','{}'::jsonb,'person',false)`,
    [ROLE]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id, origin) values
       ($1,'engagement','Engagement','kind','system','workspace',true,'{}'::jsonb,null,'user')`,
    [ENGAGEMENT]
  );
  for (const slug of ["value", "site"]) {
    const def = randomUUID();
    await q(
      `insert into property_defs (id, slug, value_type) values ($1,$2,'string')`,
      [def, slug]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id) values ($1,$2)`,
      [ENGAGEMENT, def]
    );
  }
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
     values ($1,$2,$3,$4,'engagement','Site visit',$5::jsonb,'{}'::jsonb)`,
    [ENG, OWNER, W, ENGAGEMENT, JSON.stringify({ value: VALUE, site: SITE })]
  );
}, 120_000);

// Hidden fields are switched off in the product (`HIDDEN_FIELDS`): this suite is
// about what they do once on.
HIDDEN_FIELDS.enabled = true;

describe("search and recall leave out what any role hides", () => {
  it("the control: no role hides anything, both carry the value", async () => {
    await setHidden(null);
    expect(await embeddedText()).toContain(String(VALUE));
    expect(await indexedDocument()).toContain(String(VALUE));
  });

  it("the vector's text (AI recall) leaves the value out, keeps the rest", async () => {
    await setHidden(["engagement.value"]);
    const text = await embeddedText();
    expect(text).not.toContain(String(VALUE));
    expect(text).toContain(SITE);
  });

  it("the search body (Typesense) leaves the value out, keeps the rest", async () => {
    await setHidden(["engagement.value"]);
    const doc = await indexedDocument();
    expect(doc).not.toContain(String(VALUE));
    expect(doc).toContain(SITE);
  });
});

describe("changing a role's hidden fields (grantRoles.setHiddenFields)", () => {
  const owner = () => {
    const req = new Request("http://pod.test/trpc/x");
    markServedRequest(req);
    return grantRolesRouter.createCaller({
      authenticated: true,
      userId: OWNER,
      workspaceId: null,
      req,
    } as never) as unknown as {
      setHiddenFields: (i: unknown) => Promise<{
        cannotSee?: string[];
        reindex: { kinds: string[]; records: number; queued: boolean };
      }>;
    };
  };

  it("absent means nothing hidden: a role that hides nothing answers no cannotSee, and hides nothing", async () => {
    const cleared = await owner().setHiddenFields({ id: ROLE, cannotSee: [] });
    // Absent, never `[]` beside `undefined`: the one reading is "nothing hidden".
    expect("cannotSee" in cleared).toBe(false);
    expect((cleared as { cannotSee?: string[] }).cannotSee ?? []).toEqual([]);
    // The mask reads a stored NULL and an empty list alike: nothing hidden.
    expect([...(await fieldsHiddenByAnyRole(db))]).toEqual([]);
    await setHidden([]);
    expect([...(await fieldsHiddenByAnyRole(db))]).toEqual([]);
  });

  it("refuses a field the kind does not have", async () => {
    await expect(
      owner().setHiddenFields({ id: ROLE, cannotSee: ["engagement.price"] })
    ).rejects.toThrow(/no field "price"/);
  });

  it("saves, and queues the kind's records for recall and search again", async () => {
    await setHidden(null);
    h.sent = [];
    const role = await owner().setHiddenFields({
      id: ROLE,
      cannotSee: ["engagement.value"],
    });
    expect(role.cannotSee).toEqual(["engagement.value"]);
    expect(role.reindex).toEqual({
      kinds: ["engagement"],
      records: 1,
      queued: true,
    });
    expect(
      h.sent.map((s) => [s.name, s.data.entityId ?? s.data.documentId])
    ).toEqual([
      ["entity-embedding", ENG],
      ["search-index", ENG],
    ]);
  });
});

describe("a template's team roles (applyTemplateTeamRoles)", () => {
  const TPL = "field-ops";
  const decl = (over: Record<string, unknown> = {}) => ({
    key: "technician",
    label: { en: "Technician", fr: "Technicien terrain" },
    can: { engagement: ["read", "update"] },
    cannotSee: ["engagement.value", "engagement.price"],
    ...over,
  });
  const install = (teamRoles: unknown[]) =>
    applyTemplateTeamRoles({
      userId: OWNER,
      templateSlug: TPL,
      teamRoles,
    });
  const stored = async () =>
    (
      await q<{
        id: string;
        cannot_see: string[] | null;
        permissions: string[];
        came_from: string;
      }>(
        `select id, cannot_see, permissions, came_from from grant_roles where template_slug = $1 and template_key = 'technician'`,
        [TPL]
      )
    ).rows;

  it("installs it once, naming a hidden field that is not real", async () => {
    const [first] = await install([decl()]);
    expect(first).toMatchObject({ key: "technician", status: "created" });
    expect(first!.unknownFields?.map((u) => u.field)).toEqual([
      "engagement.price",
    ]);
    const rows = await stored();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      cannot_see: ["engagement.value"],
      came_from: "template",
    });
    expect(rows[0]!.permissions).toEqual([
      "entity.engagement.read",
      "entity.engagement.update",
    ]);
  });

  it("installed twice: no second role", async () => {
    const [again] = await install([decl()]);
    expect(again!.status).toBe("unchanged");
    expect(await stored()).toHaveLength(1);
  });

  it("the template moves, nobody edited it: the update applies", async () => {
    const [moved] = await install([
      decl({ can: { engagement: ["read", "create", "update"] } }),
    ]);
    expect(moved!.status).toBe("updated");
    expect((await stored())[0]!.permissions).toContain(
      "entity.engagement.create"
    );
  });

  it("a person edits it: the update keeps their edit and asks", async () => {
    const [row] = await stored();
    const req = new Request("http://pod.test/trpc/x");
    markServedRequest(req);
    await (
      grantRolesRouter.createCaller({
        authenticated: true,
        userId: OWNER,
        workspaceId: null,
        req,
      } as never) as unknown as {
        setHiddenFields: (i: unknown) => Promise<unknown>;
      }
    ).setHiddenFields({ id: row!.id, cannotSee: [] });
    const [asks] = await install([decl()]);
    expect(asks!.status).toBe("asks");
    const [kept] = await stored();
    expect(kept!.cannot_see ?? []).toEqual([]);
    expect(kept!.came_from).toBe("person");
  });

  it("a role the template drops is never removed; a name already taken is said", async () => {
    await install([]);
    expect(await stored()).toHaveLength(1);
    const [taken] = await install([
      decl({ key: "other", label: { en: "Field worker" } }),
    ]);
    expect(taken!.status).toBe("name_taken");
  });
});

describe("a pack's role with its base template's key (one role per key)", () => {
  const inspector = (over: Record<string, unknown> = {}) => ({
    key: "inspector",
    label: { en: "Inspector" },
    can: { engagement: ["read"] },
    cannotSee: ["engagement.value"],
    ...over,
  });
  const install = (templateSlug: string, teamRoles: unknown[]) =>
    applyTemplateTeamRoles({ userId: OWNER, templateSlug, teamRoles });
  const rows = async () =>
    (
      await q<{
        name: string;
        template_slug: string;
        cannot_see: string[] | null;
        permissions: string[];
      }>(
        `select name, template_slug, cannot_see, permissions from grant_roles where template_key = 'inspector' and archived_at is null`
      )
    ).rows;

  it("the pack adds to the base's role: one role, hidden fields and permissions unioned, the base's name kept", async () => {
    expect((await install("operations", [inspector()]))[0]!.status).toBe(
      "created"
    );
    const [merged] = await install("menteo", [
      inspector({
        label: { en: "Technicien terrain" },
        can: { engagement: ["read", "update"] },
        cannotSee: ["engagement.value", "engagement.site"],
      }),
    ]);
    expect(merged!.status).toBe("merged");
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      name: "Inspector",
      template_slug: "operations",
      cannot_see: ["engagement.site", "engagement.value"],
    });
    expect(all[0]!.permissions).toEqual([
      "entity.engagement.read",
      "entity.engagement.update",
    ]);
  });

  it("an overlay never narrows the base's hidden set, nor does the base's own update", async () => {
    const [pack] = await install("menteo", [inspector({ cannotSee: [] })]);
    expect(pack!.status).toBe("unchanged");
    const [base] = await install("operations", [inspector({ cannotSee: [] })]);
    expect(base!.status).toBe("unchanged");
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]!.cannot_see).toEqual(["engagement.site", "engagement.value"]);
  });
});
