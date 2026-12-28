/**
 * The database floor of `palette.search` (`defaultPaletteDeps.floor`) on a
 * real Postgres (PGlite), through the real access door. The index's own
 * floor is a copy; this one is the truth. Each row rules out a wrong outcome,
 * and carries its control (OWNER reads everything, so a narrower answer is
 * the floor at work, not an empty world):
 *  - space: a person who belongs to A only never gets B's record or B's
 *    document, even when the index handed them over;
 *  - key grant: a key granted A only, acting for OWNER who reads A and B,
 *    never gets B's record;
 *  - key binding: a key bound to A never gets B's record;
 *  - project: under a project scope a record not filed in it and a document
 *    of a space outside it are dropped, a filed record and a document of the
 *    project's space are kept;
 *  - an id that is not a uuid is dropped, never an error that blanks the page.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { resolveKeyIdentity } from "../../access/key-identity.js";
import {
  principalFromKey,
  userPrincipal,
  type Principal,
} from "../../access/door.js";
import { defaultPaletteDeps, type IndexHit } from "./palette-search.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID(); // reads A and B
const MEMBER = randomUUID(); // reads A only
const AGENT = randomUUID();
const STRANGER = randomUUID(); // reads neither space
const A = randomUUID();
const B = randomUUID();
const P = randomUUID(); // a project of OWNER, uses A
const E_A = randomUUID(); // record of A, filed in P
const E_A2 = randomUUID(); // record of A, not filed
const E_B = randomUUID(); // record of B
const DOC_A = randomUUID();
const DOC_B = randomUUID();
const DOC_POD = randomUUID(); // a pod-wide document of OWNER (no space)
const VIEW_A = randomUUID();
const VIEW_B = randomUUID();
const CHAN_B = randomUUID(); // a room of B
const CHAN_PERSONAL = randomUUID(); // STRANGER's own, no space (type personal: a NULL-space GROUP is pod-wide by design, branch 4)

const POD_WIDE = "__pod_wide__"; // how the index stores a row of no space

const hit = (id: string, collection: string, workspaceId: string): IndexHit =>
  ({
    id,
    collection,
    textMatch: 1,
    document: { id, workspaceId, title: "Acme" },
  }) as IndexHit;
const ALL = [
  hit(E_A, "entities", A),
  hit(E_A2, "entities", A),
  hit(E_B, "entities", B),
  hit(DOC_A, "documents", A),
  hit(DOC_B, "documents", B),
];
const OTHERS = [
  hit(VIEW_A, "views", A),
  hit(VIEW_B, "views", B),
  hit(CHAN_B, "channels", B),
  hit(CHAN_PERSONAL, "channels", POD_WIDE),
];
const ids = (hits: IndexHit[]) => hits.map((x) => x.id).sort();
const sorted = (...x: string[]) => [...x].sort();

async function key(args: {
  permissions: string[];
  workspaceIds?: string[];
  bound?: string;
}): Promise<Principal> {
  const apiKeyId = randomUUID();
  await q(
    `insert into grants (api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
     values ($1, $2, $3, $4::text[], $5::uuid[], $3)`,
    [
      apiKeyId,
      AGENT,
      OWNER,
      `{${args.permissions.join(",")}}`,
      args.workspaceIds ? `{${args.workspaceIds.join(",")}}` : null,
    ]
  );
  const identity = await resolveKeyIdentity({
    id: apiKeyId,
    userId: AGENT,
    linkedUserId: OWNER,
  });
  return principalFromKey(
    { userId: AGENT, workspaceId: args.bound ?? null },
    identity
  );
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from relations; delete from documents; delete from entities;
     delete from channel_members; delete from channels; delete from views;
     delete from projects; delete from grants; delete from workspace_members;
     delete from workspaces; delete from users;`
  );
  for (const [id, type] of [
    [OWNER, "human"],
    [MEMBER, "human"],
    [AGENT, "agent"],
    [STRANGER, "human"],
  ] as const) {
    await q(`insert into users (id, email, user_type) values ($1,$2,$3)`, [
      id,
      `${id}@t`,
      type,
    ]);
  }
  await q(
    `insert into workspaces (id, owner_id, name, settings) values
       ($1,$3,'A','{}'::jsonb), ($2,$3,'B','{}'::jsonb)`,
    [A, B, OWNER]
  );
  for (const [ws, user] of [
    [A, OWNER],
    [B, OWNER],
    [A, MEMBER],
  ] as const) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'editor')`,
      [ws, user]
    );
  }
  for (const [id, ws] of [
    [E_A, A],
    [E_A2, A],
    [E_B, B],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, system_data)
       values ($1,$2,$3,'note','Acme','{}'::jsonb,'{}'::jsonb)`,
      [id, OWNER, ws]
    );
  }
  for (const [id, ws] of [
    [DOC_A, A],
    [DOC_B, B],
  ] as const) {
    await q(
      `insert into documents (id, user_id, workspace_id, title, type) values ($1,$2,$3,'Acme','markdown')`,
      [id, OWNER, ws]
    );
  }
  await q(
    `insert into documents (id, user_id, workspace_id, title, type) values ($1,$2,null,'Acme','markdown')`,
    [DOC_POD, OWNER]
  );
  for (const [id, ws] of [
    [VIEW_A, A],
    [VIEW_B, B],
  ] as const) {
    await q(
      `insert into views (id, workspace_id, user_id, type, category, name)
       values ($1,$2,$3,'table','structured','Acme')`,
      [id, ws, OWNER]
    );
  }
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title)
     values ($1,$2,$3,'group','workspace','active','Acme room')`,
    [CHAN_B, OWNER, B]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, status, title)
     values ($1,$2,null,'personal','active','Acme private')`,
    [CHAN_PERSONAL, STRANGER]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Acme')`,
    [P, OWNER, A]
  );
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
     values ($1,$2,$3,$4,$5,'belongs_to_project')`,
    [randomUUID(), OWNER, A, E_A, P]
  );
});

const pod = { kind: "pod" } as const;

describe("palette.search's database floor", () => {
  it("space: a person of A only gets A's record and document; OWNER (control) gets all", async () => {
    const owner = await defaultPaletteDeps.floor(
      userPrincipal(OWNER),
      ALL,
      pod
    );
    expect(ids(owner)).toEqual(ids(ALL));
    const member = await defaultPaletteDeps.floor(
      userPrincipal(MEMBER),
      ALL,
      pod
    );
    expect(ids(member)).not.toContain(E_B);
    expect(ids(member)).not.toContain(DOC_B);
    expect(ids(member)).toContain(E_A);
    expect(ids(member)).toContain(DOC_A);
  });

  it("key grant: a key granted A only, acting for OWNER, never gets B", async () => {
    const k = await key({ permissions: ["*"], workspaceIds: [A] });
    const kept = await defaultPaletteDeps.floor(k, ALL, pod);
    expect(ids(kept)).not.toContain(E_B);
    expect(ids(kept)).not.toContain(DOC_B);
    expect(ids(kept)).toContain(E_A);
  });

  it("key binding: a key bound to A never gets B's record", async () => {
    const k = await key({ permissions: ["*"], bound: A });
    const kept = await defaultPaletteDeps.floor(k, ALL, pod);
    expect(ids(kept)).not.toContain(E_B);
    expect(ids(kept)).toContain(E_A);
  });

  it("project: only the filed record and the documents of the project's spaces", async () => {
    const kept = await defaultPaletteDeps.floor(userPrincipal(OWNER), ALL, {
      kind: "project",
      projectId: P,
      spaceIds: [A],
      limited: false,
      lens: A,
    });
    expect(ids(kept)).toEqual(sorted(E_A, DOC_A));
  });

  it("an id that is not a uuid is dropped, the rest still answer", async () => {
    const junk = {
      id: "not-a-uuid",
      collection: "entities",
      textMatch: 1,
      document: { id: "not-a-uuid", workspaceId: A },
    } as IndexHit;
    const kept = await defaultPaletteDeps.floor(
      userPrincipal(OWNER),
      [junk, hit(E_A, "entities", A)],
      pod
    );
    expect(ids(kept)).toEqual([E_A]);
  });

  it("views and channels: another space's room and a stranger's personal channel are dropped; each owner (control) keeps theirs", async () => {
    const owner = await defaultPaletteDeps.floor(
      userPrincipal(OWNER),
      OTHERS,
      pod
    );
    expect(ids(owner)).toEqual(sorted(VIEW_A, VIEW_B, CHAN_B));
    const member = await defaultPaletteDeps.floor(
      userPrincipal(MEMBER),
      OTHERS,
      pod
    );
    // MEMBER reads A only, and neither OWNER's views nor B's room.
    expect(ids(member)).not.toContain(VIEW_B);
    expect(ids(member)).not.toContain(CHAN_B);
    expect(ids(member)).not.toContain(CHAN_PERSONAL);
    const stranger = await defaultPaletteDeps.floor(
      userPrincipal(STRANGER),
      OTHERS,
      pod
    );
    expect(ids(stranger)).toEqual([CHAN_PERSONAL]);
  });

  it("a pod-wide row (the index's sentinel) is in no space: a project scope drops it, even when the sentinel is in the space list; the pod scope keeps it", async () => {
    const podDoc = hit(DOC_POD, "documents", POD_WIDE);
    const inPod = await defaultPaletteDeps.floor(
      userPrincipal(OWNER),
      [podDoc],
      pod
    );
    expect(ids(inPod)).toEqual([DOC_POD]);
    const inProject = await defaultPaletteDeps.floor(
      userPrincipal(OWNER),
      [podDoc],
      {
        kind: "project",
        projectId: P,
        spaceIds: [A, POD_WIDE],
        limited: false,
        lens: A,
      }
    );
    expect(ids(inProject)).toEqual([]);
  });
});

describe("the spaces the door names", () => {
  const OPEN = randomUUID(); // STRANGER's, pod-visible
  const HIDDEN = randomUUID(); // STRANGER's, private
  const OLD = randomUUID(); // OWNER's, archived
  const SYSTEM = randomUUID(); // OWNER's, a system space

  beforeEach(async () => {
    await q(
      `insert into workspaces (id, owner_id, name, settings, archived_at, system_slug) values
         ($1,$5,'Open','{"workspaceVisibility":"pod_visible"}'::jsonb,null,null),
         ($2,$5,'Hidden','{}'::jsonb,null,null),
         ($3,$6,'Old','{}'::jsonb,now(),null),
         ($4,$6,'Pod Admin','{}'::jsonb,null,'pod-admin')`,
      [OPEN, HIDDEN, OLD, SYSTEM, STRANGER, OWNER]
    );
    for (const ws of [OLD, SYSTEM]) {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role)
         values (gen_random_uuid(), $1, $2, 'owner')`,
        [ws, OWNER]
      );
    }
  });

  const named = async (p: Principal) =>
    (await defaultPaletteDeps.spaces(p)).map((s) => s.id).sort();

  it("member and pod-visible ones; never private, archived or system", async () => {
    expect(await named(userPrincipal(OWNER))).toEqual(sorted(A, B, OPEN));
  });

  it("a key bound to one space is named that space alone", async () => {
    const bound = await key({ permissions: ["entity.read"], bound: A });
    expect(await named(bound)).toEqual([A]);
  });

  it("an agent lists its person's spaces, at most as an editor", async () => {
    // AGENT acts for OWNER (it installed it); OWNER owns OWNED.
    const OWNED = randomUUID();
    await q(`update users set created_by_user_id = $1 where id = $2`, [
      OWNER,
      AGENT,
    ]);
    await q(
      `insert into workspaces (id, owner_id, name, settings) values ($1,$2,'Owned','{}'::jsonb)`,
      [OWNED, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'owner')`,
      [OWNED, OWNER]
    );
    const { listReadableWorkspaces } =
      await import("../workspaces/readable-workspaces.js");
    const roleIn = async (userId: string) =>
      (await listReadableWorkspaces(userId)).find(
        (l) => l.workspace.id === OWNED
      )?.role;
    expect(await roleIn(OWNER)).toBe("owner");
    expect(await roleIn(AGENT)).toBe("editor");
  });
});
