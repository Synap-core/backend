/**
 * What a person's TEAM ROLE lets them write (0597, design step 4),
 * through the REAL gate (`checkPermissionOrPropose`) and the REAL record
 * doors (`entities.create` / `entities.update`). On PGlite with every
 * @synap/database table and the real 0597 migration (its five default rows);
 * only the event append and side effects are stubbed.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a "Field worker" (update engagements only) changes an engagement: rules
 *    out "a custom role refuses everything";
 *  - it may not create a deal, change an invoice, move an invoice's status,
 *    or turn an engagement into a deal: refused in words, the person AND the
 *    AI acting for them, nothing filed, nothing written (NEGATIVE CONTROL:
 *    drop the check from `evaluatePermission` and these go red);
 *  - the same person where the role is not given (a plain editor seat)
 *    creates a deal: rules out "the role reaches beyond its seat";
 *  - an "Office" role creates and changes every kind, and never deletes,
 *    the AI acting for them neither;
 *  - a plain editor (a system row) writes exactly as before: creates a
 *    deal, changes an invoice, and a deletion still asks first;
 *  - a role narrows only along what it NAMES: a Field worker (records, and
 *    documents to read) files no document, nor does their AI (NEGATIVE
 *    CONTROL: check records only, and this goes red), yet makes a view,
 *    starts a session and posts a message, which it does not name, as its
 *    base (Editor) does (NEGATIVE CONTROL: refuse what a role does not name,
 *    and these go red); Office, which lists documents, files one;
 *  - WHERE it lands decides, a role on a project only limits further
 *    (NEGATIVE CONTROL: ask only the space seat, and these go red): a plain
 *    editor holding Field
 *    worker on a project creates no deal there and changes no invoice filed
 *    there, yet creates a deal elsewhere in the space; a Field worker
 *    holding a plain editor seat on that project still creates none; a role
 *    on a project that never changes things changes no record there, no role
 *    on one, no document of one; a role given at the pod answers a write in no space;
 *  - the other write doors ask too, each with its NEGATIVE CONTROL: an
 *    update pack item by item (engagements pass, one invoice refuses the
 *    pack), a merge, the app built from a playbook (its app record's kind);
 *    a capture or import graph: `submit-capture-graph.team-role.pglite.test.ts`;
 *  - a role copied from Editor asks before deleting, as Editor does, rather
 *    than being refused (NEGATIVE CONTROL: seed Editor without
 *    `entity.*.delete`, and the copy is refused).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle.
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...(await import("../__tests__/owed-facts.js")).stubOwedFacts(),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("./audit-log.js", () => ({ auditLog: vi.fn(async () => null) }));
vi.mock("./domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("./split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  UNCHOSEN_VIEWERS,
  UNCHOSEN_VIEWER_CHOICES,
  type UnchosenViewers,
} from "@synap-core/types/grants";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import {
  checkPermissionOrPropose,
  ROLE_NEVER_DOES,
} from "./permission-check.js";
import { roleRefusal, teamRoleWriteDenial } from "./team-role-write-check.js";
import { proposePlaybookApp } from "../services/playbook-app/propose-app-from-playbook.js";
import { applyEntityMerge } from "../services/entities/entity-merge.js";
import { entitiesRouter } from "../routers/entities.js";

const OWNER = randomUUID();
const FIELD = randomUUID();
const OFFICE = randomUUID();
const EDITOR = randomUUID();
const FIELD_AGENT = randomUUID();
const OFFICE_AGENT = randomUUID();
const CLERK = randomUUID();
const COPY = randomUUID();
const CLERK_AGENT = randomUUID();
const GUIDE = randomUUID();
const GUIDE_AGENT = randomUUID();
const ASKER = randomUUID(); // space editor, a role that asks first on Site C
const ASKER_AGENT = randomUUID();
const HELPER = randomUUID(); // space editor, the default Member role on Site C
const HELPER_AGENT = randomUUID();
const SEATED = randomUUID(); // space editor, project viewer: a plain seat on Site A, one pointing to the Viewer row on Site B
const SPACE = randomUUID();
const PROJECT = randomUUID();
const QUIET_PROJECT = randomUUID();
const ASKING_PROJECT = randomUUID();
const OTHER_SPACE = randomUUID();
const KIND_IDS: Record<string, string> = {};

const MIGRATION_0597 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../database/migrations/0597_team_roles.sql"
  ),
  "utf8"
);

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function seed(
  kind: string,
  workspaceId: string | null = SPACE
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
     values ($1, $2, $3, $4, $5, $6, '{}'::jsonb)`,
    [id, OWNER, workspaceId, KIND_IDS[kind], kind, `A ${kind}`]
  );
  return id;
}

type Write = {
  person: string;
  agent?: string;
  action: "create" | "update" | "transition" | "delete";
  kind: string;
  /** For an update: the kind it converts to. */
  to?: string;
  /** null: a write in no space (a pod-wide kind). */
  workspaceId?: string | null;
  /** A create lands in this project; any other write's record is filed in it. */
  projectId?: string;
};

