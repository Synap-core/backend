/**
 * NOBODY GIVES MORE THAN THEY HOLD (team roles, 0597), at every door that
 * gives a role, driven through the REAL routers on PGlite with every
 * @synap/database table and the real 0505 + 0597 + 0607 migrations.
 *
 *  - A member role given by itself (`updateMemberRole`, `addMember`, a project
 *    seat, a renewed invite, an account seated for a key's owner) is measured
 *    as its default row, one's own seat included.
 *  - An edit that makes a role wider asks the same at every place it is held:
 *    `update`, `setActs`, `setHiddenFields`, a template's update.
 *  - A field the giver's role hides stays hidden by what they make or give.
 *  - A resource a role does not name follows its base, so it is compared as
 *    that base; a project seat waiting for a yes is measured again then.
 *  - An invite gives what its inviter may give when it is accepted.
 *
 * Each refusal reads the row back (nothing written) and has a control beside
 * it: the same door, for somebody who holds enough.
 *
 * Stubbed: the governance gate (granted: the door's own check runs after it),
 * the event log and its delivery, the audit line, the CP (`fetch`).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { HIDDEN_FIELDS, HIDDEN_FIELDS_LATER } from "@synap-core/types/grants";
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
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    eventRepository: { append: async () => undefined },
    ensureTeamPersonForMember: async () => undefined,
    recordInviteAcceptance: (invite: unknown, userId: string) =>
      (actual.recordInviteAcceptance as (...a: unknown[]) => Promise<void>)(
        invite,
        userId,
        h.db
      ),
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn(async () => null) }));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));
vi.mock("./synap-ai-ceiling.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  grantSynapAiDefaultReach: vi.fn(async () => undefined),
}));

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  and,
  eq,
  personGrantOf,
  proposals,
  type db as database,
} from "@synap/database";
import { entities } from "@synap/database/schema";
import { personGrantReadClause } from "../access/grant-read.js";
import { teamRoleWriteDenial } from "../utils/team-role-write-check.js";
import { mayDeleteProject } from "./projects/may-delete-project.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { grantRolesRouter } from "../routers/grant-roles.js";
import { relationsRouter } from "../routers/relations.js";
import { workspacesRouter } from "../routers/workspaces.js";
import { dispatchProposalApproval } from "../routers/proposals/execution-registry.js";
import { registerApproveExecutors } from "../routers/proposals/approve-executors.js";
import { auditLog } from "../utils/audit-log.js";
import { resolveExternalUserMapping } from "./external-user-mapping.js";
import { fileEntitiesGoverned } from "./projects/file-entities.js";
import { applyTemplateTeamRoles } from "./template-team-roles.js";

const OLGA = randomUUID(); // the pod's owner
const ADA = randomUUID(); // a pod admin on the plain Admin role
const LIM = randomUUID(); // a pod admin whose pod seat holds "Lead"
const LEO = randomUUID(); // admin of JOBS_SPACE, holding "Lead" there
const ED = randomUUID(); // an editor of JOBS_SPACE
const PAT = randomUUID(); // owns PRIVATE, where no pod admin sits
const PIA = randomUUID(); // a viewer of PRIVATE

const POD_ADMIN = randomUUID();
const JOBS_SPACE = randomUUID();
const PRIVATE = randomUUID();
const SITE = randomUUID(); // a project of JOBS_SPACE

const JOBS = ["entity.job.read", "entity.job.create", "entity.job.update"];
/** Jobs, with documents named: read only, never left to the role's base. */
const CREW = [...JOBS, "document.read"];
const PRICE = "job.price";
const PHONE = "job.phone";

const migration = (file: string) =>
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      `../../../database/migrations/${file}`
    ),
    "utf8"
  );
const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

const ctx = (userId: string) =>
  ({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: JOBS_SPACE,
    session: { id: "s" },
  }) as never;
const roles = (userId: string) => grantRolesRouter.createCaller(ctx(userId));
const spaces = (userId: string) => workspacesRouter.createCaller(ctx(userId));

