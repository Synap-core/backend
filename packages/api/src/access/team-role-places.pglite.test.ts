/**
 * Somebody with roles in several places: what they READ and what they may
 * CHANGE follow the same table of cases (`team-role-places.cases.ts`), on
 * PGlite with every @synap/database table.
 *
 * Read: `personGrantOf` → the real clause (`personGrantReadClause`). Change:
 * the gate's own request for the stored row (`grantRequestsForWrite`) → the
 * real check (`teamRoleWriteRefusal`). Below both,
 * the floors decide who reads a space at all.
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
  eq,
  GrantRoleRepository,
  personGrantOf,
  teamRoleWriteRefusal,
} from "@synap/database";
import { entities, type GrantRoleRecord } from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { grantRequestsForWrite } from "../utils/grant-write-check.js";
import { personGrantReadClause } from "./grant-read.js";
import {
  PLACE_CASES,
  PLACE_ROLES,
  type PlaceCase,
  type PlaceRole,
} from "./team-role-places.cases.js";

const AUTHOR = randomUUID();
const SPACES = { A: randomUUID(), B: randomUUID() };
const PROJECTS = { P: randomUUID(), Q: randomUUID(), R: randomUUID() };
const made = new Map<string, GrantRoleRecord>();

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

/** The seat's role column and pointer for a role of the table. */
function seatOf(role: PlaceRole, atPod = false): [string, string | null] {
  if (role === "owner") return ["owner", null];
  if (role === "default") return [atPod ? "member" : "editor", null];
  const r = made.get(role)!;
  return [atPod ? "member" : r.base!, r.id];
}

/** The person of a case, seated as it says, and its record. */
async function world(c: PlaceCase) {
  const person = randomUUID();
  await q(
    `insert into users (id, email, name, user_type) values ($1, $2, 'P', 'human')`,
    [person, `${person}@x.test`]
  );
  for (const key of ["A", "B"] as const) {
    const role = c.seats[key];
    if (!role) continue;
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, team_role_id, invited_by) values (gen_random_uuid(), $1, $2, $3, $4, $5)`,
      [SPACES[key], person, ...seatOf(role), AUTHOR]
    );
  }
  for (const key of ["P", "Q"] as const) {
    const role = c.seats[key];
    if (!role) continue;
    await q(
      `insert into project_members (id, project_id, user_id, role, team_role_id) values (gen_random_uuid(), $1, $2, $3, $4)`,
      [PROJECTS[key], person, ...seatOf(role)]
    );
  }
  if (c.seats.pod)
    await q(
      `insert into pod_members (id, user_id, pod_role, team_role_id) values (gen_random_uuid(), $1, $2, $3)`,
      [person, ...seatOf(c.seats.pod, true)]
    );
  const record = randomUUID();
  await q(
    `insert into entities (id, user_id, title, type, workspace_id, properties, system_data) values ($1, $2, 'R', $3, $4, '{}'::jsonb, '{}'::jsonb)`,
    [
      record,
      AUTHOR,
      c.record.kind,
      c.record.space ? SPACES[c.record.space] : null,
    ]
  );
  for (const p of c.record.filed)
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type, state) values (gen_random_uuid(), $1, $2, $3, 'belongs_to_project', 'active')`,
      [AUTHOR, record, PROJECTS[p]]
    );
  return { person, record };
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'A', 'human')`,
    [AUTHOR]
  );
  for (const [key, id] of Object.entries(SPACES))
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [id, `Space ${key}`, AUTHOR]
    );
  for (const [key, id] of Object.entries(PROJECTS))
    await q(
      `insert into projects (id, user_id, name, workspace_id) values ($1, $2, $3, $4)`,
      [id, AUTHOR, `Project ${key}`, SPACES.A]
    );
  for (const [name, permissions] of Object.entries(PLACE_ROLES))
    made.set(
      name,
      await new GrantRoleRepository(db).create(AUTHOR, {
        name,
        permissions: [...permissions],
        forPeople: true,
      })
    );
}, 120_000);

const CASES = PLACE_CASES.map(
  (c) =>
    [
      `${c.name} (${Object.entries(c.seats)
        .map(([at, role]) => `${at}: ${role}`)
        .join(", ")}) → ${c.allowed}`,
      c,
    ] as const
);

describe("the same table answers for reading and for changing", () => {
  it.each(CASES)("reads: %s", async (_title, c) => {
    const { person, record } = await world(c);
    const grant = await personGrantOf(db, person);
    const rows = await db
      .select({ id: entities.id })
      .from(entities)
      .where(
        and(
          eq(entities.id, record),
          grant ? personGrantReadClause(entities, grant, person) : undefined
        )
      );
    expect(rows.length === 1).toBe(c.allowed);
  });

  it.each(CASES)("changes: %s", async (_title, c) => {
    const { person, record } = await world(c);
    const refusal = await teamRoleWriteRefusal(db, {
      personId: person,
      requests: () =>
        grantRequestsForWrite({
          subjectType: "entity",
          action: "update",
          data: { id: record },
        }),
    });
    expect(refusal === null).toBe(c.allowed);
  });
});