async function fileIn(entityId: string, projectId: string) {
  await q(
    `insert into relations (id, user_id, source_entity_id, target_entity_id, type)
     values (gen_random_uuid(), $1, $2, $3, 'belongs_to_project')`,
    [OWNER, entityId, projectId]
  );
}

/** One write through the real gate, as the record doors ask it. */
async function gate(w: Write) {
  const workspaceId = w.workspaceId === undefined ? SPACE : w.workspaceId;
  const data =
    w.action === "create"
      ? { id: randomUUID(), profileSlug: w.kind, title: `New ${w.kind}` }
      : {
          id: await seed(w.kind, workspaceId),
          ...(w.to ? { profileSlug: w.to } : {}),
        };
  if (w.projectId && w.action !== "create") await fileIn(data.id, w.projectId);
  return checkPermissionOrPropose({
    userId: w.person,
    ...(w.agent ? { agentUserId: w.agent } : {}),
    workspaceId,
    ...(w.projectId && w.action === "create" ? { projectId: w.projectId } : {}),
    subjectType: "entity",
    action: w.action,
    source: w.agent ? "intelligence" : "user",
    data,
  });
}

/** A write of something that is no record, through the real gate. */
async function gateOther(
  person: string,
  subjectType: "document" | "view" | "focus_session",
  agent?: string
) {
  return checkPermissionOrPropose({
    userId: person,
    ...(agent ? { agentUserId: agent } : {}),
    workspaceId: SPACE,
    subjectType: subjectType as "document",
    action: "create",
    source: agent ? "intelligence" : "user",
    data: { title: "Site notes", name: "Site notes" },
  });
}

const filed = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from proposals`)).rows[0]!
    .n;
const countOf = async (kind: string) =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from entities where type = $1`,
      [kind]
    )
  ).rows[0]!.n;