async function person(id: string = randomUUID()): Promise<string> {
  await q(
    `insert into users (id, email, name, user_type) values ($1, $2, 'P', 'human')`,
    [id, `${id}@x.test`]
  );
  return id;
}
async function seat(
  space: string,
  userId: string,
  role: string,
  teamRoleId: string | null = null
) {
  // Invited by somebody: a seat of its own, never a copied admin seat.
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, team_role_id, invited_by)
     values (gen_random_uuid(), $1, $2, $3, $4, $5)`,
    [space, userId, role, teamRoleId, OLGA]
  );
}
const seatOf = async (space: string, userId: string) =>
  (
    await q<{ role: string; team_role_id: string | null }>(
      `select role, team_role_id from workspace_members where workspace_id = $1 and user_id = $2`,
      [space, userId]
    )
  )[0];
const stored = async (id: string) =>
  (
    await q<{
      permissions: string[];
      acts: Record<string, string>;
      cannot_see: string[] | null;
    }>(`select permissions, acts, cannot_see from grant_roles where id = $1`, [
      id,
    ])
  )[0]!;

let n = 0;
/** A role the owner made, hiding what it is told to. */
async function role(
  permissions: string[],
  opts: { hides?: string[]; acts?: Record<string, string> } = {}
): Promise<string> {
  const { id } = await roles(OLGA).create({
    name: `Role ${++n}`,
    grant: { permissions },
    forPeople: true,
    ...(opts.acts ? { acts: opts.acts as never } : {}),
  });
  if (opts.hides?.length)
    await roles(OLGA).setHiddenFields({ id, cannotSee: opts.hides });
  return id;
}
const edit = (id: string, permissions: string[], name?: string) => ({
  id,
  name: name ?? `Role ${id}`,
  grant: { permissions },
});

const WIDER = {
  code: "FORBIDDEN",
  cause: { reasonCode: "ROLE_WIDER_THAN_GIVER" },
};
const ELSEWHERE = {
  code: "FORBIDDEN",
  cause: { reasonCode: "ROLE_HELD_ELSEWHERE" },
};

let LEAD = "";

beforeAll(async () => {
  registerApproveExecutors();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const file of [
    "0505_grant_roles_pod_wide.sql",
    "0597_team_roles.sql",
    "0607_default_role_edits.sql",
  ])
    await h.client!.exec(migration(file));
  for (const id of [OLGA, ADA, LIM, LEO, ED, PAT, PIA]) await person(id);
  for (const [id, name, slug, owner] of [
    [POD_ADMIN, "Pod admin", "pod-admin", OLGA],
    [JOBS_SPACE, "Jobs", null, OLGA],
    [PRIVATE, "Private", null, PAT],
  ])
    await q(
      `insert into workspaces (id, name, system_slug, owner_id, settings) values ($1, $2, $3, $4, '{}'::jsonb)`,
      [id, name, slug, owner]
    );
  // The kind the hidden fields name.
  const job = randomUUID();
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, origin)
     values ($1, 'job', 'Job', 'kind', 'system', 'workspace', true, '{}'::jsonb, 'user')`,
    [job]
  );
  for (const slug of ["price", "phone"]) {
    const def = randomUUID();
    await q(
      `insert into property_defs (id, slug, value_type) values ($1, $2, 'string')`,
      [def, slug]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id) values ($1, $2)`,
      [job, def]
    );
  }
  await seat(POD_ADMIN, OLGA, "owner");
  await seat(POD_ADMIN, ADA, "admin");
  await seat(POD_ADMIN, LIM, "admin");
  // Lead: jobs, never the price; deleting documents sits it on Admin.
  LEAD = await role([...CREW, "entity.job.delete", "document.delete"], {
    hides: [PRICE],
  });
  await seat(JOBS_SPACE, OLGA, "owner");
  await seat(JOBS_SPACE, ADA, "admin");
  await seat(JOBS_SPACE, LEO, "admin", LEAD);
  await seat(JOBS_SPACE, ED, "editor");
  await seat(PRIVATE, PAT, "owner");
  await seat(PRIVATE, PIA, "viewer");
  for (const [id, podRole, teamRole] of [
    [OLGA, "owner", null],
    [ADA, "admin", null],
    [LIM, "admin", LEAD],
  ])
    await q(
      `insert into pod_members (id, user_id, pod_role, team_role_id) values (gen_random_uuid(), $1, $2, $3)`,
      [id, podRole, teamRole]
    );
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'Site A')`,
    [SITE, OLGA, JOBS_SPACE]
  );
}, 120_000);

beforeEach(async () => {
  // Each test stands alone: a door that wrongly wrote in one never decides
  // the next.
  for (const [userId, role, teamRole] of [
    [LEO, "admin", LEAD],
    [ED, "editor", null],
  ])
    await q(
      `update workspace_members set role = $3, team_role_id = $4 where workspace_id = $1 and user_id = $2`,
      [JOBS_SPACE, userId, role, teamRole]
    );
  await q(`update grant_roles set cannot_see = $2::text[] where id = $1`, [
    LEAD,
    [PRICE],
  ]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 }))
  );
});

// Hidden fields are switched off in the product (`HIDDEN_FIELDS`): this suite is
// about what they do once on.
HIDDEN_FIELDS.enabled = true;

