/**
 * WHO reads a shared role, and the record and body that follow it: one table of
 * people against every reader, on PGlite through the REAL predicates.
 *
 * The rule: a seat in (or ownership of) a space the role is granted to is
 * enough. A person invited to one space has no `pod_members` row, on purpose:
 * that row would open the pod's open spaces to them. Someone whose seat was
 * taken away, someone removed from the pod, a project guest and an outsider
 * read nothing.
 *
 * What each column reads:
 *   role      `entity_facets` by its access rule, by `facetVisibilityConditions`
 *             and by the in-memory twin (the three must agree);
 *   entity    `scopedDb` over `entities`;
 *   document  `scopedDb` over `documents`, one document opened, its live room;
 *   search    the floor recall puts every keyword and vector hit through
 *             (`accessScopeWhere` with the role lens, as `hybridRecall`);
 *   podLens   the same floor under `scope: "pod"` (`workspaceLens: null`).
 *
 * Cannot see: the keyword index's own filter. It carries no pod-wide role for
 * anybody, a pod member included, so it neither gains nor loses here.
 */

import { beforeAll, describe, expect, it, vi } from "vitest";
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
  return { ...actual, db, getDb: async () => db };
});

import {
  and,
  db,
  facetVisibilityConditions,
  isFacetVisibleForLens,
  isNull,
  resolveViewerSharedRoleIds,
} from "@synap/database";
import { documents, entities, entityFacets } from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import {
  loadReadableDocument,
  resolveDocumentRoomAccess,
} from "../utils/document-edit-access.js";
import { accessScopeWhere } from "../utils/project-scope.js";
import { AccessContext, scopedDb } from "./index.js";

/** The author: every row is theirs, and none of the readers below. */
const AUTHOR = "author";
const CLIENTS = randomUUID();
const OTHER = randomUUID();
const OWNED = randomUUID();
const PROJECT = randomUUID();
const ROLE_LEAD = randomUUID();
const LEAD = { entity: randomUUID(), facet: randomUUID(), doc: randomUUID() };

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);
const scoped = (userId: string, table: object) =>
  scopedDb(AccessContext.operator({ userId })).findMany<{ id: string }>(table);

async function reads(userId: string) {
  const byRule = ids(await scoped(userId, entityFacets)).includes(LEAD.facet);
  const byConditions = ids(
    await db
      .select({ id: entityFacets.id })
      .from(entityFacets)
      .where(
        and(
          ...facetVisibilityConditions({ userId }),
          isNull(entityFacets.deletedAt)
        )
      )
  ).includes(LEAD.facet);
  const inMemory = isFacetVisibleForLens(
    { workspaceId: null, userId: AUTHOR, profileId: ROLE_LEAD },
    null,
    userId,
    await resolveViewerSharedRoleIds(db, userId)
  );
  // Three readers of one rule: a difference between them is a leak or a hole.
  expect({ byConditions, inMemory }).toEqual({
    byConditions: byRule,
    inMemory: byRule,
  });

  const listed = ids(await scoped(userId, documents)).includes(LEAD.doc);
  const opened = await loadReadableDocument(userId, LEAD.doc).then(
    () => true,
    () => false
  );
  const room = (await resolveDocumentRoomAccess(userId, LEAD.doc)) !== "none";
  expect({ opened, room }).toEqual({ opened: listed, room: listed });

  const seenThrough = (lens: { workspaceLens?: null }) =>
    db
      .select({ id: entities.id })
      .from(entities)
      .where(
        accessScopeWhere({
          workspaceIdColumn: entities.workspaceId,
          entityIdColumn: entities.id,
          ownerColumn: entities.userId,
          userId,
          facetLens: true,
          ...lens,
        })
      );
  const found = await seenThrough({});
  return {
    role: byRule,
    entity: ids(await scoped(userId, entities)).includes(LEAD.entity),
    document: listed,
    search: ids(found).includes(LEAD.entity),
    podLens: ids(await seenThrough({ workspaceLens: null })).includes(
      LEAD.entity
    ),
  };
}