const doors = (person: string) =>
  entitiesRouter.createCaller({
    authenticated: true,
    userId: person,
    workspaceId: SPACE,
  } as never);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  await h.client!.exec(MIGRATION_0597);
  const role = async (name: string, permissions: string[]) =>
    (
      await q<{ id: string }>(
        `insert into grant_roles (name, permissions, for_people, base, came_from)
         values ($1, $2::text[], true, 'editor', 'person') returning id`,
        [name, permissions]
      )
    ).rows[0]!.id;
  const fieldWorker = await role("Field worker", [
    "entity.engagement.read",
    "entity.engagement.update",
    "entity.deal.read",
    "entity.invoice.read",
    "document.read",
  ]);
  const office = await role("Office", [
    "entity.*.read",
    "entity.*.create",
    "entity.*.update",
    "document.read",
    "document.create",
    "document.update",
  ]);
  const clerk = await role("Pod clerk", [
    "entity.contact.read",
    "entity.contact.create",
  ]);
  for (const [id, email] of [
    [OWNER, "owner@x.test"],
    [FIELD, "field@x.test"],
    [OFFICE, "office@x.test"],
    [EDITOR, "editor@x.test"],
    [CLERK, "clerk@x.test"],
    [COPY, "copy@x.test"],
    [GUIDE, "guide@x.test"],
    [ASKER, "asker@x.test"],
    [HELPER, "helper@x.test"],
    [SEATED, "seated@x.test"],
  ] as const)
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, email]
    );
  for (const [id, person] of [
    [FIELD_AGENT, FIELD],
    [OFFICE_AGENT, OFFICE],
    [CLERK_AGENT, CLERK],
    [GUIDE_AGENT, GUIDE],
    [ASKER_AGENT, ASKER],
    [HELPER_AGENT, HELPER],
  ] as const)
    await q(
      `insert into users (id, email, user_type, created_by_user_id, agent_type)
       values ($1, $2, 'agent', $3, 'claude-code')`,
      [id, `agent-${id}@x.test`, person]
    );
  for (const [id, name] of [
    [SPACE, "Jobs"],
    [OTHER_SPACE, "Sales"],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [id, name, OWNER]
    );
    for (const [userId, seat, teamRole] of [
      [OWNER, "owner", null],
      [FIELD, "editor", id === SPACE ? fieldWorker : null],
      [OFFICE, "editor", id === SPACE ? office : null],
      [EDITOR, "editor", null],
    ] as const)
      await q(
        `insert into workspace_members (workspace_id, user_id, role, team_role_id) values ($1, $2, $3, $4)`,
        [id, userId, seat, teamRole]
      );
  }
  for (const [slug, scope] of [
    ["engagement", "workspace"],
    ["deal", "workspace"],
    ["invoice", "workspace"],
    ["contact", "pod"],
  ] as const) {
    const { rows } = await q<{ id: string }>(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
       values (gen_random_uuid(), $1, $1, 'kind', 'system', $2, null, true, '{}'::jsonb) returning id`,
      [slug, scope]
    );
    KIND_IDS[slug] = rows[0]!.id;
  }
  // A project in the space: the plain editor holds Field worker there, the
  // Field worker a plain editor seat.
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'Site A')`,
    [PROJECT, OWNER, SPACE]
  );
  for (const [userId, teamRole] of [
    [EDITOR, fieldWorker],
    [FIELD, null],
  ] as const)
    await q(
      `insert into project_members (project_id, user_id, role, team_role_id) values ($1, $2, 'editor', $3)`,
      [PROJECT, userId, teamRole]
    );
  // A role copied from the Editor row, as pod admin's "Duplicate" makes it.
  const { rows: copy } = await q<{ id: string }>(
    `insert into grant_roles (name, permissions, for_people, base, acts, came_from)
     select 'Editor copy', permissions, true, base, acts, 'person'
       from grant_roles where system_key = 'editor' returning id`
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role, team_role_id) values ($1, $2, 'editor', $3)`,
    [SPACE, COPY, copy[0]!.id]
  );
  // A role that changes nothing, given on one project to an editor of the space.
  const { rows: quiet } = await q<{ id: string }>(
    `insert into grant_roles (name, permissions, for_people, base, acts, came_from)
     values ('Reader here', ARRAY['entity.*.read','entity.*.create','entity.*.update']::text[],
             true, 'editor', '{"record.change":"never"}'::jsonb, 'person') returning id`
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'Site B')`,
    [QUIET_PROJECT, OWNER, SPACE]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
    [SPACE, GUIDE]
  );
  await q(
    `insert into project_members (project_id, user_id, role, team_role_id) values ($1, $2, 'editor', $3)`,
    [QUIET_PROJECT, GUIDE, quiet[0]!.id]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
    [SPACE, SEATED]
  );
  await q(
    `insert into project_members (project_id, user_id, role, team_role_id)
     values ($1, $2, 'viewer', null),
            ($3, $2, 'viewer', (select id from grant_roles where system_key = 'viewer'))`,
    [PROJECT, SEATED, QUIET_PROJECT]
  );
  const { rows: asks } = await q<{ id: string }>(
    `insert into grant_roles (name, permissions, for_people, base, acts, came_from)
     values ('Asks here', ARRAY['entity.*.read','entity.*.create','entity.*.update']::text[],
             true, 'editor', '{"record.change":"asks_first"}'::jsonb, 'person') returning id`
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'Site C')`,
    [ASKING_PROJECT, OWNER, SPACE]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
    [SPACE, ASKER]
  );
  await q(
    `insert into project_members (project_id, user_id, role, team_role_id) values ($1, $2, 'editor', $3)`,
    [ASKING_PROJECT, ASKER, asks[0]!.id]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
    [SPACE, HELPER]
  );
  // The default Member row, as a project's seat holds it.
  await q(
    `insert into project_members (project_id, user_id, role, team_role_id)
     values ($1, $2, 'viewer', (select id from grant_roles where system_key = 'member'))`,
    [ASKING_PROJECT, HELPER]
  );
  // A role given at the pod: a member of no space.
  await q(
    `insert into pod_members (user_id, pod_role, team_role_id) values ($1, 'member', $2)`,
    [CLERK, clerk]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(`delete from proposals;`);
});

describe("a Field worker writes only what its role allows", () => {
  it("changes an engagement", async () => {
    expect(
      await gate({ person: FIELD, action: "update", kind: "engagement" })
    ).toEqual({ granted: true });
    expect(
      await gate({ person: FIELD, action: "transition", kind: "engagement" })
    ).toEqual({ granted: true });
  });

  it("creates no deal, changes no invoice: the person and their AI, nothing filed", async () => {
    for (const agent of [undefined, FIELD_AGENT]) {
      expect(
        await gate({ person: FIELD, agent, action: "create", kind: "deal" })
      ).toEqual({
        denied: true,
        reason: roleRefusal("Field worker", "entity.deal.create"),
      });
      expect(
        await gate({ person: FIELD, agent, action: "update", kind: "invoice" })
      ).toEqual({
        denied: true,
        reason: roleRefusal("Field worker", "entity.invoice.update"),
      });
      expect(
        await gate({
          person: FIELD,
          agent,
          action: "transition",
          kind: "invoice",
        })
      ).toEqual({
        denied: true,
        reason: roleRefusal("Field worker", "entity.invoice.update"),
      });
      // A convert must be allowed on the kind it becomes too.
      expect(
        await gate({
          person: FIELD,
          agent,
          action: "update",
          kind: "engagement",
          to: "deal",
        })
      ).toEqual({
        denied: true,
        reason: roleRefusal("Field worker", "entity.deal.update"),
      });
    }
    expect(await filed()).toBe(0);
  });

  it("the real doors refuse and write nothing", async () => {
    const deals = await countOf("deal");
    for (const agentUserId of [undefined, FIELD_AGENT])
      await expect(
        doors(FIELD).create({
          profileSlug: "deal",
          title: "Big deal",
          ...(agentUserId ? { agentUserId, source: "intelligence" } : {}),
        } as never)
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: roleRefusal("Field worker", "entity.deal.create"),
      });
    expect(await countOf("deal")).toBe(deals);

    const invoice = await seed("invoice");
    for (const agentUserId of [undefined, FIELD_AGENT])
      await expect(
        doors(FIELD).update({
          id: invoice,
          title: "Paid in full",
          ...(agentUserId ? { agentUserId, source: "intelligence" } : {}),
        } as never)
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: roleRefusal("Field worker", "entity.invoice.update"),
      });
    const { rows } = await q<{ title: string }>(
      `select title from entities where id = $1`,
      [invoice]
    );
    expect(rows[0]!.title).toBe("A invoice");
    expect(await filed()).toBe(0);
  });

  it("the real door: a role that limits creates, in its own space, the kind it allows, and the row lands there", async () => {
    const res = (await doors(OFFICE).create({
      profileSlug: "engagement",
      title: "Site visit, made by the office",
    } as never)) as { id: string };
    const { rows } = await q<{ workspace_id: string | null }>(
      `select workspace_id from entities where id = $1`,
      [res.id]
    );
    expect(rows[0]!.workspace_id).toBe(SPACE);
  });

  it("where the role is not given, the same person writes as an editor", async () => {
    expect(
      await gate({
        person: FIELD,
        action: "create",
        kind: "deal",
        workspaceId: OTHER_SPACE,
      })
    ).toEqual({ granted: true });
  });
});

describe("an Office role creates and changes everything, and never deletes", () => {
  it("creates and changes every kind", async () => {
    for (const kind of ["engagement", "deal", "invoice"]) {
      expect(await gate({ person: OFFICE, action: "create", kind })).toEqual({
        granted: true,
      });
      expect(await gate({ person: OFFICE, action: "update", kind })).toEqual({
        granted: true,
      });
    }
  });

  it("deletes nothing, nor does the AI acting for them", async () => {
    for (const agent of [undefined, OFFICE_AGENT])
      expect(
        await gate({ person: OFFICE, agent, action: "delete", kind: "invoice" })
      ).toEqual({
        denied: true,
        reason: roleRefusal("Office", "entity.invoice.delete"),
      });
    expect(await filed()).toBe(0);
  });
});

describe("a system role writes exactly as before", () => {
  it("a plain editor creates, changes, and asks before deleting", async () => {
    expect(
      await gate({ person: EDITOR, action: "create", kind: "deal" })
    ).toEqual({ granted: true });
    expect(
      await gate({ person: EDITOR, action: "update", kind: "invoice" })
    ).toEqual({ granted: true });
    expect(
      await gate({ person: EDITOR, action: "delete", kind: "invoice" })
    ).toMatchObject({ granted: false, proposalId: expect.any(String) });
  });
});

describe("a role narrows only along what it names", () => {
  it("a Field worker files no document, which it names, nor does their AI", async () => {
    for (const agent of [undefined, FIELD_AGENT])
      expect(await gateOther(FIELD, "document", agent)).toEqual({
        denied: true,
        reason: roleRefusal("Field worker", "document.create"),
      });
    expect(await filed()).toBe(0);
  });

  it("what it does not name follows its base: a view, a session, a message", async () => {
    expect(await gateOther(FIELD, "view")).not.toMatchObject({
      denied: true,
    });
    expect(await gateOther(FIELD, "focus_session")).not.toMatchObject({
      denied: true,
    });
    // Posting passes no gate today; the role would not refuse it either.
    expect(
      await teamRoleWriteDenial(FIELD, {
        subjectType: "message",
        action: "create",
        workspaceId: SPACE,
      })
    ).toBeNull();
  });

  it("a role that lists documents files one; a plain editor too", async () => {
    expect(await gateOther(OFFICE, "document")).not.toMatchObject({
      denied: true,
    });
    expect(await gateOther(EDITOR, "document")).not.toMatchObject({
      denied: true,
    });
  });
});

/** Runs `check` under each answer the switch for unchosen viewers can give. */
async function underEachAnswer(
  check: (until: UnchosenViewers) => Promise<void>
): Promise<void> {
  const now = UNCHOSEN_VIEWERS.until;
  try {
    for (const until of UNCHOSEN_VIEWER_CHOICES) {
      UNCHOSEN_VIEWERS.until = until;
      await check(until);
    }
  } finally {
    UNCHOSEN_VIEWERS.until = now;
  }
}

describe("where a write lands decides: a role on a project only limits further", () => {
  it("a role given on a project answers in it, and only in it", async () => {
    expect(
      await gate({
        person: EDITOR,
        action: "create",
        kind: "deal",
        projectId: PROJECT,
      })
    ).toEqual({
      denied: true,
      reason: roleRefusal("Field worker", "entity.deal.create"),
    });
    expect(
      await gate({
        person: EDITOR,
        action: "update",
        kind: "invoice",
        projectId: PROJECT,
      })
    ).toEqual({
      denied: true,
      reason: roleRefusal("Field worker", "entity.invoice.update"),
    });
    // Elsewhere in the space, the space seat (a system row) answers.
    expect(
      await gate({ person: EDITOR, action: "create", kind: "deal" })
    ).toEqual({ granted: true });
    expect(await filed()).toBe(0);
  });

  it("a plain seat on the project adds nothing to what the space's role allows", async () => {
    expect(
      await gate({
        person: FIELD,
        action: "create",
        kind: "deal",
        projectId: PROJECT,
      })
    ).toEqual({
      denied: true,
      reason: roleRefusal("Field worker", "entity.deal.create"),
    });
    // What the space's role allows, the plain seat leaves alone.
    expect(
      await gate({
        person: FIELD,
        action: "update",
        kind: "engagement",
        projectId: PROJECT,
      })
    ).toEqual({ granted: true });
  });

  it("a role on a project that never changes things changes nothing there, the person and their AI", async () => {
    const never = { denied: true, reason: ROLE_NEVER_DOES };
    for (const agent of [undefined, GUIDE_AGENT])
      for (const action of ["create", "update", "transition"] as const)
        expect(
          await gate({
            person: GUIDE,
            agent,
            action,
            kind: "deal",
            projectId: QUIET_PROJECT,
          }),
          `${action} ${agent ? "by the AI" : "by the person"}`
        ).toEqual(never);
    expect(await filed()).toBe(0);
    // Elsewhere in the space their seat there answers.
    expect(
      await gate({ person: GUIDE, action: "update", kind: "deal" })
    ).toEqual({ granted: true });
  });

  it("a Viewer's role chosen on a project limits a space editor there, and only there; one nobody chose follows the switch", () =>
    underEachAnswer(async (until) => {
      const never = { denied: true, reason: ROLE_NEVER_DOES };
      const granted = { granted: true };
      for (const action of ["create", "update"] as const) {
        const at = (projectId?: string) =>
          gate({
            person: SEATED,
            action,
            kind: "deal",
            ...(projectId ? { projectId } : {}),
          });
        expect(await at(QUIET_PROJECT), action).toEqual(never);
        expect(await at(PROJECT), action).toMatchObject(
          until === "views"
            ? never
            : until === "as_before"
              ? granted
              : // A Member there: the change is filed.
                { granted: false, proposalId: expect.any(String) }
        );
        expect(await at(), action).toEqual(granted);
      }
      expect(await filed()).toBe(until === "members" ? 2 : 0);
    }));

  it.each([
    ["a role somebody made", ASKER, ASKER_AGENT],
    ["the default Member role", HELPER, HELPER_AGENT],
  ])(
    "%s on a project asks first for a change there, though the space's goes ahead: filed, neither done nor refused",
    async (_role, person, ai) => {
      let expected = 0;
      for (const agent of [undefined, ai])
        for (const action of ["create", "update"] as const) {
          expect(
            await gate({
              person,
              agent,
              action,
              kind: "deal",
              projectId: ASKING_PROJECT,
            }),
            `${action} ${agent ? "by the AI" : "by the person"}`
          ).toMatchObject({ granted: false, proposalId: expect.any(String) });
          expect(await filed()).toBe(++expected);
        }
      // Elsewhere in the space it is done.
      expect(await gate({ person, action: "update", kind: "deal" })).toEqual({
        granted: true,
      });
    }
  );

  it("a view made in a project where their role asks first: its creation and its change are filed", async () => {
    const list = randomUUID();
    await q(
      `insert into views (id, workspace_id, user_id, project_id, type, name) values ($1, $2, $3, $4, 'whiteboard', 'Plan')`,
      [list, SPACE, OWNER, ASKING_PROJECT]
    );
    const write = (action: "create" | "updateContent", projectId?: string) =>
      checkPermissionOrPropose({
        userId: ASKER,
        workspaceId: SPACE,
        ...(projectId ? { projectId } : {}),
        subjectType: "view",
        action,
        source: "user",
        data:
          action === "create"
            ? { id: randomUUID(), name: "New", type: "table" }
            : { id: list },
      });
    const waits = { granted: false, proposalId: expect.any(String) };
    expect(await write("create", ASKING_PROJECT)).toMatchObject(waits);
    expect(await write("updateContent")).toMatchObject(waits);
    expect(await write("create")).toEqual({ granted: true });
  });

  it("a role that never changes things there: nor a role on its record, nor the document of its record, nor a view of the project", async () => {
    const record = await seed("deal");
    const elsewhere = await seed("deal");
    await fileIn(record, QUIET_PROJECT);
    const body: Record<string, string> = {};
    for (const id of [record, elsewhere]) {
      body[id] = randomUUID();
      await q(
        `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision)
         values ($1, $2, $3, 'Notes', 'markdown', 1, 1)`,
        [body[id], OWNER, SPACE]
      );
      await q(`update entities set document_id = $1 where id = $2`, [
        body[id],
        id,
      ]);
    }
    const ask = (entityId: string) =>
      Promise.all([
        teamRoleWriteDenial(GUIDE, {
          subjectType: "facet",
          action: "attach",
          workspaceId: SPACE,
          data: { entityId },
        }),
        teamRoleWriteDenial(GUIDE, {
          subjectType: "document",
          action: "update",
          workspaceId: SPACE,
          data: { id: body[entityId]! },
        }),
      ]);
    expect(await ask(record)).toEqual([ROLE_NEVER_DOES, ROLE_NEVER_DOES]);
    expect(await ask(elsewhere)).toEqual([null, null]);
    // A view made in the project; one of the space only shown to it; another.
    const view = async (projectId: string | null, shown: boolean) => {
      const id = randomUUID();
      await q(
        `insert into views (id, workspace_id, user_id, project_id, type, name, exposed_at)
         values ($1, $2, $3, $4, 'table', 'List', $5)`,
        [id, SPACE, OWNER, projectId, shown ? new Date().toISOString() : null]
      );
      return teamRoleWriteDenial(GUIDE, {
        subjectType: "view",
        action: "update",
        workspaceId: SPACE,
        data: { id },
      });
    };
    expect(await view(QUIET_PROJECT, false)).toBe(ROLE_NEVER_DOES);
    expect(await view(QUIET_PROJECT, true)).toBeNull();
    expect(await view(null, false)).toBeNull();
  });

  it("a role given at the pod answers a write in no space, the person's and their AI's", async () => {
    expect(
      await gate({
        person: CLERK,
        action: "create",
        kind: "contact",
        workspaceId: null,
      })
    ).not.toMatchObject({ denied: true });
    for (const agent of [undefined, CLERK_AGENT])
      expect(
        await gate({
          person: CLERK,
          agent,
          action: "create",
          kind: "deal",
          workspaceId: null,
        })
      ).toEqual({
        denied: true,
        reason: roleRefusal("Pod clerk", "entity.deal.create"),
      });
    expect(await filed()).toBe(0);
  });
});

describe("the other write doors ask the role too", () => {
  const pack = async (items: string[], type?: string) =>
    checkPermissionOrPropose({
      userId: FIELD,
      workspaceId: SPACE,
      subjectType: "entity",
      action: "update_pack",
      source: "user",
      forcePropose: true,
      data: {
        id: randomUUID(),
        ...(type ? { type } : {}),
        items: items.map((id) => ({ id, ref: id })),
      },
    });

  it("an update pack, item by item", async () => {
    const jobs = [await seed("engagement"), await seed("engagement")];
    expect(await pack(jobs, "engagement")).not.toMatchObject({
      denied: true,
    });
    await h.client!.exec(`delete from proposals;`);
    expect(await pack([...jobs, await seed("invoice")])).toEqual({
      denied: true,
      reason: roleRefusal("Field worker", "entity.invoice.update"),
    });
    expect(await filed()).toBe(0);
  });

  it("the app built from a playbook: its app record, by kind", async () => {
    expect(
      await proposePlaybookApp({
        facts: { workspaceId: SPACE } as never,
        userId: FIELD,
      })
    ).toEqual({
      status: "denied",
      error: roleRefusal("Field worker", "entity.app.create"),
    });
    expect(await filed()).toBe(0);
  });

  it("a pod-wide system kind created in a space gets the role's answer, never a missing-kind refusal", async () => {
    // `contact` is a system kind of the whole pod (entity_scope 'pod'): the
    // gate resolves it in the space as the apply does, and the role answers.
    expect(
      await gate({ person: OFFICE, action: "create", kind: "contact" })
    ).not.toMatchObject({ denied: true });
    expect(
      await gate({ person: FIELD, action: "create", kind: "contact" })
    ).toEqual({
      denied: true,
      reason: roleRefusal("Field worker", "entity.contact.create"),
    });
  });

  it("a merge: refused, both records kept", async () => {
    const winner = await seed("invoice");
    const loser = await seed("invoice");
    await expect(
      applyEntityMerge({
        winnerId: winner,
        loserId: loser,
        ownerUserId: OWNER,
        deciderId: FIELD,
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: roleRefusal("Field worker", "entity.invoice.update"),
    });
    const { rows } = await q<{ n: number }>(
      `select count(*)::int as n from entities where id in ($1, $2) and deleted_at is null`,
      [winner, loser]
    );
    expect(rows[0]!.n).toBe(2);
  });
});

describe("a role copied from Editor behaves like Editor", () => {
  it("asks before deleting, rather than being refused", async () => {
    expect(
      await gate({ person: COPY, action: "delete", kind: "invoice" })
    ).toMatchObject({ granted: false, proposalId: expect.any(String) });
    expect(
      await gate({ person: COPY, action: "create", kind: "deal" })
    ).toEqual({ granted: true });
  });
});