describe("a member role given by itself is measured as its default row", () => {
  it.each(["admin", "editor", "viewer"] as const)(
    "a manager on a narrower role does not take %s for themself",
    async (to) => {
      await expect(
        spaces(LEO).updateMemberRole({
          workspaceId: JOBS_SPACE,
          userId: LEO,
          role: to,
        })
      ).rejects.toMatchObject(WIDER);
      expect(await seatOf(JOBS_SPACE, LEO)).toEqual({
        role: "admin",
        team_role_id: LEAD,
      });
    }
  );

  it("nor gives it to a member, nor adds one with it", async () => {
    await expect(
      spaces(LEO).updateMemberRole({
        workspaceId: JOBS_SPACE,
        userId: ED,
        role: "admin",
      })
    ).rejects.toMatchObject(WIDER);
    expect((await seatOf(JOBS_SPACE, ED))?.role).toBe("editor");
    const added = await person();
    await expect(
      spaces(LEO).addMember({
        workspaceId: JOBS_SPACE,
        userId: added,
        role: "editor",
      })
    ).rejects.toMatchObject(WIDER);
    expect(await seatOf(JOBS_SPACE, added)).toBeUndefined();
  });

  it("CONTROL: an admin on the plain role and the space's owner do both", async () => {
    for (const actor of [ADA, OLGA]) {
      const added = await person();
      await spaces(actor).addMember({
        workspaceId: JOBS_SPACE,
        userId: added,
        role: "editor",
      });
      expect((await seatOf(JOBS_SPACE, added))?.role).toBe("editor");
      await spaces(actor).updateMemberRole({
        workspaceId: JOBS_SPACE,
        userId: added,
        role: "admin",
      });
      expect((await seatOf(JOBS_SPACE, added))?.role).toBe("admin");
    }
  });

  it("CONTROL: a manager on a narrower role still gives a role within their own", async () => {
    const crew = await role(CREW, { hides: [PRICE] });
    const member = await person();
    await seat(JOBS_SPACE, member, "viewer");
    await expect(
      roles(LEO).give({
        roleId: crew,
        userId: member,
        at: { kind: "space", workspaceId: JOBS_SPACE },
      })
    ).resolves.toMatchObject({ given: true });
  });

  it("a role that leaves a resource to its base is not given, nor made", async () => {
    // Hides the price as Lead does; documents, not named, follow Editor.
    const open = await role(JOBS, { hides: [PRICE] });
    const member = await person();
    await seat(JOBS_SPACE, member, "viewer");
    const give = (actor: string) =>
      roles(actor).give({
        roleId: open,
        userId: member,
        at: { kind: "space", workspaceId: JOBS_SPACE },
      });
    const DOCUMENTS = {
      ...WIDER,
      message: expect.stringContaining("document.create"),
    };
    await expect(give(LEO)).rejects.toMatchObject(DOCUMENTS);
    expect((await seatOf(JOBS_SPACE, member))?.team_role_id).toBeNull();
    await expect(
      roles(LIM).create({
        name: "Documents left out",
        grant: { permissions: JOBS },
        forPeople: true,
      })
    ).rejects.toMatchObject(DOCUMENTS);
    // CONTROL: an admin on the plain role gives it.
    await give(ADA);
    expect((await seatOf(JOBS_SPACE, member))?.team_role_id).toBe(open);
  });

  it("a request for a project seat is measured again when it is approved", async () => {
    const asked = async (
      asker: string,
      to: string
    ): Promise<typeof proposals.$inferSelect> => {
      const [row] = await (h.db as typeof database)
        .insert(proposals)
        .values({
          workspaceId: JOBS_SPACE,
          targetType: "projectMember",
          targetId: randomUUID(),
          proposalType: "create",
          subjectUserId: asker,
          createdBy: asker,
          status: "pending",
          data: {
            targetType: "projectMember",
            changeType: "create",
            data: { projectId: SITE, userId: to, role: "editor" },
          },
        } as never)
        .returning();
      return row!;
    };
    const approve = (proposal: typeof proposals.$inferSelect, userId: string) =>
      dispatchProposalApproval(
        {
          proposal,
          payload: proposal.data,
          userId,
          input: { proposalId: proposal.id },
          ctx: { db: h.db, authenticated: true, userId },
          deps: {
            db: h.db,
            isRequestShapedProposalData: () => true,
            emitProposalReviewed: () => undefined,
            reportProposalOutcome: () => undefined,
            stampProjectMembership: async () => undefined,
            resolveMessagingAccountForPlatform: async () => null,
          },
        } as never,
        async () => undefined
      );
    /** The line the seat is written from (`projectMember.create.validated`). */
    const handedOver = () =>
      vi
        .mocked(auditLog)
        .mock.calls.filter(
          ([line]) =>
            line.subjectType === "projectMember" && line.phase === "validated"
        ).length;
    vi.mocked(auditLog).mockClear();
    // Asked for by somebody whose role is narrower now: the owner's yes too.
    await expect(
      approve(await asked(LEO, await person()), OLGA)
    ).rejects.toMatchObject(WIDER);
    // Asked for by somebody who holds enough: not on a narrower one's yes.
    await expect(
      approve(await asked(ADA, await person()), LEO)
    ).rejects.toMatchObject(WIDER);
    expect(handedOver()).toBe(0);
    // CONTROL: both hold enough, and the seat is handed over to be written.
    vi.mocked(auditLog).mockResolvedValueOnce({ id: randomUUID() } as never);
    await approve(await asked(ADA, await person()), OLGA);
    expect(handedOver()).toBe(1);
  });

  it("a project seat: the same, an owner's seat of the project included", async () => {
    const seats = async (userId: string) =>
      q(`select role from project_members where user_id = $1`, [userId]);
    const grant = (actor: string, userId: string, to: "owner" | "editor") =>
      relationsRouter
        .createCaller(ctx(actor))
        .grantAnchorMembership({ anchorId: SITE, userId, role: to });
    const added = await person();
    await expect(grant(LEO, added, "editor")).rejects.toMatchObject(WIDER);
    await expect(grant(ADA, added, "owner")).rejects.toMatchObject(WIDER);
    expect(await seats(added)).toEqual([]);
    await grant(ADA, added, "editor");
    expect(await seats(added)).toEqual([{ role: "editor" }]);
    const second = await person();
    await grant(OLGA, second, "owner");
    expect(await seats(second)).toEqual([{ role: "owner" }]);
  });

  it("an account seated for a key's owner: only where they hold as much", async () => {
    const seated = async (owner: string) =>
      (
        await resolveExternalUserMapping(randomUUID(), randomUUID(), {
          parentOwnerUserId: owner,
          seatWorkspaceId: JOBS_SPACE,
        })
      )?.seatedIn;
    expect(await seated(LEO)).toEqual([]);
    expect(await seated(ADA)).toEqual([JOBS_SPACE]);
  });

  it("with every space chosen: each working space they edit, never one they hold less in", async () => {
    vi.stubEnv("HUB_PROTOCOL_EXTERNAL_USER_WORKSPACE_STRATEGY", "all");
    try {
      const seated = async (owner: string) =>
        (
          await resolveExternalUserMapping(randomUUID(), randomUUID(), {
            parentOwnerUserId: owner,
          })
        )?.seatedIn;
      // An editor holds as much as the seat given (an editor's), so it is given
      // where they edit; managing each is not asked of a pod set to "all".
      expect(await seated(ED)).toEqual([JOBS_SPACE]);
      expect(await seated(ADA)).toContain(JOBS_SPACE);
      // A member holds less than an editor: nowhere.
      expect(await seated(PIA)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("an edit that makes a role wider asks every place it is held", () => {
  /** Held by one person in a space no pod admin manages. */
  async function heldInPrivate(
    ...args: Parameters<typeof role>
  ): Promise<{ id: string; holder: string }> {
    const id = await role(...args);
    const holder = await person();
    await seat(PRIVATE, holder, "editor", id);
    return { id, holder };
  }

  it("its permissions: refused, the role and the seat stay; the pod's owner may", async () => {
    const { id, holder } = await heldInPrivate(JOBS);
    const wider = [...JOBS, "document.delete", "entity.deal.delete"];
    await expect(roles(ADA).update(edit(id, wider))).rejects.toMatchObject(
      ELSEWHERE
    );
    expect((await stored(id)).permissions).toEqual(JOBS);
    expect((await seatOf(PRIVATE, holder))?.role).toBe("editor");
    await roles(OLGA).update(edit(id, wider));
    expect((await stored(id)).permissions).toEqual(wider);
  });

  it("its answers, and the fields it hides", async () => {
    const { id } = await heldInPrivate(JOBS, {
      hides: [PRICE],
      acts: { "record.delete": "never" },
    });
    await expect(
      roles(ADA).setActs({ id, acts: { "record.delete": "asks_first" } })
    ).rejects.toMatchObject(ELSEWHERE);
    expect((await stored(id)).acts).toEqual({ "record.delete": "never" });
    await expect(
      roles(ADA).setHiddenFields({ id, cannotSee: [] })
    ).rejects.toMatchObject(ELSEWHERE);
    expect((await stored(id)).cannot_see).toEqual([PRICE]);
  });

  it("dropping a resource it narrowed: that resource then follows its base", async () => {
    const { id } = await heldInPrivate([...JOBS, "document.read"]);
    await expect(roles(ADA).update(edit(id, JOBS))).rejects.toMatchObject(
      ELSEWHERE
    );
  });

  it("CONTROL: narrowing it, and widening a role held only where they manage", async () => {
    const { id } = await heldInPrivate(JOBS);
    await roles(ADA).update(edit(id, ["entity.job.read", "entity.job.update"]));
    await roles(ADA).setHiddenFields({ id, cannotSee: [PHONE] });
    expect(await stored(id)).toMatchObject({
      permissions: ["entity.job.read", "entity.job.update"],
      cannot_see: [PHONE],
    });
    const here = await role(JOBS);
    const holder = await person();
    await seat(JOBS_SPACE, holder, "editor", here);
    await roles(ADA).update(edit(here, [...JOBS, "entity.deal.read"]));
    expect((await stored(here)).permissions).toContain("entity.deal.read");
  });

  it("an open invite holds the role where it seats the person, for them too", async () => {
    const invited = async (
      roleId: string,
      space: string,
      email: string,
      open = true
    ) =>
      q(
        `insert into invites (id, type, workspace_id, email, role, team_role_id, token, invited_by, expires_at, created_at)
         values (gen_random_uuid(), 'workspace', $1, $2, 'editor', $3, $4, $5, now() + $6::interval, now())`,
        [space, email, roleId, randomUUID(), PAT, open ? "7 days" : "-1 day"]
      );
    const wider = [...JOBS, "entity.deal.read"];
    // To a space the editor does not manage.
    const there = await role(JOBS);
    await invited(there, PRIVATE, `${randomUUID()}@x.test`);
    await expect(roles(ADA).update(edit(there, wider))).rejects.toMatchObject(
      ELSEWHERE
    );
    expect((await stored(there)).permissions).toEqual(JOBS);
    // To the editor themself, in a space they manage.
    const mine = await role(JOBS);
    await invited(mine, JOBS_SPACE, `${ADA.toUpperCase()}@x.test`);
    await expect(roles(ADA).update(edit(mine, wider))).rejects.toMatchObject(
      WIDER
    );
    // CONTROL: an invite that is over holds nothing.
    const over = await role(JOBS);
    await invited(over, PRIVATE, `${randomUUID()}@x.test`, false);
    await roles(ADA).update(edit(over, wider));
    expect((await stored(over)).permissions).toEqual(wider);
  });

  it("a default row, held by every seat of its member role", async () => {
    const row = (await roles(OLGA).list()).find(
      (r) => r.systemKey === "viewer"
    )!;
    const all = row.grant.permissions;
    // A Viewer somebody CHOSE in a space ADA does not manage holds this row (one
    // nobody chose holds the Member row: `UNCHOSEN_VIEWERS`).
    await seat(PRIVATE, await person(), "viewer", row.id);
    await roles(OLGA).update(edit(row.id, ["entity.job.read"], "Viewer"));
    await expect(
      roles(ADA).update(edit(row.id, all, "Viewer"))
    ).rejects.toMatchObject(ELSEWHERE);
    expect((await stored(row.id)).permissions).toEqual(["entity.job.read"]);
    await roles(OLGA).update(edit(row.id, all, "Viewer"));
  });

  it("nobody makes wider the role of their own seat, in a space they manage", async () => {
    const local = await role([...JOBS, "document.delete"]);
    const space = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Local', $2, '{}'::jsonb)`,
      [space, OLGA]
    );
    await seat(space, ADA, "admin", local);
    await expect(roles(ADA).update(edit(local, ["*"]))).rejects.toMatchObject(
      WIDER
    );
    expect((await stored(local)).permissions).not.toContain("*");
  });

  it("a template's update: not applied, and said; the pod's owner applies it", async () => {
    const install = (userId: string, verbs: string[]) =>
      applyTemplateTeamRoles({
        userId,
        templateSlug: "field-ops",
        teamRoles: [
          { key: "tech", label: { en: "Tech" }, can: { job: verbs } },
        ],
      });
    const [made] = await install(OLGA, ["read"]);
    const holder = await person();
    await seat(PRIVATE, holder, "viewer", made!.roleId!);
    const [refused] = await install(ADA, ["read", "update"]);
    expect(refused!.status).toBe("failed");
    expect(refused!.message).toContain("a place you do not manage");
    expect((await stored(made!.roleId!)).permissions).toEqual([
      "entity.job.read",
    ]);
    expect((await seatOf(PRIVATE, holder))?.role).toBe("viewer");
    const [applied] = await install(OLGA, ["read", "update"]);
    expect(applied!.status).toBe("updated");
    expect((await seatOf(PRIVATE, holder))?.role).toBe("editor");
  });
});

describe("a field the giver's role hides", () => {
  it("is not shown again by them, on their own role or another", async () => {
    await expect(
      roles(LIM).setHiddenFields({ id: LEAD, cannotSee: [] })
    ).rejects.toMatchObject(WIDER);
    expect((await stored(LEAD)).cannot_see).toEqual([PRICE]);
    const other = await role(CREW, { hides: [PRICE] });
    await expect(
      roles(LIM).setHiddenFields({ id: other, cannotSee: [PHONE] })
    ).rejects.toMatchObject(WIDER);
    expect((await stored(other)).cannot_see).toEqual([PRICE]);
    // CONTROL: hiding more narrows; an admin whose role hides nothing shows it.
    await roles(LIM).setHiddenFields({ id: other, cannotSee: [PRICE, PHONE] });
    expect((await stored(other)).cannot_see).toEqual([PHONE, PRICE]);
    await roles(ADA).setHiddenFields({ id: other, cannotSee: [] });
    expect((await stored(other)).cannot_see).toEqual([]);
  });

  it("is hidden by a role they give, else it is not given", async () => {
    const shows = await role(CREW);
    const hides = await role(CREW, { hides: [PRICE] });
    const member = await person();
    await seat(JOBS_SPACE, member, "viewer");
    const give = (roleId: string) =>
      roles(LEO).give({
        roleId,
        userId: member,
        at: { kind: "space", workspaceId: JOBS_SPACE },
      });
    await expect(give(shows)).rejects.toMatchObject({
      ...WIDER,
      message: expect.stringContaining(PRICE),
    });
    expect((await seatOf(JOBS_SPACE, member))?.team_role_id).toBeNull();
    await give(hides);
    expect((await seatOf(JOBS_SPACE, member))?.team_role_id).toBe(hides);
  });

  it("is hidden by a role they make", async () => {
    const made = await roles(LIM).create({
      name: "Made by a narrower admin",
      grant: { permissions: CREW },
      forPeople: true,
    });
    expect((await stored(made.id)).cannot_see).toEqual([PRICE]);
    // CONTROL: an admin whose role hides nothing makes one that hides nothing.
    const plain = await roles(ADA).create({
      name: "Made by a plain admin",
      grant: { permissions: JOBS },
      forPeople: true,
    });
    expect((await stored(plain.id)).cannot_see ?? []).toEqual([]);
  });
});

describe("an invite gives what may be given when it is accepted", () => {
  const invite = async (
    actor: string,
    who: string,
    pick: { teamRoleId?: string; role?: "editor" }
  ) =>
    spaces(actor).createInvite({
      type: "workspace",
      workspaceId: JOBS_SPACE,
      email: `${who}@x.test`,
      ...pick,
    });

  it("a new link for it is not made by somebody who holds less", async () => {
    const who = await person();
    const sent = await invite(OLGA, who, { role: "editor" });
    await expect(
      spaces(LEO).regenerateInvite({ id: sent.id })
    ).rejects.toMatchObject(WIDER);
    // CONTROL: an admin on the plain role makes a new one, and it seats.
    const renewed = await spaces(ADA).regenerateInvite({ id: sent.id });
    await spaces(who).acceptInvite({ token: renewed.token });
    expect((await seatOf(JOBS_SPACE, who))?.role).toBe("editor");
  });

  it("its inviter's role was narrowed since: refused, no seat, the invite kept", async () => {
    const inviter = await person();
    await seat(JOBS_SPACE, inviter, "admin");
    const who = await person();
    const sent = await invite(inviter, who, { role: "editor" });
    await roles(OLGA).give({
      roleId: LEAD,
      userId: inviter,
      at: { kind: "space", workspaceId: JOBS_SPACE },
    });
    await expect(
      spaces(who).acceptInvite({ token: sent.token })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await seatOf(JOBS_SPACE, who)).toBeUndefined();
    // CONTROL: given Admin back, the same link seats the person.
    await spaces(OLGA).updateMemberRole({
      workspaceId: JOBS_SPACE,
      userId: inviter,
      role: "admin",
    });
    await spaces(who).acceptInvite({ token: sent.token });
    expect((await seatOf(JOBS_SPACE, who))?.role).toBe("editor");
  });

  it("the role it names was deleted since: refused, never its plain base", async () => {
    const crew = await role(JOBS);
    const who = await person();
    const sent = await invite(OLGA, who, { teamRoleId: crew });
    await roles(OLGA).archive({ id: crew });
    await expect(
      spaces(who).acceptInvite({ token: sent.token })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await seatOf(JOBS_SPACE, who)).toBeUndefined();
  });
});

describe("hidden fields switched off", () => {
  it("the door refuses in plain words, and what is stored stays", async () => {
    const id = await role(JOBS);
    await roles(OLGA).setHiddenFields({ id, cannotSee: [PRICE] });
    const before = (await stored(id)).cannot_see;
    HIDDEN_FIELDS.enabled = false;
    try {
      await expect(
        roles(OLGA).setHiddenFields({ id, cannotSee: [PHONE] })
      ).rejects.toMatchObject({ message: HIDDEN_FIELDS_LATER });
      expect((await stored(id)).cannot_see).toEqual(before);
    } finally {
      HIDDEN_FIELDS.enabled = true;
    }
    // CONTROL: switched on, the same call goes through.
    await roles(OLGA).setHiddenFields({ id, cannotSee: [PHONE] });
    expect((await stored(id)).cannot_see).toEqual([PHONE]);
  });
});

describe("somebody limited in the space, on a project they own", () => {
  /** An editor of jobs in the space, or a plain one, owner of a project there. */
  async function owns(teamRole: string | null) {
    const me = await person();
    await seat(JOBS_SPACE, me, "editor", teamRole);
    const project = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, $4)`,
      [project, me, JOBS_SPACE, `Site ${project}`]
    );
    const deal = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, system_data)
       values ($1, $2, $3, 'deal', 'A deal', '{}'::jsonb, '{}'::jsonb)`,
      [deal, OLGA, JOBS_SPACE]
    );
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type, state)
       values (gen_random_uuid(), $1, $2, $3, 'belongs_to_project', 'active')`,
      [OLGA, deal, project]
    );
    const give = (userId: string, to: "owner" | "editor" | "viewer") =>
      relationsRouter
        .createCaller(ctx(me))
        .grantAnchorMembership({ anchorId: project, userId, role: to });
    const may = async () => {
      const changes =
        (await teamRoleWriteDenial(me, {
          subjectType: "entity",
          action: "update",
          data: { id: deal },
        })) === null;
      const grant = await personGrantOf(h.db as never, me);
      const rows = await (h.db as typeof database)
        .select({ id: entities.id })
        .from(entities)
        .where(
          and(
            eq(entities.id, deal),
            grant ? personGrantReadClause(entities, grant, me) : undefined
          )
        );
      return { changes, reads: rows.length === 1 };
    };
    return { me, project, give, may };
  }

  // The default Viewer row reads every kind; their own role reads jobs only. A
  // role is judged by its own width whoever gets it (the check does not know
  // the receiver), so the seat is refused and nothing is lifted.
  it("a default Viewer seat reads every kind: wider than their own role, refused, lifts nothing", async () => {
    const { me, give, may } = await owns(await role(JOBS));
    expect(await may()).toEqual({ changes: false, reads: false });
    await expect(give(me, "viewer")).rejects.toMatchObject(WIDER);
    expect(await may()).toEqual({ changes: false, reads: false });
  });

  it("nor do they give others more than they hold, by an owner's seat there", async () => {
    const { me, project, give } = await owns(await role(JOBS));
    await q(
      `insert into project_members (id, project_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
      [project, me]
    );
    await expect(give(await person(), "editor")).rejects.toMatchObject(WIDER);
  });

  it("nor by a wider role they hold there", async () => {
    const { me, project } = await owns(await role(JOBS));
    const wider = await role(["entity.*.read", "entity.*.update"]);
    await q(
      `insert into project_members (id, project_id, user_id, role, team_role_id) values (gen_random_uuid(), $1, $2, 'editor', $3)`,
      [project, me, wider]
    );
    const other = await person();
    await q(
      `insert into project_members (id, project_id, user_id, role) values (gen_random_uuid(), $1, $2, 'viewer')`,
      [project, other]
    );
    await expect(
      roles(me).give({
        roleId: wider,
        userId: other,
        at: { kind: "project", projectId: project },
      })
    ).rejects.toMatchObject(WIDER);
  });

  it("they delete the project they made only as their role allows", async () => {
    const may = async (teamRole: string | null) => {
      const { me, project } = await owns(teamRole);
      return mayDeleteProject(
        { id: project, userId: me, workspaceId: JOBS_SPACE },
        me
      );
    };
    expect(await may(null)).toEqual({ allowed: true });
    expect(
      await may(await role(["project.read", "project.update"]))
    ).toMatchObject({
      allowed: false,
      reason: expect.stringContaining("project.delete"),
    });
  });

  it("CONTROL: with no limiting role, nothing changes for them", async () => {
    const { me, give, may } = await owns(null);
    await give(me, "editor");
    expect(await may()).toEqual({ changes: true, reads: true });
    await give(await person(), "editor");
  });

  // A Viewer they choose is a chosen Viewer: it views only (it reads every
  // kind, changes none), and the seat can be chosen back to Editor.
  it("a Viewer seat they choose for themselves views only, and can be chosen back", async () => {
    const { me, project, give, may } = await owns(null);
    await give(me, "viewer");
    expect(await may()).toEqual({ changes: false, reads: true });
    // Choosing again is the role door's (the seat door answers `exists` for a
    // seat already held): the maker of the project gives themself Editor back.
    const editor = (await roles(me).list()).find(
      (r) => r.systemKey === "editor"
    )!;
    await roles(me).give({
      roleId: editor.id,
      userId: me,
      at: { kind: "project", projectId: project },
    });
    expect(await may()).toEqual({ changes: true, reads: true });
  });
});

describe("a guest seat beside a seat in the space", () => {
  it("does not keep a member from taking a record out of the project", async () => {
    const record = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, system_data)
       values ($1, $2, $3, 'job', 'A job', '{}'::jsonb, '{}'::jsonb)`,
      [record, OLGA, JOBS_SPACE]
    );
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type, state)
       values (gen_random_uuid(), $1, $2, $3, 'belongs_to_project', 'active')`,
      [OLGA, record, SITE]
    );
    const member = await person();
    await seat(JOBS_SPACE, member, "editor");
    await q(
      `insert into project_members (id, project_id, user_id, role) values (gen_random_uuid(), $1, $2, 'guest')`,
      [SITE, member]
    );
    await expect(
      fileEntitiesGoverned({
        userId: member,
        projectId: SITE,
        entityIds: [record],
        remove: true,
      })
    ).resolves.toMatchObject({ status: "unfiled" });
  });
});