const ALL = {
  role: true,
  entity: true,
  document: true,
  search: true,
  podLens: true,
};
const NONE = {
  role: false,
  entity: false,
  document: false,
  search: false,
  podLens: false,
};

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [
    AUTHOR,
    "pod-and-seat",
    "seat-only",
    "space-owner",
    "pod-other-space",
    "seat-other-space",
    "seat-taken-away",
    "removed-from-pod",
    "removed-then-invited",
    "removed-invited-elsewhere",
    "guest",
    "outsider",
  ])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  // An agent of a seated person, asked with its OWN id.
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ('agent', 'agent@x.test', 'agent', 'seat-only')`
  );
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Clients', $4), ($2, 'Other', $4), ($3, 'Own', 'space-owner')`,
    [CLIENTS, OTHER, OWNED, AUTHOR]
  );
  for (const [user, space] of [
    ["pod-and-seat", CLIENTS],
    ["seat-only", CLIENTS],
    ["pod-other-space", OTHER],
    ["seat-other-space", OTHER],
    // A seat that outlived the removal: the removal wins.
    ["removed-from-pod", CLIENTS],
    ["removed-then-invited", CLIENTS],
    ["removed-invited-elsewhere", OTHER],
  ])
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
      [space, user]
    );
  for (const user of ["pod-and-seat", "pod-other-space", "seat-taken-away"])
    await q(
      `insert into pod_members (user_id, pod_role) values ($1, 'member')`,
      [user]
    );
  // The seat of the first is older than the removal; the others were invited
  // to one space again afterwards. The mark stays on all three.
  await q(
    `update workspace_members set joined_at = now() - interval '2 days' where user_id = 'removed-from-pod'`
  );
  for (const user of [
    "removed-from-pod",
    "removed-then-invited",
    "removed-invited-elsewhere",
  ])
    await q(
      `insert into pod_members (user_id, pod_role, removed_at) values ($1, 'member', now() - interval '1 day')`,
      [user]
    );
  await q(
    `insert into projects (id, name, user_id, workspace_id) values ($1, 'Portal', $2, $3)`,
    [PROJECT, AUTHOR, CLIENTS]
  );
  await q(
    `insert into project_members (project_id, user_id, role) values ($1, 'guest', 'guest')`,
    [PROJECT]
  );

  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope) values ($1, 'lead', 'Lead', 'role', 'shared')`,
    [ROLE_LEAD]
  );
  for (const space of [CLIENTS, OWNED])
    await q(
      `insert into space_access (object_type, object_id, workspace_id) values ('profile', $1, $2)`,
      [ROLE_LEAD, space]
    );
  await q(
    `insert into documents (id, user_id, title, type, current_version, content_revision) values ($1, $2, 'Notes', 'markdown', 1, 1)`,
    [LEAD.doc, AUTHOR]
  );
  await q(
    `insert into entities (id, user_id, title, document_id) values ($1, $2, 'Company', $3)`,
    [LEAD.entity, AUTHOR, LEAD.doc]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id) values ($1, $2, $3, $4)`,
    [LEAD.facet, LEAD.entity, ROLE_LEAD, AUTHOR]
  );
}, 60_000);

describe("who reads a role granted to a space, its record and its body", () => {
  it.each([
    ["the author", AUTHOR, ALL],
    ["a pod member seated in the space", "pod-and-seat", ALL],
    ["a person invited to that one space", "seat-only", ALL],
    ["the owner of another space the role is granted to", "space-owner", ALL],
    ["a pod member seated elsewhere", "pod-other-space", NONE],
    ["a person invited to another space", "seat-other-space", NONE],
    ["a pod member whose seat was taken away", "seat-taken-away", NONE],
    ["someone removed from the pod", "removed-from-pod", NONE],
    [
      "someone removed, then invited to that space",
      "removed-then-invited",
      ALL,
    ],
    [
      "someone removed, then invited to another space",
      "removed-invited-elsewhere",
      NONE,
    ],
    ["a project guest", "guest", NONE],
    ["an outsider", "outsider", NONE],
    ["an agent, by its own id", "agent", NONE],
  ])("%s", async (_who, userId, expected) => {
    expect(await reads(userId)).toEqual(expected);
  });
});
