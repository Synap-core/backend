/**
 * A person invited to ONE space opens a company a role shares with that space,
 * and through it nothing that lies outside: the real doors on PGlite
 * (`entities.get` / `entities.list`, `relations.getConnections` / `getRelated`,
 * `graph.getObjectGraph` / `getSubgraph`, one document).
 *
 * ACME wears three roles: `client`, granted to CLIENTS; `patient`, granted to
 * OTHER; and a `lead` kept in OTHER. It is linked, by edges kept in CLIENTS, to
 * a colleague's task there and to three records outside: one kept in OTHER, one
 * shared with OTHER only, and a private one. A field of ACME names one of them.
 *
 * Inside is seen (the client role, the task), so nothing here is empty by
 * accident; the author, who reads all of it, is the control.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: (sql: string, params?: unknown[]) => Promise<unknown>;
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
  return { ...actual, db, getDb: async () => db };
});

import { db } from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { entitiesRouter } from "../routers/entities.js";
import { graphRouter } from "../routers/graph.js";
import { relationsRouter } from "../routers/relations.js";
import { canUserSeeChannel } from "../utils/channel-visibility.js";
import { loadReadableDocument } from "../utils/document-edit-access.js";

const AUTHOR = randomUUID();
const SEATED = randomUUID();
const CLIENTS = randomUUID();
const OTHER = randomUUID();
const KIND = randomUUID();
const CLIENT = randomUUID();
const PATIENT = randomUUID();
const LEAD = randomUUID();
const FIELD = randomUUID();
const ACME = randomUUID();
const TASK = randomUUID();
/** The author's own conversations with ACME: in no space, in the reader's. */
const MAIL = randomUUID();
const MAIL_IN_SPACE = randomUUID();
/** ACME's own room (its comments): it follows the record. */
const ROOM = randomUUID();
/** Each record outside, with the document that is its body. */
const OUTSIDE = {
  "kept in another space": { id: randomUUID(), doc: randomUUID() },
  "shared with another space only": { id: randomUUID(), doc: randomUUID() },
  private: { id: randomUUID(), doc: randomUUID() },
};
const [KEPT, SHARED_ELSEWHERE, PRIVATE] = Object.values(OUTSIDE);
/** What an answer to the seated person must never say. */
const UNSAID = [
  "Outside",
  "only for the other space",
  "-elsewhere",
  "Mail with Acme",
  MAIL,
  MAIL_IN_SPACE,
  PATIENT,
  LEAD,
  OTHER,
  ...Object.values(OUTSIDE).flatMap((x) => [x.id, x.doc]),
];

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const ctx = (userId: string) =>
  ({
    authenticated: true,
    userId,
    user: { id: userId },
    session: { id: "session" },
    workspaceId: null,
  }) as never;
const records = (userId: string) => entitiesRouter.createCaller(ctx(userId));
const links = (userId: string) => relationsRouter.createCaller(ctx(userId));
const graph = (userId: string) => graphRouter.createCaller(ctx(userId));