describe("a record taken out of a project", () => {
  it("a record is not taken out of a project by somebody whose role there allows less", async () => {
    const project = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'Site C')`,
      [project, OLGA, JOBS_SPACE]
    );
    const record = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, system_data)
       values ($1, $2, $3, 'job', 'A job', '{}'::jsonb, '{}'::jsonb)`,
      [record, OLGA, JOBS_SPACE]
    );
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type, state)
       values (gen_random_uuid(), $1, $2, $3, 'belongs_to_project', 'active')`,
      [OLGA, record, project]
    );
    const filed = async () =>
      (
        await q(
          `select 1 from relations where source_entity_id = $1 and target_entity_id = $2 and state = 'active'`,
          [record, project]
        )
      ).length;
    const reader = await role(["entity.job.read"]);
    const member = await person();
    await seat(JOBS_SPACE, member, "editor");
    await q(
      `insert into project_members (id, project_id, user_id, role, team_role_id) values (gen_random_uuid(), $1, $2, 'viewer', $3)`,
      [project, member, reader]
    );
    const takeOut = (userId: string) =>
      fileEntitiesGoverned({
        userId,
        projectId: project,
        entityIds: [record],
        remove: true,
      });
    await expect(takeOut(member)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await filed()).toBe(1);
    // CONTROL: an editor of the space with no seat on the project does.
    const other = await person();
    await seat(JOBS_SPACE, other, "editor");
    await expect(takeOut(other)).resolves.toMatchObject({ status: "unfiled" });
    expect(await filed()).toBe(0);
  });
});

describe("a role replaced on a seat: what the receiver reads in no space", () => {
  /** A space the pod's owner makes; the giver is its admin with no role chosen. */
  async function setup() {
    const [home, other] = [randomUUID(), randomUUID()];
    for (const id of [home, other])
      await q(
        `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
        [id, `Space ${id}`, OLGA]
      );
    const giver = await person();
    // Limited by a role chosen in one space; admin with no role in the other.
    await seat(home, giver, "editor", await role(JOBS));
    await seat(other, giver, "admin");
    const receiver = await person();
    await seat(other, receiver, "editor", await role(JOBS));
    const give = (roleId: string) =>
      roles(giver).give({
        roleId,
        userId: receiver,
        at: { kind: "space", workspaceId: other },
      });
    return { give };
  }

  it("a wider role on the seat widens what they read in no space: refused to a giver limited there", async () => {
    const { give } = await setup();
    await expect(
      give(await role(["entity.*.read", "entity.*.update", "document.read"]))
    ).rejects.toMatchObject(WIDER);
  });

  it("CONTROL: a role no wider than the one it replaces is given", async () => {
    const { give } = await setup();
    await expect(give(await role(JOBS))).resolves.toBeDefined();
  });
});

