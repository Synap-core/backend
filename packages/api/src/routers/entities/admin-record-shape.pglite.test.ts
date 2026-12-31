/**
 * `entities.adminList` / `entities.adminGet` — what a pod admin sees of a
 * record, on PGlite through the REAL procedures and the real entity read floor
 * (`readableIds` / `entityReadVisibleWhere`). Nothing hand-built between the
 * rows and the answer.
 *
 *   OWN     — the admin's own record: read in full.
 *   SHARED  — a member's record in a space the admin belongs to: read in full.
 *   PERSONAL — a member's pod-wide record (no space): the admin sees that it
 *              exists (kind, owner, dates), never its title, preview or
 *              properties.
 *   ELSEWHERE — a member's record in a space the admin is not in: same.
 *
 * Search matches inside a record's content only where the admin reads it.
 *
 * NEGATIVE CONTROL: drop the `readableIds` check in admin.ts and the content
 * tests go red; drop the floor around the search terms and the search test
 * goes red.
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
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => undefined,
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { router } from "../../trpc.js";
import { adminProcs } from "./admin.js";

const testRouter = router({
  adminList: adminProcs.adminList,
  adminGet: adminProcs.adminGet,
});

const ADMIN = randomUUID();
const MEMBER = randomUUID();
const TEAM = randomUUID(); // both are members
const SALES = randomUUID(); // the member's own space
const KIND = randomUUID();

const OWN = randomUUID();
const SHARED = randomUUID();
const PERSONAL = randomUUID();
const ELSEWHERE = randomUUID();

/** A word every record's content carries, so search can only tell them apart by the floor. */
const WORD = "walnut";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const asAdmin = () =>
  testRouter.createCaller({
    authenticated: true,
    userId: ADMIN,
    workspaceId: null,
  } as never);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());

  h.admins.add(ADMIN);
  for (const [id, role] of [
    [ADMIN, "owner"],
    [MEMBER, "member"],
  ] as const) {
    await q(`insert into users (id, email) values ($1, $2)`, [
      id,
      `${id}@example.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,$3)`,
      [randomUUID(), id, role]
    );
  }
  for (const [ws, owner] of [
    [TEAM, ADMIN],
    [SALES, MEMBER],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'w',$2,'{}'::jsonb)`,
      [ws, owner]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, owner]
    );
  }
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
    [randomUUID(), TEAM, MEMBER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope) values ($1,'note','Note','kind','system')`,
    [KIND]
  );
  for (const [id, owner, ws, title] of [
    [OWN, ADMIN, null, "Own note"],
    [SHARED, MEMBER, TEAM, "Team plan"],
    [PERSONAL, MEMBER, null, "Dinner booking"],
    [ELSEWHERE, MEMBER, SALES, "Sales call"],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, preview, properties, system_data, status, version)
       values ($1,$2,$3,$4,'note',$5,$6,$7::jsonb,'{"origin":"x"}'::jsonb,'open',1)`,
      [
        id,
        owner,
        ws,
        KIND,
        title,
        `${title} preview`,
        JSON.stringify({ body: `${title}: ${WORD}` }),
      ]
    );
  }
}, 120_000);

describe("entities.adminList — the record, its content only where the admin reads it", () => {
  it("lists every record, with content for the ones the admin reads", async () => {
    const { items, total } = await asAdmin().adminList({});
    expect(total).toBe(4);
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const id of [OWN, SHARED]) {
      expect(byId.get(id)).toMatchObject({ contentWithheld: false });
      expect(byId.get(id)!.title).toBeTruthy();
      expect(byId.get(id)!.propertiesPreview).toContain(WORD);
    }
  });

  it("shows another person's unshared record as a record: kind, owner, space, stage, no content", async () => {
    const { items } = await asAdmin().adminList({});
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const [id, ws] of [
      [PERSONAL, null],
      [ELSEWHERE, SALES],
    ] as const) {
      const row = byId.get(id)!;
      expect(row).toMatchObject({
        id,
        profileSlug: "note",
        userId: MEMBER,
        workspaceId: ws,
        status: "open",
        contentWithheld: true,
        title: null,
        preview: null,
        propertiesPreview: null,
      });
      expect(row.createdAt).toBeTruthy();
      expect(JSON.stringify(row)).not.toContain(WORD);
    }
  });

  it("search matches inside content only on records the admin reads", async () => {
    const { items, total } = await asAdmin().adminList({ search: WORD });
    expect(new Set(items.map((i) => i.id))).toEqual(new Set([OWN, SHARED]));
    expect(total).toBe(2);
    const byTitle = await asAdmin().adminList({ search: "Dinner" });
    expect(byTitle.items).toEqual([]);
  });
});

describe("entities.adminGet — one record, its content only where the admin reads it", () => {
  it("returns the full record the admin reads", async () => {
    const row = await asAdmin().adminGet({ id: SHARED });
    expect(row).toMatchObject({
      contentWithheld: false,
      title: "Team plan",
      properties: { body: `Team plan: ${WORD}` },
    });
  });

  it("returns another person's unshared record without its content", async () => {
    for (const id of [PERSONAL, ELSEWHERE]) {
      const row = await asAdmin().adminGet({ id });
      expect(row).toMatchObject({
        id,
        type: "note",
        userId: MEMBER,
        status: "open",
        contentWithheld: true,
        title: null,
        preview: null,
        documentId: null,
        properties: {},
        systemData: {},
      });
      expect(JSON.stringify(row)).not.toContain(WORD);
      expect(JSON.stringify(row)).not.toContain("origin");
    }
  });
});
