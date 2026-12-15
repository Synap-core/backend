/**
 * Share ONE record with a PERSON by email (share slice 2), end to end on PGlite.
 *
 * Driven through the REAL `shares` tRPC router (the one share door), the REAL
 * share core (`planShare` / `applyShare` → a 'project' invite, 0529), the REAL
 * one mailer (`emailInvite` → `sendCpInviteEmail`, with `fetch` as the Control
 * Plane), the REAL `workspaces` invite procedures (`previewInvite`,
 * `acceptInvite` → the ONE accept door `acceptInviteFor`), the REAL console
 * "Create account and join" route (`/setup/accept-invite`), the REAL exposure
 * floor (`scopedDb`, `loadReadableDocument`) and the REAL `share/create`
 * approval executor. Migrations 0276 and 0529 run after the Drizzle DDL.
 *
 * THE GATE: as in `share-doors.pglite.test.ts`, `checkPermissionOrPropose`
 * grants a human and asks the REAL `resolveAgentGovernanceDecision` for an
 * agent. Stubbed: the pod→CP credential, Kratos identity creation, the audit
 * log, the split-brain guard.
 *
 * What this CANNOT see: the Control Plane's answer to the `project` type (its
 * own suite), a browser rendering the invite page (pod admin), production
 * Postgres, and Kratos itself (the registration gate reads only an invite's
 * address and expiry, whatever its type).
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  gateCalls: [] as Array<Record<string, unknown>>,
  nextIdentity: "",
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  h.db = db;
  const call = (fn: unknown, ...args: unknown[]) =>
    (fn as (...a: unknown[]) => Promise<unknown>)(...args);
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: { append: async () => undefined },
    ensureTeamPersonForMember: async () => undefined,
    podCpAuthHeaders: async () => ({
      via: "pod-jwt",
      headers: { Authorization: "Bearer pod-signed" },
      bearer: "pod-signed",
    }),
    // The REAL helper, on this PGlite (its default connection is the
    // package's own client, which the export swap above does not reach).
    recordInviteAcceptance: (invite: unknown, userId: string) =>
      call(actual.recordInviteAcceptance, invite, userId, db),
  };
});
vi.mock("../../../utils/permission-check.js", async () => {
  const { resolveAgentGovernanceDecision } =
    await import("@synap/database/agent-governance");
  return {
    checkPermissionOrPropose: vi.fn(async (opts: Record<string, unknown>) => {
      h.gateCalls.push(opts);
      const agentUserId = opts.agentUserId as string | undefined;
      if (!agentUserId) return { granted: true };
      const gov = await resolveAgentGovernanceDecision({
        db: h.db as never,
        agentUserId,
        workspaceId: opts.workspaceId as string,
        subjectType: opts.subjectType as string,
        action: opts.action as string,
        preferAgentMetadataAutoApproveFor: true,
      } as never);
      if (gov.decision === "execute") return { granted: true };
      if (gov.decision === "deny") return { denied: true, reason: gov.reason };
      return {
        granted: false,
        proposalId: randomUUID(),
        proposalType: `${opts.subjectType}.${opts.action}`,
        summary: "",
        reasoning: "",
        reviewPath: "",
        reviewUrl: "",
      };
    }),
    previewPermissionDecision: vi.fn(),
    proposedMessageFor: vi.fn(() => "proposed"),
  };
});
vi.mock("../../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/auth", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  kratosAdmin: {
    createIdentity: vi.fn(async () => ({ data: { id: h.nextIdentity } })),
    deleteIdentity: vi.fn(async () => ({})),
  },
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { entities } from "@synap/database/schema";
import { ProjectRepository } from "@synap/database";
import { config } from "@synap-core/core";
import { OpenAPIHono } from "@hono/zod-openapi";
import { AccessContext, scopedDb } from "../../../access/index.js";
import { sharesRouter } from "../../../routers/shares.js";
import { workspacesRouter } from "../../../routers/workspaces.js";
import { registerSetupRoutes } from "../../../routers/hub-protocol/rest/setup.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";
import {
  loadEditableDocument,
  loadReadableDocument,
} from "../../../utils/document-edit-access.js";

// ── Principals ──
const A = randomUUID(); // owner of W and of the anchor P; human
const AG = randomUUID(); // an AGENT acting for A
const ED2 = randomUUID(); // a workspace EDITOR: may write the record, not administer P
const G = randomUUID(); // the person invited by email (an account, no access)
const G_EMAIL = "guest.person@example.test";
const N_EMAIL = "new.person@example.test"; // no account yet
const W = randomUUID();
let P = ""; // the anchor project (W)

const ED = randomUUID(); // entity owning document D
const D = randomUUID(); // THE document shared
const U = randomUUID(); // an unshared entity of W
const F = randomUUID(); // an entity FILED INTO P, never shared
const EF = randomUUID(); // entity owning document DF, filed into P, never shared
const DF = randomUUID(); // a second document of the project

const CP = "https://cp.test";
const cp = {
  calls: [] as Array<{ path: string; body: Record<string, unknown> }>,
  answers: {} as Record<string, { status: number; body: unknown }>,
};
const emails = () =>
  cp.calls.filter((c) => c.path === "/internal/invite-email");

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      !c.primary && c.hasDefault
        ? type.startsWith("timestamp")
          ? " default now()"
          : type === "uuid"
            ? " default gen_random_uuid()"
            : ""
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const shares = (userId: string) =>
  sharesRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: null,
  } as never);
const agentShares = sharesRouter.createCaller({
  authenticated: true,
  userId: A,
  agentUserId: AG,
  keyType: "agent",
  workspaceId: null,
} as never);
const invitesAs = (userId: string | null) =>
  workspacesRouter.createCaller(
    (userId
      ? { db: h.db, authenticated: true, userId, workspaceId: null }
      : { db: h.db, authenticated: false }) as never
  );

async function errOf(p: Promise<unknown>) {
  try {
    await p;
    return null;
  } catch (err) {
    const e = err as { code?: string; message?: string };
    return { code: e.code, message: e.message };
  }
}
const codeOf = async (p: Promise<unknown>) => (await errOf(p))?.code ?? "OK";

const seenEntities = async (userId: string) =>
  new Set(
    (
      await scopedDb(AccessContext.operator({ userId })).findMany<{
        id: string;
      }>(entities)
    ).map((r) => r.id)
  );

const shareDocWith = (email: string, by = A) =>
  shares(by).share({
    resourceType: "document",
    resourceId: D,
    anchorProjectId: P,
    audience: "guest",
    inviteEmail: email,
  });

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const file of [
    "0276_exposure_substrate.sql",
    "0529_invites_project.sql",
  ])
    await h.client!.exec(
      readFileSync(
        path.resolve(here, "../../../../../database/migrations", file),
        "utf8"
      )
    );

  for (const [u, email, name] of [
    [A, "owner@example.test", "Ada Owner"],
    [ED2, "editor@example.test", "Ed Itor"],
    [G, G_EMAIL, "Grace Guest"],
  ] as const) {
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,$3,'human')`,
      [u, email, name]
    );
  }
  await q(
    `insert into users (id, email, user_type, agent_metadata) values ($1,$2,'agent','{}'::jsonb)`,
    [AG, `${AG}@agents.test`]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [W, A]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$2,$5,'editor'),($6,$2,$7,'editor')`,
    [randomUUID(), W, A, randomUUID(), AG, randomUUID(), ED2]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner'),($3,$4,'member')`,
    [randomUUID(), A, randomUUID(), ED2]
  );
  P = (
    await new ProjectRepository(
      h.db as never,
      {
        append: async () => undefined,
      } as never
    ).create({ name: "Portal", workspaceId: W, userId: A }, A)
  ).id;

  for (const [id, title, doc] of [
    [ED, "Q3 plan", D],
    [U, "unshared", null],
    [F, "filed, not shared", null],
    [EF, "filed doc", DF],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, title, document_id) values ($1,$2,$3,$4,$5)`,
      [id, A, W, title, doc]
    );
  }
  for (const [id, title] of [
    [D, "Q3 plan"],
    [DF, "Filed doc"],
  ] as const) {
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision) values ($1,$2,$3,$4,'markdown',1,1)`,
      [id, A, W, title]
    );
  }
  // F and EF belong to the project (filed), but nobody shared them.
  for (const id of [F, EF, ED]) {
    await q(
      `insert into relations (id, source_entity_id, target_entity_id, type, workspace_id, user_id) values ($1,$2,$3,'belongs_to_project',$4,$5)`,
      [randomUUID(), id, P, W, A]
    );
  }
}, 120_000);

beforeEach(() => {
  (config.server as { controlPlaneUrl?: string }).controlPlaneUrl = CP;
  cp.calls = [];
  cp.answers = {
    "/internal/invite-email": { status: 200, body: { sent: true } },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { body?: string }) => {
      const p = new URL(url).pathname;
      cp.calls.push({ path: p, body: JSON.parse(init?.body ?? "{}") });
      const a = cp.answers[p] ?? { status: 404, body: { error: "no route" } };
      return new Response(JSON.stringify(a.body), { status: a.status });
    })
  );
});

describe("the owner shares ONE document with a person by email", () => {
  let token = "";

  it("one share door: the exposure, ONE project invite, ONE email", async () => {
    const res = await shareDocWith(G_EMAIL.toUpperCase());
    if (res.status === "proposed") throw new Error("unreachable");
    expect(res).toMatchObject({
      status: "created",
      audience: "guest",
      anchorProjectId: P,
      invite: {
        status: "invited",
        email: G_EMAIL,
        emailSent: true,
        emailError: null,
      },
    });
    token = res.invite!.token!;
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    const { rows } = await q<Record<string, unknown>>(
      `select type, project_id, resource_type, resource_id, role, email, workspace_id, token_digest from invites where id=$1`,
      [res.invite!.inviteId]
    );
    expect(rows[0]).toMatchObject({
      type: "project",
      project_id: P,
      resource_type: "document",
      resource_id: D,
      role: "guest",
      email: G_EMAIL,
      workspace_id: null,
    });
    expect(rows[0]!.token_digest).toMatch(/^[0-9a-f]{64}$/);
    const edges = await q(
      `select count(*)::int as n from relations where source_entity_id=$1 and target_entity_id=$2 and type='visible_to'`,
      [ED, P]
    );
    expect(edges.rows[0]).toEqual({ n: 1 });

    // The one mailer, with the new type and its words; nothing else of the CP.
    expect(cp.calls.map((c) => c.path)).toEqual(["/internal/invite-email"]);
    expect(cp.calls[0]!.body).toMatchObject({
      type: "project",
      email: G_EMAIL,
      role: "guest",
      inviteToken: token,
      inviterName: "Ada Owner",
      orchestration: "pod_local",
      projectName: "Portal",
      resourceTitle: "Q3 plan",
    });
    // The gate was asked about the ADMIN-floored pair, carrying the invitee.
    expect(h.gateCalls.at(-1)).toMatchObject({
      subjectType: "share",
      action: "create",
      data: { inviteEmail: G_EMAIL, audience: "guest" },
    });
  });

  it("sharing again never re-invites or re-emails: one open invite per person", async () => {
    const res = await shareDocWith(G_EMAIL);
    if (res.status === "proposed") throw new Error("unreachable");
    expect(res.invite).toMatchObject({
      status: "already_invited",
      emailSent: false,
      emailError: null,
    });
    expect(res.invite!.token).toBeUndefined();
    expect(emails()).toHaveLength(0);
    const { rows } = await q(
      `select count(*)::int as n from invites where type='project' and email=$1`,
      [G_EMAIL]
    );
    expect(rows[0]).toEqual({ n: 1 });
  });

  it("a mail scanner's GET reads the invite and spends NOTHING, seats NOBODY", async () => {
    // What the email link opens first: the preview (a query), signed out.
    const preview = await invitesAs(null).previewInvite({ token });
    expect(preview).toMatchObject({
      expired: false,
      type: "project",
      email: G_EMAIL,
      projectName: "Portal",
      resourceTitle: "Q3 plan",
      resource: { type: "document", id: D },
    });
    // Twice, as scanners do.
    await invitesAs(null).previewInvite({ token });
    const left = await q(
      `select count(*)::int as n from invites where email=$1`,
      [G_EMAIL]
    );
    expect(left.rows[0]).toEqual({ n: 1 });
    const seats = await q(
      `select count(*)::int as n from project_members where user_id=$1`,
      [G]
    );
    expect(seats.rows[0]).toEqual({ n: 0 });
    expect(await seenEntities(G)).toEqual(new Set());
    // Not a space invite: the recipient's invite inbox does not list it.
    expect(await invitesAs(G).listMyInvites()).toEqual([]);
    // Spending is a MUTATION, which tRPC never serves on a GET.
    const procs = (
      workspacesRouter as unknown as {
        _def: { procedures: Record<string, { _def: { type: string } }> };
      }
    )._def.procedures;
    expect(procs.previewInvite!._def.type).toBe("query");
    expect(procs.acceptInvite!._def.type).toBe("mutation");
  });

  it("the invited person accepts (a POST) and is seated as a GUEST — nothing more", async () => {
    const accepted = await invitesAs(G).acceptInvite({ token });
    expect(accepted).toEqual({
      status: "accepted",
      type: "project",
      projectId: P,
      seated: true,
      resource: { type: "document", id: D },
    });
    const seat = await q(
      `select role, invited_by from project_members where project_id=$1 and user_id=$2`,
      [P, G]
    );
    expect(seat.rows).toEqual([{ role: "guest", invited_by: A }]);
    // No space, no pod membership: guest containment holds for them.
    const ws = await q(
      `select count(*)::int as n from workspace_members where user_id=$1`,
      [G]
    );
    const pod = await q(
      `select count(*)::int as n from pod_members where user_id=$1`,
      [G]
    );
    expect([ws.rows[0], pod.rows[0]]).toEqual([{ n: 0 }, { n: 0 }]);
    // The invite is spent and its acceptance recorded under its type.
    expect(await invitesAs(null).previewInvite({ token })).toBeNull();
    const rec = await q(
      `select invite_type, invited_email from invite_acceptances where user_id=$1`,
      [G]
    );
    expect(rec.rows).toEqual([
      { invite_type: "project", invited_email: G_EMAIL },
    ]);
    // A spent link opens nothing again.
    expect(await codeOf(invitesAs(G).acceptInvite({ token }))).toBe(
      "NOT_FOUND"
    );
  });

  it("the guest reads ONLY the shared document: not the project's other records", async () => {
    const seen = await seenEntities(G);
    expect(seen).toEqual(new Set([ED]));
    // Reachability, not shape: the body opens, read-only; the project's other
    // document (filed into P, never shared) does not.
    expect(await codeOf(loadReadableDocument(G, D))).toBe("OK");
    expect(await codeOf(loadEditableDocument(G, D))).not.toBe("OK");
    expect(await codeOf(loadReadableDocument(G, DF))).toBe("NOT_FOUND");
    // non-vacuity: the owner sees every one of them through the same floor.
    const owner = await seenEntities(A);
    for (const id of [ED, U, F, EF]) expect(owner.has(id)).toBe(true);
  });

  it("a guest cannot list who else a share reaches (anchor or record)", async () => {
    expect(await codeOf(shares(G).listShares({ anchorProjectId: P }))).toBe(
      "FORBIDDEN"
    );
    expect(
      await codeOf(
        shares(G).listShares({ resourceType: "document", resourceId: D })
      )
    ).toBe("FORBIDDEN");
  });

  it("the anchor's owner sees the people: who joined and who is invited", async () => {
    const pending = await shareDocWith(N_EMAIL);
    if (pending.status === "proposed") throw new Error("unreachable");
    const list = await shares(A).listShares({ anchorProjectId: P });
    expect(list.guestCount).toBe(1);
    expect(list.people).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "joined",
          userId: G,
          inviteId: null,
          displayName: "Grace Guest",
          email: G_EMAIL,
          initials: "GG",
          role: "guest",
          expiresAt: null,
        }),
        expect.objectContaining({
          status: "invited",
          userId: null,
          inviteId: pending.invite!.inviteId,
          displayName: N_EMAIL,
          email: N_EMAIL,
          initials: "NP",
          role: "guest",
        }),
      ])
    );
    expect(list.people).toHaveLength(2);
    // A record listing names no people (a record can reach several projects).
    const byRecord = await shares(A).listShares({
      resourceType: "document",
      resourceId: D,
    });
    expect(byRecord.people).toBeNull();
  });

  it("sharing with someone already seated invites nobody", async () => {
    const res = await shareDocWith(G_EMAIL);
    if (res.status === "proposed") throw new Error("unreachable");
    expect(res.invite).toMatchObject({
      status: "already_member",
      inviteId: null,
    });
    expect(emails()).toHaveLength(0);
  });
});

describe("who may invite, and what an agent gets", () => {
  it("a workspace editor who may write the record still cannot invite a person", async () => {
    const before = await q(`select count(*)::int as n from invites`);
    const err = await errOf(shareDocWith("someone@example.test", ED2));
    expect(err?.code).toBe("FORBIDDEN");
    const after = await q(`select count(*)::int as n from invites`);
    expect(after.rows[0]).toEqual(before.rows[0]);
    expect(emails()).toHaveLength(0);
  });

  it("an invitee is a guest share: a link has none", async () => {
    const err = await errOf(
      shares(A).share({
        resourceType: "document",
        resourceId: D,
        anchorProjectId: P,
        audience: "link",
        inviteEmail: "x@example.test",
      })
    );
    expect(err?.code).toBe("BAD_REQUEST");
  });

  it("an agent's share with a person is a PROPOSAL: no invite, no email until approved", async () => {
    const email = "agent.pick@example.test";
    const res = await agentShares.share({
      resourceType: "document",
      resourceId: D,
      anchorProjectId: P,
      audience: "guest",
      inviteEmail: email,
    });
    expect(res.status).toBe("proposed");
    const none = await q(
      `select count(*)::int as n from invites where email=$1`,
      [email]
    );
    expect(none.rows[0]).toEqual({ n: 0 });
    expect(emails()).toHaveLength(0);

    // Approval replays the stored request on the proposal's SUBJECT: the
    // invite is made and emailed now, its token never handed to the approver.
    const payload = h.gateCalls.at(-1)!.data as Record<string, unknown>;
    expect(payload.inviteEmail).toBe(email);
    const proposalId = randomUUID();
    const exec = proposalExecRegistry.resolve("share/create", "create");
    const out = await exec!.execute({
      proposal: {
        id: proposalId,
        targetType: "share",
        proposalType: "create",
        data: { data: payload },
        subjectUserId: A,
        agentUserId: AG,
        workspaceId: W,
      },
      userId: A,
      input: { proposalId },
      deps: { emitProposalReviewed: vi.fn(), reportProposalOutcome: vi.fn() },
    } as never);
    expect(out).toMatchObject({
      success: true,
      effect: { applied: "verified" },
    });
    expect(JSON.stringify(out)).not.toMatch(/[0-9a-f]{64}/);
    const made = await q(
      `select count(*)::int as n from invites where email=$1 and type='project'`,
      [email]
    );
    expect(made.rows[0]).toEqual({ n: 1 });
    expect(emails()).toHaveLength(1);
  });
});

describe("no email went: the invite still exists and its link works", () => {
  it("a CP that refuses the type → emailSent:false + emailError, token returned once", async () => {
    cp.answers["/internal/invite-email"] = {
      status: 422,
      body: { error: "Unknown invite type: project" },
    };
    const email = "no.mail@example.test";
    const res = await shareDocWith(email);
    if (res.status === "proposed") throw new Error("unreachable");
    expect(res.invite).toMatchObject({
      status: "invited",
      emailSent: false,
    });
    expect(res.invite!.emailError).toMatch(/refused the invite email \(422\)/);
    expect(res.invite!.emailError).toMatch(/Unknown invite type/);
    // Copyable: the token opens the invite.
    expect(
      await invitesAs(null).previewInvite({ token: res.invite!.token! })
    ).toMatchObject({ type: "project", email });
  });

  it("a pod with no Control Plane says so, and keeps the invite", async () => {
    (config.server as { controlPlaneUrl?: string }).controlPlaneUrl = undefined;
    const res = await shareDocWith("no.cp@example.test");
    if (res.status === "proposed") throw new Error("unreachable");
    expect(res.invite).toMatchObject({ status: "invited", emailSent: false });
    expect(res.invite!.emailError).toMatch(/not connected to a Control Plane/);
    expect(cp.calls).toHaveLength(0);
  });

  it("a NEW account made on the invite page (password) is seated as a guest", async () => {
    const email = "fresh.account@example.test";
    const res = await shareDocWith(email);
    if (res.status === "proposed") throw new Error("unreachable");
    h.nextIdentity = randomUUID();
    const app = new OpenAPIHono();
    registerSetupRoutes(app as never);
    const out = await app.request("/setup/accept-invite", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        password: "a-long-password",
        inviteToken: res.invite!.token,
      }),
    });
    expect(out.status).toBe(200);
    expect(await seenEntities(h.nextIdentity)).toEqual(new Set([ED]));
    const seat = await q(
      `select role from project_members where project_id=$1 and user_id=$2`,
      [P, h.nextIdentity]
    );
    expect(seat.rows).toEqual([{ role: "guest" }]);
  });
});

describe("revoking a person", () => {
  it("revoking an open invite kills its link", async () => {
    const email = "revoked.invitee@example.test";
    const res = await shareDocWith(email);
    if (res.status === "proposed") throw new Error("unreachable");
    const token = res.invite!.token!;
    expect(
      await shares(A).removeGuest({
        projectId: P,
        inviteId: res.invite!.inviteId!,
      })
    ).toEqual({ status: "removed", projectId: P, invitesRevoked: 1 });
    expect(await invitesAs(null).previewInvite({ token })).toBeNull();
    // The person signs up later with the same address: the link opens nothing.
    const R = randomUUID();
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      R,
      email,
    ]);
    expect(await codeOf(invitesAs(R).acceptInvite({ token }))).toBe(
      "NOT_FOUND"
    );
    expect(await seenEntities(R)).toEqual(new Set());
  });

  it("a guest cannot revoke anyone; a revoked guest loses the document", async () => {
    expect(
      await codeOf(shares(G).removeGuest({ projectId: P, userId: G }))
    ).toBe("FORBIDDEN");
    expect(
      await shares(A).removeGuest({ projectId: P, userId: G })
    ).toMatchObject({ status: "removed" });
    expect(await seenEntities(G)).toEqual(new Set());
    expect(await codeOf(loadReadableDocument(G, D))).toBe("NOT_FOUND");
  });

  it("unsharing the record kills its open invites", async () => {
    const email = "late.invitee@example.test";
    const res = await shareDocWith(email);
    if (res.status === "proposed") throw new Error("unreachable");
    const out = await shares(A).unshare({
      resourceType: "document",
      resourceId: D,
      anchorProjectId: P,
    });
    expect(out.revokedInvites).toBeGreaterThanOrEqual(1);
    expect(
      await invitesAs(null).previewInvite({ token: res.invite!.token! })
    ).toBeNull();
  });
});