describe("an invite to the pod: a pod owner's or admin's seat decides by itself in no space", () => {
  const podInvite = async (actor: string, pick: { teamRoleId?: string } = {}) =>
    spaces(actor).createInvite({
      type: "pod",
      email: `${randomUUID()}@x.test`,
      ...pick,
    });

  it("a pod owner with a limited role on one space seat reads pod-wide and invites a default Member", async () => {
    const space = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Try out', $2, '{}'::jsonb)`,
      [space, PAT]
    );
    await seat(space, OLGA, "editor", await role(JOBS));
    // Never limited in no space: no person grant follows the space seat.
    expect(await personGrantOf(h.db as never, OLGA)).toBeNull();
    await expect(podInvite(OLGA)).resolves.toBeDefined();
  });

  /**
   * A role for a pod ADMIN's seat: it sits on the Admin base (it names the
   * vault, which only Admin covers), so the seat stays an admin's; the pod's
   * owner alone makes or unmakes an admin.
   */
  const adminRole = (perms: string[]) => role([...perms, "vault.read"]);

  /** A pod admin whose role is CHOSEN on their pod seat: the one who is limited. */
  async function adminWithPodRole(perms: string[]) {
    const admin = await person();
    await seat(POD_ADMIN, admin, "admin");
    await q(
      `insert into pod_members (user_id, pod_role) values ($1, 'admin') on conflict do nothing`,
      [admin]
    );
    await roles(OLGA).give({
      roleId: await adminRole(perms),
      userId: admin,
      at: { kind: "pod" },
    });
    return admin;
  }

  // Only a pod owner or admin makes a pod invite (`routers/workspaces/invites.ts`),
  // so the only inviter a seat limits is one whose pod seat holds a chosen role:
  // the ordinary width check already refuses a wider role for them.
  it("a pod admin with a role chosen on their pod seat is refused a wider role at making (the ordinary width check)", async () => {
    const admin = await adminWithPodRole(JOBS);
    await expect(
      podInvite(admin, {
        teamRoleId: await role(["entity.*.read", "document.read"]),
      })
    ).rejects.toMatchObject(WIDER);
  });

  it("made while unlimited, then the role is chosen on their pod seat, then accepted: no seat, the invite kept", async () => {
    const admin = await person();
    await seat(POD_ADMIN, admin, "admin");
    await q(
      `insert into pod_members (user_id, pod_role) values ($1, 'admin') on conflict do nothing`,
      [admin]
    );
    const sent = await podInvite(admin, {
      teamRoleId: await role(["entity.*.read", "document.read"]),
    });
    await roles(OLGA).give({
      roleId: await adminRole(JOBS),
      userId: admin,
      at: { kind: "pod" },
    });
    const who = await person();
    await expect(
      spaces(who).acceptInvite({ token: sent.token })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const kept = await q(`select 1 from invites where id = $1`, [sent.id]);
    expect(kept).toHaveLength(1);
  });

  it("a pod admin limited to jobs by a space seat invites with any role they may give", async () => {
    const admin = await person();
    await seat(POD_ADMIN, admin, "admin");
    await seat(JOBS_SPACE, admin, "editor", await role(JOBS));
    await expect(podInvite(admin)).resolves.toBeDefined();
    await expect(
      podInvite(admin, {
        teamRoleId: await role(["entity.*.read", "document.read"]),
      })
    ).resolves.toBeDefined();
  });
});