const saysNothingOutside = (answer: unknown) => {
  const text = JSON.stringify(answer);
  expect(UNSAID.filter((word) => text.includes(word))).toEqual([]);
};
const idsOf = (rows: Array<{ id: string }>) => rows.map((r) => r.id).sort();

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [AUTHOR, SEATED])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  for (const [id, name] of [
    [CLIENTS, "Clients"],
    [OTHER, "Elsewhere"],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [id, name, AUTHOR]
    );
  // The seat is all this person has: no `pod_members` row.
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), CLIENTS, SEATED]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints) values
       ($1, 'company', 'Company', 'kind', 'system', 'pod', true, '{}'::jsonb),
       ($2, 'client', 'Client', 'role', 'shared', 'pod', true, '{}'::jsonb),
       ($3, 'patient-elsewhere', 'Patient', 'role', 'shared', 'pod', true, '{}'::jsonb),
       ($4, 'lead-elsewhere', 'Lead', 'role', 'workspace', 'workspace', true, '{}'::jsonb)`,
    [KIND, CLIENT, PATIENT, LEAD]
  );
  for (const [role, space] of [
    [CLIENT, CLIENTS],
    [PATIENT, OTHER],
  ])
    await q(
      `insert into space_access (object_type, object_id, workspace_id) values ('profile', $1, $2)`,
      [role, space]
    );
  for (const { doc } of Object.values(OUTSIDE))
    await q(
      `insert into documents (id, user_id, title, type, current_version, content_revision) values ($1, $2, 'Outside', 'markdown', 1, 1)`,
      [doc, AUTHOR]
    );
  for (const [id, title, space, doc] of [
    [ACME, "Acme", null, null],
    [TASK, "Call them", CLIENTS, null],
    [KEPT!.id, "Outside, kept elsewhere", OTHER, KEPT!.doc],
    [SHARED_ELSEWHERE!.id, "Outside, shared", null, SHARED_ELSEWHERE!.doc],
    [PRIVATE!.id, "Outside, private", null, PRIVATE!.doc],
  ])
    await q(
      `insert into entities (id, user_id, title, type, profile_id, workspace_id, document_id, properties, system_data)
       values ($1, $2, $3, 'company', $4, $5, $6, '{}'::jsonb, '{}'::jsonb)`,
      [id, AUTHOR, title, KIND, space, doc]
    );
  for (const [record, role, space, said] of [
    [ACME, CLIENT, null, "for the clients space"],
    [ACME, PATIENT, null, "only for the other space"],
    [ACME, LEAD, OTHER, "only for the other space"],
    [SHARED_ELSEWHERE!.id, PATIENT, null, "only for the other space"],
  ])
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties) values ($1, $2, $3, $4, $5, jsonb_build_object('note', $6::text))`,
      [randomUUID(), record, role, AUTHOR, space, said]
    );
  for (const target of [TASK, ...Object.values(OUTSIDE).map((x) => x.id)])
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type) values ($1, $2, $3, $4, $5, 'related_to')`,
      [randomUUID(), AUTHOR, CLIENTS, ACME, target]
    );
  for (const [id, title, type, source, space] of [
    [MAIL, "Mail with Acme", "external", "gmail", null],
    [MAIL_IN_SPACE, "Mail with Acme", "external", "gmail", CLIENTS],
    [ROOM, "Comments", "group", null, null],
  ])
    await q(
      `insert into channels (id, user_id, title, channel_type, status, external_source, workspace_id, context_object_type, context_object_id, metadata)
       values ($1, $2, $3, $4, 'active', $5, $6, 'entity', $7, '{}'::jsonb)`,
      [id, AUTHOR, title, type, source, space, ACME]
    );
  await q(
    `insert into property_defs (id, slug, value_type, ui_hints) values ($1, 'parent', 'entity_id', '{}'::jsonb)`,
    [FIELD]
  );
  await q(
    `insert into entity_property_index (entity_id, property_def_id, value_entity_id) values ($1, $2, $3)`,
    [ACME, FIELD, KEPT!.id]
  );
}, 60_000);

describe("a seat in one space opens the shared company and nothing outside", () => {
  it("the company, with the role that is this space's and no other", async () => {
    const seen = await records(SEATED).get({ id: ACME, includeProfile: true });
    expect(seen.entity.title).toBe("Acme");
    expect(seen.facets?.map((f) => f.profile.slug)).toEqual(["client"]);
    saysNothingOutside(seen);
    const all = await records(AUTHOR).get({ id: ACME, includeProfile: true });
    expect(all.facets).toHaveLength(3);
  });

  it("the list holds the company and the space's own record", async () => {
    const seen = await records(SEATED).list({ includeFacets: true, limit: 50 });
    expect(idsOf(seen.items as Array<{ id: string }>)).toEqual(
      [ACME, TASK].sort()
    );
    saysNothingOutside(seen);
  });

  it("its links lead to the space's own record only", async () => {
    const seen = await links(SEATED).getConnections({ entityId: ACME });
    expect(seen.connections.map((c) => c.entityId)).toEqual([TASK, ROOM]);
    saysNothingOutside(seen);
    const related = await links(SEATED).getRelated({ entityId: ACME });
    expect(idsOf(related.entities)).toEqual([TASK]);
    saysNothingOutside(related);
    const all = await links(AUTHOR).getRelated({ entityId: ACME });
    expect(all.entities).toHaveLength(4);
  });

  it("a conversation with it stays its owner's; its own room opens with it", async () => {
    const from = async (userId: string) =>
      (await links(userId).getConnections({ entityId: ACME })).connections
        .filter((c) => c.source === "context_channel")
        .map((c) => c.channelId)
        .sort();
    const sees = async (userId: string) => {
      const out: string[] = [];
      for (const id of [MAIL, MAIL_IN_SPACE, ROOM])
        if (await canUserSeeChannel(db, id, userId)) out.push(id);
      return out.sort();
    };
    expect(await from(SEATED)).toEqual([ROOM]);
    expect(await sees(SEATED)).toEqual([ROOM]);
    const all = [MAIL, MAIL_IN_SPACE, ROOM].sort();
    expect(await from(AUTHOR)).toEqual(all);
    expect(await sees(AUTHOR)).toEqual(all);
  });

  it("so does its graph", async () => {
    const seen = await graph(SEATED).getObjectGraph({ id: ACME });
    expect(JSON.stringify(seen)).toContain(TASK);
    saysNothingOutside(seen);
    const { entities } = await graph(SEATED).getSubgraph({
      entityIds: [ACME, ...Object.values(OUTSIDE).map((x) => x.id)],
      includeExternalRelations: true,
    });
    expect(idsOf(entities)).toEqual([ACME]);
  });

  it.each(Object.entries(OUTSIDE))(
    "a record %s does not open by its id, nor its text",
    async (_which, { id, doc }) => {
      await expect(records(SEATED).get({ id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(loadReadableDocument(SEATED, doc)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      // The author opens both.
      await expect(records(AUTHOR).get({ id })).resolves.toBeDefined();
      await expect(loadReadableDocument(AUTHOR, doc)).resolves.toBeDefined();
    }
  );
});
