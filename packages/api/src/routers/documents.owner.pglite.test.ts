/**
 * `documents.get` says which entity a document belongs to (`owner`) and
 * whether the reader may share it (`canShare`), through the REAL router, the
 * REAL access layer (`scopedDb` predicate + a key's grant) and the REAL share
 * and publish gates, compiled and run as SQL on PGlite.
 *
 * Rows rule out:
 *  - an owner picked by row order instead of the rule (oldest live entity,
 *    then id): D_MULTI's newer entity is inserted first, D_TIE's two entities
 *    share a creation time, and a trashed older entity is skipped;
 *  - the share door resolving a document to another entity than the one the
 *    read names (`planShare` on D_MULTI);
 *  - an owner the reader may not read reaching them (a key without
 *    `entity.read`): its id or kind leaking, or `canShare` saying `true`
 *    about it (the share gate itself would pass for the person);
 *  - a failed owner read turning into `owner: null`, a failed share read
 *    turning into `false`;
 *  - a viewer offered Share; a policy that denies documents to guests and
 *    links still offering it; an HTML page with no owner never offered its
 *    publication.
 *
 * Cannot see: production Postgres constraints (tables come from the Drizzle
 * definitions without FKs / NOT NULL / enums); the anchor check, which runs
 * only when sharing.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { grantOfScope, runWithGrant } from "@synap/database";
import { documentsRouter } from "./documents.js";
import {
  mayShareRecord,
  planShare,
} from "../services/sharing/share-service.js";

const PERSON = randomUUID(); // owner of WS and DENY
const EDITOR = randomUUID();
const VIEWER = randomUUID();

const WS = randomUUID(); // default policy: guests and links read directly
const DENY = randomUUID(); // policy: documents go to neither guests nor links
const PAGES = randomUUID(); // policy: documents may be published
const ANCHOR = randomUUID(); // a project of WS
const KIND = randomUUID();
const KIND_SLUG = "kind-a"; // any slug: the read names no domain

const D_SOLO = randomUUID(); // no entity points at it
const D_BODY = randomUUID(); // E_BODY's body
const D_MULTI = randomUUID(); // E_OLD (oldest) and E_NEW
const D_TIE = randomUUID(); // two entities created at the same instant
const D_TRASHED_FIRST = randomUUID(); // the oldest owner is trashed
const D_DENY = randomUUID(); // the body of E_DENY, in DENY
const D_PAGE = randomUUID(); // an HTML page in PAGES, no entity

const E_BODY = randomUUID();
const E_OLD = randomUUID();
const E_NEW = randomUUID();
const [E_TIE_LOW, E_TIE_HIGH] = [randomUUID(), randomUUID()].sort();
const E_TRASHED = randomUUID();
const E_LIVE = randomUUID();
const E_DENY = randomUUID();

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

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  for (const id of [PERSON, EDITOR, VIEWER]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,$3)`,
      [randomUUID(), id, id === PERSON ? "owner" : "member"]
    );
  }
  const denyPolicy = {
    exposurePolicy: {
      version: 1,
      kinds: {
        document: {
          guest: { read: "denied", create: "denied" },
          link: { read: "denied", create: "denied" },
        },
      },
    },
  };
  const pagesPolicy = {
    exposurePolicy: {
      version: 1,
      kinds: { document: { public: { read: "direct", create: "denied" } } },
    },
  };
  await q(
    `insert into workspaces (id, name, owner_id, settings) values
       ($1,'Work',$4,'{}'::jsonb),($2,'Closed',$4,$5::jsonb),($3,'Pages',$4,$6::jsonb)`,
    [
      WS,
      DENY,
      PAGES,
      PERSON,
      JSON.stringify(denyPolicy),
      JSON.stringify(pagesPolicy),
    ]
  );
  const member = (ws: string, user: string, role: string) =>
    q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), ws, user, role]
    );
  for (const ws of [WS, DENY, PAGES]) {
    await member(ws, PERSON, "owner");
    await member(ws, EDITOR, "editor");
    await member(ws, VIEWER, "viewer");
  }
  await q(
    `insert into projects (id, name, user_id, workspace_id) values ($1,'Portal',$2,$3)`,
    [ANCHOR, PERSON, WS]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, workspace_id) values ($1,$2,'Kind A','kind','system',null)`,
    [KIND, KIND_SLUG]
  );

  const doc = (id: string, ws: string, type = "markdown") =>
    q(
      `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision, metadata)
       values ($1,$2,$3,'Doc',$4,1,1,'{}'::jsonb)`,
      [id, PERSON, ws, type]
    );
  for (const d of [D_SOLO, D_BODY, D_MULTI, D_TIE, D_TRASHED_FIRST])
    await doc(d, WS);
  await doc(D_DENY, DENY);
  await doc(D_PAGE, PAGES, "html");

  const entity = (
    id: string,
    ws: string,
    documentId: string,
    createdAt: string,
    trashed = false
  ) =>
    q(
      `insert into entities (id, type, profile_id, user_id, workspace_id, document_id, created_at, deleted_at, title)
       values ($1,$2,$3,$4,$5,$6,$7,$8,'e')`,
      [
        id,
        KIND_SLUG,
        KIND,
        PERSON,
        ws,
        documentId,
        createdAt,
        trashed ? new Date() : null,
      ]
    );
  await entity(E_BODY, WS, D_BODY, "2026-01-01T00:00:00Z");
  // The NEWER entity is written first: row order would name it.
  await entity(E_NEW, WS, D_MULTI, "2026-03-01T00:00:00Z");
  await entity(E_OLD, WS, D_MULTI, "2026-01-01T00:00:00Z");
  // Same instant: the higher id is written first.
  await entity(E_TIE_HIGH, WS, D_TIE, "2026-01-01T00:00:00Z");
  await entity(E_TIE_LOW, WS, D_TIE, "2026-01-01T00:00:00Z");
  await entity(E_TRASHED, WS, D_TRASHED_FIRST, "2025-01-01T00:00:00Z", true);
  await entity(E_LIVE, WS, D_TRASHED_FIRST, "2026-01-01T00:00:00Z");
  await entity(E_DENY, DENY, D_DENY, "2026-01-01T00:00:00Z");
}, 120_000);

const ctx = (userId: string) =>
  ({ authenticated: true, userId, workspaceId: null }) as never;
const get = (userId: string, documentId: string) =>
  documentsRouter.createCaller(ctx(userId)).get({ documentId });

describe("owner: the entity whose body the document is", () => {
  it("a document no entity points at has no owner", async () => {
    expect((await get(PERSON, D_SOLO)).owner).toBeNull();
  });

  it("an entity's body names it and its kind, for every member who reads it", async () => {
    for (const reader of [PERSON, EDITOR, VIEWER]) {
      expect((await get(reader, D_BODY)).owner).toEqual({
        entityId: E_BODY,
        profileSlug: KIND_SLUG,
      });
    }
  });

  it("several entities: the oldest, whatever the row order", async () => {
    expect((await get(PERSON, D_MULTI)).owner?.entityId).toBe(E_OLD);
  });

  it("several created at the same instant: the lowest id", async () => {
    expect((await get(PERSON, D_TIE)).owner?.entityId).toBe(E_TIE_LOW);
  });

  it("a trashed entity is never the owner", async () => {
    expect((await get(PERSON, D_TRASHED_FIRST)).owner?.entityId).toBe(E_LIVE);
  });

  it("the share door resolves the document to the SAME entity the read names", async () => {
    const plan = await planShare(h.db as never, PERSON, {
      resourceType: "document",
      resourceId: D_MULTI,
      anchorProjectId: ANCHOR,
      audience: "guest",
    });
    expect(plan.target.id).toBe(E_OLD);
  });
});

describe("owner: only through the reader's floor", () => {
  // A key may read documents of WS but not entities: the body reads, its
  // owner does not.
  const DOCS_ONLY = grantOfScope({
    permissions: ["document.read"],
    workspaceIds: [WS],
  });

  it("CONTROL: the same person with entity.read sees the owner", async () => {
    const res = await runWithGrant(
      grantOfScope({
        permissions: ["document.read", "entity.read"],
        workspaceIds: [WS],
      }),
      () => get(PERSON, D_BODY)
    );
    expect(res.owner?.entityId).toBe(E_BODY);
  });

  it("a reader who may not read the owner gets null and canShare false, nothing of its id or kind", async () => {
    const res = await runWithGrant(DOCS_ONLY, () => get(PERSON, D_BODY));
    expect(res.document.id).toBe(D_BODY);
    expect(res.owner).toBeNull();
    // The person may share it outside this key: a `true` here would say an
    // owner exists.
    expect(
      await mayShareRecord(h.db as never, PERSON, {
        resourceType: "document",
        resourceId: D_BODY,
      })
    ).toBe(true);
    expect(res.canShare).toBe(false);
    const wire = JSON.stringify({ owner: res.owner, canShare: res.canShare });
    expect(wire).not.toContain(E_BODY);
    expect(wire).not.toContain(KIND_SLUG);
  });

  it("a FAILED owner read fails the get, never reads as no owner", async () => {
    await q(`alter table profiles rename to profiles_away`);
    try {
      await expect(get(PERSON, D_BODY)).rejects.toThrow();
    } finally {
      await q(`alter table profiles_away rename to profiles`);
    }
    expect((await get(PERSON, D_BODY)).owner?.entityId).toBe(E_BODY);
  });
});

describe("canShare: the share doors' own gates", () => {
  it("the owner and an editor may share an entity's body; a viewer may not", async () => {
    expect((await get(PERSON, D_BODY)).canShare).toBe(true);
    expect((await get(EDITOR, D_BODY)).canShare).toBe(true);
    expect((await get(VIEWER, D_BODY)).canShare).toBe(false);
  });

  it("a document with no owner cannot be shared (a document follows its entity)", async () => {
    expect((await get(PERSON, D_SOLO)).canShare).toBe(false);
  });

  it("a policy that sends documents to neither guests nor links: false, even for the owner", async () => {
    expect((await get(PERSON, D_DENY)).canShare).toBe(false);
  });

  it("an HTML page with no owner: its publication, where the policy allows it, and never for a viewer", async () => {
    const page = await get(PERSON, D_PAGE);
    expect(page.owner).toBeNull();
    expect(page.canShare).toBe(true);
    expect((await get(VIEWER, D_PAGE)).canShare).toBe(false);
  });

  it("a FAILED share read throws, never reads as false", async () => {
    await q(`alter table workspace_members rename to workspace_members_away`);
    try {
      await expect(
        mayShareRecord(h.db as never, EDITOR, {
          resourceType: "document",
          resourceId: D_BODY,
        })
      ).rejects.toThrow();
    } finally {
      await q(`alter table workspace_members_away rename to workspace_members`);
    }
  });
});
