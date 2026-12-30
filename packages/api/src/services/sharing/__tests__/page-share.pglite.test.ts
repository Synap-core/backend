/**
 * ONE MADE PAGE SHARED WITH ONE PERSON (0588), end to end on PGlite.
 *
 * Driven through the REAL `shares` tRPC router, the REAL page share core, the
 * REAL invite procedures and accept door, the REAL console sign-up route,
 * the REAL `share/create` approval executor, and migrations 0276, 0336 and 0588
 * run after the Drizzle DDL.
 *
 * THE NEGATIVE CONTROL OF THE DESIGN is "the page and nothing else": the same
 * person, for whom `shares.openPage` answers, asks every other document door
 * for the page AND for the document it was made from. All refuse. Those doors
 * are the real ones, on the real read floor.
 *
 * Stood in: the gate (a human is granted; an agent asks the REAL governance
 * decision), the frame read of the PUBLISHER's one declared read (answered from
 * this pod's rows; anybody else's frame read is the real door), the brand, the
 * audit log, Kratos identity creation, the split-brain guard.
 *
 * What this CANNOT see: the Control Plane's answer to the `page` type, a
 * browser drawing the page, HTTP caches, two accepts racing on production
 * Postgres (PGlite has one connection).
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
  audits: [] as unknown[],
  identities: 0,
  nextIdentity: "",
  onIdentity: null as null | (() => Promise<unknown>),
  deletedIdentities: [] as string[],
  owner: "",
  credential: "pod-jwt" as "pod-jwt" | "internal-key" | null,
  frozenBy: [] as Array<{ userId: unknown; op: string }>,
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
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: { append: async () => undefined },
    podCpAuthHeaders: async () =>
      h.credential && {
        via: h.credential,
        headers: { Authorization: "Bearer pod-signed" },
        bearer: "pod-signed",
      },
    recordInviteAcceptance: (invite: unknown, userId: string, conn: unknown) =>
      (actual.recordInviteAcceptance as (...a: unknown[]) => Promise<boolean>)(
        invite,
        userId,
        conn ?? db
      ),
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
      return { granted: false, proposalId: randomUUID() };
    }),
    previewPermissionDecision: vi.fn(),
    proposedMessageFor: vi.fn(() => "proposed"),
  };
});
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async (line: unknown) => {
    h.audits.push(line);
  }),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/auth", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  kratosAdmin: {
    createIdentity: vi.fn(async () => {
      h.identities += 1;
      await h.onIdentity?.();
      return { data: { id: h.nextIdentity } };
    }),
    deleteIdentity: vi.fn(async ({ id }: { id: string }) => {
      h.deletedIdentities.push(id);
      return {};
    }),
  },
}));
vi.mock("../../surfaces/frame-read.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../surfaces/frame-read.js")>();
  return {
    ...actual,
    frameRead: vi.fn(async (ctx: never, input: never) => {
      const c = ctx as { userId: string; workspaceId: string | null };
      const i = input as { op: string; params: Record<string, string> };
      if (c.userId !== h.owner) return actual.frameRead(ctx, input);
      h.frozenBy.push({ userId: c.userId, op: i.op });
      const { rows } = await h.client!.query(
        `select id, title from entities where workspace_id = $1 and properties->>'kind' = $2 order by title`,
        [c.workspaceId, i.params.profileSlug ?? ""]
      );
      return rows;
    }),
  };
});
vi.mock("../../surfaces/surface-context.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveSurfaceContext: vi.fn(async () => ({
    ok: true,
    context: { brand: { id: "b", hash: "h", css: ":root{--x:1}" } },
  })),
}));

import { config } from "@synap-core/core";
import { OpenAPIHono } from "@hono/zod-openapi";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { AccessContext, scopedDb } from "../../../access/index.js";
import { proposals } from "@synap/database/schema";
import { sharesRouter } from "../../../routers/shares.js";
import { documentsRouter } from "../../../routers/documents.js";
import { workspacesRouter } from "../../../routers/workspaces.js";
import { registerSetupRoutes } from "../../../routers/hub-protocol/rest/setup.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";
import { loadReadableDocument } from "../../../utils/document-edit-access.js";
import { documentDeleteRefusal } from "../../document-delete/delete-document.js";
import { mergeProposalRevision } from "../../proposals/proposals-service.js";
import { frameRead } from "../../surfaces/frame-read.js";
import { readPublishedShare } from "../public-read.js";
import { revokePageSharesOf } from "../page-share-rows.js";

const A = randomUUID(); // owns W, the page and its source
const AG = randomUUID(); // an agent acting for A
const AD = randomUUID(); // an admin of W who does not own the page
const ED = randomUUID(); // an editor of W: may write the page, not share it
const G = randomUUID(); // the person invited: an account, no seat
const X = randomUUID(); // another account with no seat
const NOMAIL = randomUUID(); // an account with no email
const W = randomUUID();
const CLOSED = randomUUID(); // a space whose policy lets no guest read
const G_EMAIL = "grace@example.test";

const SRC = randomUUID();
const SRC_TITLE = "Confidential source notes";
const PAGE = randomUUID();
const OTHER_PAGE = randomUUID();
const LOOSE_PAGE = randomUUID(); // no space
const CLOSED_PAGE = randomUUID();
const V1 = randomUUID();
const V_OTHER = randomUUID();
const V_LOOSE = randomUUID();
const V_CLOSED = randomUUID();
const V_SRC = randomUUID();

const html = (text: string) =>
  `<!doctype html><html><body><p>${text}</p><a data-id="${SRC}">x</a></body></html>`;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const count = async (sql: string, params?: unknown[]) =>
  (await q<{ n: number }>(`select count(*)::int as n from ${sql}`, params))
    .rows[0]!.n;

const ctxOf = (userId: string, extra: Record<string, unknown> = {}) =>
  ({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: null,
    ...extra,
  }) as never;
const shares = (userId: string, extra?: Record<string, unknown>) =>
  sharesRouter.createCaller(ctxOf(userId, extra));
const agent = () => shares(A, { agentUserId: AG, keyType: "agent" });
const docs = (userId: string) => documentsRouter.createCaller(ctxOf(userId));
const people = (userId: string | null) =>
  workspacesRouter.createCaller(
    userId ? ctxOf(userId) : ({ db: h.db, authenticated: false } as never)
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

async function sharePage(
  email: string,
  over: Partial<{
    documentId: string;
    versionId: string;
    expiresAt: Date;
  }> = {},
  by = A
) {
  const res = await shares(by).sharePage({
    documentId: PAGE,
    versionId: V1,
    email,
    ...over,
  });
  if (res.status === "proposed") throw new Error("unreachable");
  return res;
}

async function addPerson(email: string | null): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into users (id, email, name, user_type) values ($1,$2,'Pat Person','human')`,
    [id, email]
  );
  return id;
}

/** Share the page with a fresh account and accept: a joined share. */
async function joined(expiresAt?: Date) {
  const email = `p-${randomUUID()}@example.test`;
  const id = await addPerson(email);
  const res = await sharePage(email, expiresAt ? { expiresAt } : {});
  await people(id).acceptInvite({ token: res.person.token! });
  return { id, email, shareId: res.shareId };
}

async function addVersion(n: number, text: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into document_versions (id, document_id, version, content, author, author_id) values ($1,$2,$3,$4,'user',$5)`,
    [id, PAGE, n, html(text), A]
  );
  return id;
}

const cpCalls: Array<{ path: string; body: Record<string, unknown> }> = [];
/** What the Control Plane answers; a test may change it. */
let cpAnswer: (signal?: AbortSignal) => Response | Promise<Response>;

beforeAll(async () => {
  h.owner = A;
  await h.client!.exec(pgliteAllTablesDdl());
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const file of [
    "0276_exposure_substrate.sql",
    "0336_site_collections.sql",
    "0588_person_page_shares.sql",
  ]) {
    await h.client!.exec(
      readFileSync(
        path.resolve(here, "../../../../../database/migrations", file),
        "utf8"
      )
    );
  }
  for (const [id, email, name] of [
    [A, "ada@example.test", "Ada Owner"],
    [AD, "adam@example.test", "Adam Admin"],
    [ED, "ed@example.test", "Ed Itor"],
    [G, G_EMAIL, "Grace"],
    [X, "xavier@example.test", "Xavier"],
    [NOMAIL, null, "Nobody"],
  ]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,$3,'human')`,
      [id, email, name]
    );
  }
  await q(
    `insert into users (id, email, user_type, agent_metadata) values ($1,$2,'agent','{}'::jsonb)`,
    [AG, `${AG}@agents.test`]
  );
  const closed = { read: "denied", create: "denied" };
  const cell = {
    guest: closed,
    link: closed,
    public: { ...closed, fields: [] },
  };
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb),($3,'Closed',$2,$4::jsonb)`,
    [
      W,
      A,
      CLOSED,
      JSON.stringify({
        exposurePolicy: {
          version: 1,
          kinds: { entity: cell, view: cell, project: cell, document: cell },
        },
      }),
    ]
  );
  for (const [ws, user, role] of [
    [W, A, "owner"],
    [CLOSED, A, "owner"],
    [W, AD, "admin"],
    [W, ED, "editor"],
    [W, AG, "editor"],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), ws, user, role]
    );
  }
  for (const [id, ws, title, type, mime, metadata] of [
    [SRC, W, SRC_TITLE, "markdown", "text/markdown", {}],
    [
      PAGE,
      W,
      "Quarterly update",
      "html",
      "text/html",
      {
        madeFrom: { documentId: SRC, revision: 1, look: "page" },
        reads: [{ op: "entities.list", params: { profileSlug: "deal" } }],
      },
    ],
    [OTHER_PAGE, W, "Another page", "html", "text/html", {}],
    [LOOSE_PAGE, null, "Loose page", "html", "text/html", {}],
    [CLOSED_PAGE, CLOSED, "Closed page", "html", "text/html", {}],
  ] as const) {
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, mime_type, metadata, current_version, content_revision) values ($1,$2,$3,$4,$5,$6,$7::jsonb,1,1)`,
      [id, A, ws, title, type, mime, JSON.stringify(metadata)]
    );
  }
  for (const [id, doc, body] of [
    [V1, PAGE, html("first version")],
    [V_OTHER, OTHER_PAGE, html("other")],
    [V_LOOSE, LOOSE_PAGE, html("loose")],
    [V_CLOSED, CLOSED_PAGE, html("closed")],
    [V_SRC, SRC, "# secret source body"],
  ]) {
    await q(
      `insert into document_versions (id, document_id, version, content, author, author_id) values ($1,$2,1,$3,'user',$4)`,
      [id, doc, body, A]
    );
  }
  await q(
    `insert into entities (id, user_id, workspace_id, title, properties) values ($1,$2,$3,'Alpha deal','{"kind":"deal"}'::jsonb)`,
    [randomUUID(), A, W]
  );
}, 180_000);

beforeEach(() => {
  (config.server as { controlPlaneUrl?: string }).controlPlaneUrl =
    "https://cp.test";
  cpCalls.length = 0;
  h.credential = "pod-jwt";
  cpAnswer = () =>
    new Response(JSON.stringify({ sent: true }), { status: 200 });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (url: string, init?: { body?: string; signal?: AbortSignal }) => {
        cpCalls.push({
          path: new URL(url).pathname,
          body: JSON.parse(init?.body ?? "{}"),
        });
        return cpAnswer(init?.signal);
      }
    )
  );
});

describe("one person, one page, from the invite to the page", () => {
  let token = "";
  let shareId = "";

  it("writes ONE frozen row and ONE page invite, and emails it once", async () => {
    const res = await sharePage(` ${G_EMAIL.toUpperCase()} `);
    expect(res).toMatchObject({
      status: "created",
      email: G_EMAIL,
      versionId: V1,
      expiresAt: null,
      frozen: { reads: 1, failed: 0 },
      person: {
        status: "invited",
        emailSent: true,
        emailError: null,
        emailIssue: null,
      },
    });
    token = res.person.token!;
    shareId = res.shareId;
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    const { rows } = await q(
      `select audience, state, resource_id, published_document_version_id as pin, grantee_email, grantee_user_id, token_hash from resource_shares where id=$1`,
      [shareId]
    );
    expect(rows).toEqual([
      {
        audience: "person",
        state: "published",
        resource_id: PAGE,
        pin: V1,
        grantee_email: G_EMAIL,
        grantee_user_id: null,
        token_hash: null,
      },
    ]);
    // The data was read as the sharer, once.
    expect(h.frozenBy).toEqual([{ userId: A, op: "entities.list" }]);
    // The mailer gets who, the title and the link's token: nothing else.
    expect(cpCalls.map((c) => c.path)).toEqual(["/internal/invite-email"]);
    const { backendOrigin: _o, podSubdomain: _s, ...sent } = cpCalls[0]!.body;
    expect(sent).toEqual({
      type: "page",
      email: G_EMAIL,
      inviterName: "Ada Owner",
      role: "guest",
      inviteToken: token,
      clientHint: "auto",
      orchestration: "pod_local",
      resourceTitle: "Quarterly update",
    });
  });

  it("the audit line members read carries neither the address nor the token", () => {
    const lines = JSON.stringify(h.audits);
    expect(lines).toContain(shareId); // non-vacuity: the line was written
    expect(lines).not.toContain(G_EMAIL);
    expect(lines).not.toContain(token);
  });

  it("sharing the same version again changes nothing and emails nobody", async () => {
    const res = await sharePage(G_EMAIL);
    expect(res).toMatchObject({
      status: "exists",
      shareId,
      rowsWritten: 0,
      person: { status: "already_invited", emailSent: false },
    });
    expect(res.person.token).toBeUndefined();
    expect(cpCalls).toEqual([]);
  });

  it("before accepting, the share opens for nobody", async () => {
    expect(await codeOf(shares(G).openPage({ shareId }))).toBe("NOT_FOUND");
  });

  it("the preview names the page and spends nothing", async () => {
    expect(await people(null).previewInvite({ token })).toMatchObject({
      type: "page",
      email: G_EMAIL,
      inviterName: "Ada Owner",
      resourceTitle: "Quarterly update",
      shareId,
    });
    expect(await count(`invites where email=$1`, [G_EMAIL])).toBe(1);
    // Never drawn as "Join this pod" in the recipient's invite inbox.
    expect(await people(G).listMyInvites()).toEqual([]);
  });

  it("the preview names the title that was SENT, not the page's title today", async () => {
    await q(`update documents set title='Layoffs draft' where id=$1`, [PAGE]);
    const preview = await people(null).previewInvite({ token });
    expect(preview).toMatchObject({ resourceTitle: "Quarterly update" });
    expect(JSON.stringify(preview)).not.toContain("Layoffs");
    await q(`update documents set title='Quarterly update' where id=$1`, [
      PAGE,
    ]);
  });

  it("a forwarded invite is refused to another account, and to one with no email", async () => {
    expect(await codeOf(people(X).acceptInvite({ token }))).toBe("FORBIDDEN");
    expect(await codeOf(people(NOMAIL).acceptInvite({ token }))).toBe(
      "FORBIDDEN"
    );
    expect(
      await count(
        `resource_shares where id=$1 and grantee_user_id is not null`,
        [shareId]
      )
    ).toBe(0);
  });

  it("accepting gives the page and NO seat of any kind", async () => {
    expect(await people(G).acceptInvite({ token })).toEqual({
      status: "accepted",
      type: "page",
      shareId,
    });
    for (const table of ["workspace_members", "pod_members", "project_members"])
      expect(await count(`${table} where user_id=$1`, [G]), table).toBe(0);
    // The page's space sees who joined what, on its own log.
    expect(h.audits).toContainEqual(
      expect.objectContaining({
        workspaceId: W,
        data: expect.objectContaining({ op: "page_share_joined", shareId }),
      })
    );
    expect(await codeOf(people(G).acceptInvite({ token }))).toBe("NOT_FOUND");
    expect(await AccessContext.operator({ userId: G }).audience()).toBe(
      "guest"
    );
  });

  it("the person opens the frozen page: its text and its data, and no id", async () => {
    const page = await shares(G).openPage({ shareId });
    expect(page.title).toBe("Quarterly update");
    expect(page.sharedBy).toBe("Ada Owner");
    expect(page.page).toContain("first version");
    expect(page.page).toContain("Alpha deal");
    // The frame policy is in the page: it can reach no network.
    expect(page.page).toContain("Content-Security-Policy");
    const wire = JSON.stringify(page);
    expect(wire).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
    );
    expect(wire).not.toContain(SRC_TITLE);
    expect(wire).not.toContain("@example.test");
    expect(page.copy).toBeNull();
    expect(Object.keys(page).sort()).toEqual([
      "copy",
      "page",
      "sharedAt",
      "sharedBy",
      "title",
    ]);
  });

  it("THE PAGE AND NOTHING ELSE: every other document door refuses, for the page and its source", async () => {
    expect(await codeOf(shares(G).openPage({ shareId }))).toBe("OK");
    for (const documentId of [PAGE, SRC]) {
      const doors: Record<string, Promise<unknown>> = {
        floor: loadReadableDocument(G, documentId),
        get: docs(G).get({ documentId } as never),
        getAt: docs(G).getAt({ documentId }),
        listVersions: docs(G).listVersions({ documentId }),
        history: docs(G).versions.list({ documentId } as never),
        pageSource: docs(G).pageSource({ documentId }),
        preview: docs(G).getVersionPreview({
          documentId,
          versionId: documentId === PAGE ? V1 : V_SRC,
        } as never),
        frameRead: frameRead(ctxOf(G), {
          surface: { kind: "document", id: documentId },
          op: "entities.list",
          params: { profileSlug: "deal" },
          workspaceId: W,
        } as never),
        shareList: shares(G).listPageShares({ documentId }),
      };
      for (const [door, call] of Object.entries(doors))
        expect(
          ["NOT_FOUND", "FORBIDDEN", "FRAME_SURFACE_NOT_FOUND"],
          `${door} ${documentId === PAGE ? "page" : "source"}`
        ).toContain(await codeOf(call));
    }
    // non-vacuity: the owner reads both through the same floor.
    for (const id of [PAGE, SRC])
      expect(await codeOf(loadReadableDocument(A, id))).toBe("OK");
  });

  it("another person's id, an unknown id and an unanswered share are ONE answer", async () => {
    const pending = await sharePage("pending@example.test");
    const misses = await Promise.all([
      errOf(shares(X).openPage({ shareId })),
      errOf(shares(A).openPage({ shareId })), // the owner is not the person
      errOf(shares(G).openPage({ shareId: randomUUID() })),
      errOf(shares(G).openPage({ shareId: pending.shareId })),
    ]);
    expect(misses[0]).toMatchObject({ code: "NOT_FOUND" });
    for (const m of misses) expect(m).toEqual(misses[0]);
  });

  it("no key opens it: an agent's, an app's and a plain key are refused", async () => {
    for (const extra of [
      { agentUserId: AG, keyType: "agent" },
      { keyType: "app_person" },
      { keyType: "user_pat" },
    ])
      expect(await codeOf(shares(G, extra).openPage({ shareId }))).toBe(
        "FORBIDDEN"
      );
  });

  it("the public door never serves the row, whatever token is tried", async () => {
    expect(await readPublishedShare(shareId)).toBeNull();
    // The table itself refuses a token on a person row.
    expect(
      await codeOf(
        q(`update resource_shares set token_hash='h' where id=$1`, [shareId])
      )
    ).toBe("23514");
  });

  it("a page made again, and data that changed, move nothing until it is sent", async () => {
    await q(
      `insert into entities (id, user_id, workspace_id, title, properties) values ($1,$2,$3,'Zulu deal','{"kind":"deal"}'::jsonb)`,
      [randomUUID(), A, W]
    );
    const v2 = await addVersion(2, "second version");
    const before = await shares(G).openPage({ shareId });
    expect(before.page).toContain("first version");
    expect(before.page).not.toContain("Zulu deal");

    const list = await shares(A).listPageShares({ documentId: PAGE });
    expect(list.latestVersion).toMatchObject({ id: v2, number: 2 });
    expect(list.people.find((p) => p.shareId === shareId)).toMatchObject({
      status: "joined",
      email: G_EMAIL,
      name: "Grace",
      versionNumber: 1,
      behind: true,
    });

    expect(
      await shares(A).updatePage({ shareId, versionId: v2 })
    ).toMatchObject({
      status: "updated",
      shareId,
      person: { status: "joined" },
    });
    expect(cpCalls).toEqual([]);
    const after = await shares(G).openPage({ shareId });
    expect(after.page).toContain("second version");
    expect(after.page).toContain("Zulu deal");
  });

  it("a space that stops letting guests read closes the page at once", async () => {
    const { rows } = await q<{ settings: unknown }>(
      `select settings from workspaces where id=$1`,
      [CLOSED]
    );
    await q(`update workspaces set settings=$2::jsonb where id=$1`, [
      W,
      JSON.stringify(rows[0]!.settings),
    ]);
    expect(await codeOf(shares(G).openPage({ shareId }))).toBe("NOT_FOUND");
    await q(`update workspaces set settings='{}'::jsonb where id=$1`, [W]);
    expect(await codeOf(shares(G).openPage({ shareId }))).toBe("OK");
  });

  it("stopping is permanent; sharing again is a NEW share the old id never opens", async () => {
    expect(await codeOf(shares(G).unsharePage({ shareId }))).toBe("NOT_FOUND");
    expect(await shares(AD).unsharePage({ shareId })).toEqual({
      status: "revoked",
      shareId,
    });
    expect(await codeOf(shares(G).openPage({ shareId }))).toBe("NOT_FOUND");
    expect(await shares(A).unsharePage({ shareId })).toMatchObject({
      status: "already_revoked",
    });
    expect(
      await codeOf(
        q(`update resource_shares set revoked_at=null where id=$1`, [shareId])
      )
    ).toBe("23514");
    // Taken back, they are contained as before, never freed.
    expect(await AccessContext.operator({ userId: G }).audience()).toBe(
      "guest"
    );
    const again = await sharePage(G_EMAIL);
    expect(again.shareId).not.toBe(shareId);
    await people(G).acceptInvite({ token: again.person.token! });
    expect(await codeOf(shares(G).openPage({ shareId }))).toBe("NOT_FOUND");
    expect(await codeOf(shares(G).openPage({ shareId: again.shareId }))).toBe(
      "OK"
    );
  });
});

describe("what ends a share", () => {
  it("its date: open before, not found after", async () => {
    const p = await joined(new Date(Date.now() + 60_000));
    expect(await codeOf(shares(p.id).openPage({ shareId: p.shareId }))).toBe(
      "OK"
    );
    await q(
      `update resource_shares set expires_at = now() - interval '1 second' where id=$1`,
      [p.shareId]
    );
    expect(await codeOf(shares(p.id).openPage({ shareId: p.shareId }))).toBe(
      "NOT_FOUND"
    );
    // A new version never brings it back by itself.
    expect(
      await codeOf(shares(A).updatePage({ shareId: p.shareId, versionId: V1 }))
    ).toBe("BAD_REQUEST");
    expect(
      await codeOf(
        sharePage("late@example.test", { expiresAt: new Date(Date.now() - 1) })
      )
    ).toBe("BAD_REQUEST");
  });

  it("the page's deletion; and a live share holds the deletion back, in its own words", async () => {
    const p = await joined();
    const row = {
      id: PAGE,
      title: "Quarterly update",
      workspaceId: W,
      userId: A,
      metadata: {},
      deletedAt: null,
    };
    expect((await documentDeleteRefusal(row))?.message).toMatch(
      /shared with a person by name: stop sharing it first/
    );
    await q(`update documents set deleted_at=now() where id=$1`, [PAGE]);
    expect(await codeOf(shares(p.id).openPage({ shareId: p.shareId }))).toBe(
      "NOT_FOUND"
    );
    await q(`update documents set deleted_at=null where id=$1`, [PAGE]);
    expect(await codeOf(shares(p.id).openPage({ shareId: p.shareId }))).toBe(
      "OK"
    );
  });

  it("stopping kills an unused invite link, for a sign-up too: no account is made", async () => {
    const email = "never.joined@example.test";
    const res = await sharePage(email);
    const token = res.person.token!;
    // The share alone, as if the invite had outlived it.
    await q(
      `update resource_shares set revoked_at=now(), state='draft' where id=$1`,
      [res.shareId]
    );
    expect(await people(null).previewInvite({ token })).toBeNull();
    const id = await addPerson(email);
    expect(await codeOf(people(id).acceptInvite({ token }))).toBe("NOT_FOUND");
    const app = new OpenAPIHono();
    registerSetupRoutes(app as never);
    const before = h.identities;
    const out = await app.request("/setup/accept-invite", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        password: "long-enough",
        inviteToken: token,
      }),
    });
    expect(out.status).toBe(404);
    expect(h.identities).toBe(before);

    const second = await sharePage("second@example.test");
    await shares(A).unsharePage({ shareId: second.shareId });
    expect(await count(`invites where email='second@example.test'`)).toBe(0);
  });

  it("cancelling or declining the invite ends the share it was for", async () => {
    const one = await sharePage("cancelled@example.test");
    await people(A).revokeInvite({ id: one.person.inviteId! });
    const email = "declined@example.test";
    const two = await sharePage(email);
    const id = await addPerson(email);
    await people(id).rejectInvite({ id: two.person.inviteId! });
    expect(
      await count(
        `resource_shares where id in ($1,$2) and revoked_at is not null`,
        [one.shareId, two.shareId]
      )
    ).toBe(2);
    // Nobody but the people who may share the page cancels one.
    const three = await sharePage("kept@example.test");
    for (const who of [ED, X])
      expect(
        await codeOf(people(who).revokeInvite({ id: three.person.inviteId! }))
      ).toBe("FORBIDDEN");
  });
});

describe("a new account", () => {
  it("made on the invite page reads the page and holds no seat", async () => {
    const email = "brand.new@example.test";
    const res = await sharePage(email);
    h.nextIdentity = randomUUID();
    const app = new OpenAPIHono();
    registerSetupRoutes(app as never);
    const out = await app.request("/setup/accept-invite", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        password: "long-enough",
        inviteToken: res.person.token,
      }),
    });
    expect(out.status).toBe(200);
    expect(
      await codeOf(shares(h.nextIdentity).openPage({ shareId: res.shareId }))
    ).toBe("OK");
    for (const table of ["workspace_members", "pod_members", "project_members"])
      expect(
        await count(`${table} where user_id=$1`, [h.nextIdentity]),
        table
      ).toBe(0);
  });

  it("a share that ends while the account is being made leaves NO account", async () => {
    const email = "too.late@example.test";
    const res = await sharePage(email);
    h.nextIdentity = randomUUID();
    // Between the door's own check and the accept.
    h.onIdentity = () => shares(A).unsharePage({ shareId: res.shareId });
    const app = new OpenAPIHono();
    registerSetupRoutes(app as never);
    const out = await app.request("/setup/accept-invite", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        password: "long-enough",
        inviteToken: res.person.token,
      }),
    });
    h.onIdentity = null;
    expect(out.status).toBe(404);
    expect(h.deletedIdentities).toContain(h.nextIdentity);
    expect(await count(`users where id=$1`, [h.nextIdentity])).toBe(0);
  });

  it("a stopped page keeps nothing of what was sent", async () => {
    const p = await joined();
    const kept = async () =>
      (
        await q<{ kept: Record<string, unknown> }>(
          `select published_properties as kept from resource_shares where id=$1`,
          [p.shareId]
        )
      ).rows[0]!.kept;
    expect(Object.keys(await kept()).length).toBeGreaterThan(0);
    await shares(A).unsharePage({ shareId: p.shareId });
    expect(await kept()).toEqual({});
  });

  it("a page stays shared when the person who sent it leaves: its space's admin can stop it", async () => {
    const p = await joined();
    expect(await revokePageSharesOf(A, AD)).toBe(0);
    expect(await codeOf(shares(p.id).openPage({ shareId: p.shareId }))).toBe(
      "OK"
    );
    expect(await codeOf(shares(AD).unsharePage({ shareId: p.shareId }))).toBe(
      "OK"
    );
  });

  it("access that ends takes back every page sent to them, accepted or not", async () => {
    const p = await joined();
    // Another page, sent to the same address and not accepted yet.
    const waiting = await sharePage(p.email, {
      documentId: OTHER_PAGE,
      versionId: V_OTHER,
    });
    const bystander = await joined();
    expect(await revokePageSharesOf(p.id, A)).toBe(2);
    expect(await codeOf(shares(p.id).openPage({ shareId: p.shareId }))).toBe(
      "NOT_FOUND"
    );
    expect(
      await codeOf(people(p.id).acceptInvite({ token: waiting.person.token! }))
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        shares(bystander.id).openPage({ shareId: bystander.shareId })
      )
    ).toBe("OK");
  });

  it("the same account under a new address keeps ONE live share, the newest", async () => {
    const p = await joined();
    const email = `moved-${randomUUID()}@example.test`;
    await q(`update users set email=$2 where id=$1`, [p.id, email]);
    const next = await sharePage(email);
    await people(p.id).acceptInvite({ token: next.person.token! });
    expect(await codeOf(shares(p.id).openPage({ shareId: p.shareId }))).toBe(
      "NOT_FOUND"
    );
    expect(await codeOf(shares(p.id).openPage({ shareId: next.shareId }))).toBe(
      "OK"
    );
  });
});

describe("the invite's email", () => {
  const fresh = () => `mail-${randomUUID()}@example.test`;

  it("carries the end date, and the frozen title when the page was renamed since", async () => {
    const email = fresh();
    const expiresAt = new Date(Date.now() + 3 * 86_400_000);
    await sharePage(email, { expiresAt });
    expect(cpCalls[0]!.body.accessEndsAt).toBe(expiresAt.toISOString());

    // The invite ran out; the same version is shared again after a rename.
    await q(
      `update invites set expires_at = now() - interval '1 day' where email=$1`,
      [email]
    );
    await q(`update documents set title='Renamed in private' where id=$1`, [
      PAGE,
    ]);
    try {
      const again = await sharePage(email, { expiresAt });
      expect(again.person).toMatchObject({ status: "invited" });
    } finally {
      await q(`update documents set title='Quarterly update' where id=$1`, [
        PAGE,
      ]);
    }
    expect(cpCalls).toHaveLength(2);
    expect(cpCalls[1]!.body.resourceTitle).toBe("Quarterly update");
  });

  it.each([
    [
      "refuses the type (an older Control Plane)",
      () =>
        new Response(JSON.stringify({ error: "bad type" }), { status: 400 }),
      /refused the invite email \(400\): bad type/,
    ],
    [
      // What the validator of a Control Plane without the `page` type answers.
      "refuses the type with a validator's error object",
      () =>
        new Response(
          JSON.stringify({
            success: false,
            error: {
              name: "ZodError",
              message: JSON.stringify([
                { code: "invalid_value", path: ["type"], message: "Invalid" },
              ]),
            },
          }),
          { status: 400, statusText: "Bad Request" }
        ),
      /^The Control Plane refused the invite email \(400\): Bad Request$/,
    ],
    [
      "is over its limit",
      () => new Response(JSON.stringify({ error: "limit" }), { status: 429 }),
      /\(429\): limit/,
    ],
    [
      "answers that nothing went",
      () => new Response(JSON.stringify({ sent: false }), { status: 200 }),
      /did not send/,
    ],
    [
      "cannot be reached",
      () => {
        throw new Error("connect ECONNREFUSED");
      },
      /could not be reached/,
    ],
  ])(
    "when the Control Plane %s: shared, not said to be emailed, the link handed over",
    async (_what, answer, why) => {
      cpAnswer = answer;
      const email = fresh();
      const { person } = await sharePage(email);
      expect(cpCalls).toHaveLength(1);
      expect(person).toMatchObject({
        status: "invited",
        emailSent: false,
        emailError: expect.stringMatching(why),
        emailIssue: "not_sent",
      });
      expect(person.token).toMatch(/^[0-9a-f]{64}$/);
      expect(person.emailError).not.toContain(person.token!);
      expect(JSON.stringify(h.audits)).not.toContain(person.token!);
      expect(
        await count(`resource_shares where grantee_email=$1`, [email])
      ).toBe(1);
    }
  );

  it.each([
    [
      "no Control Plane",
      () => {
        (config.server as { controlPlaneUrl?: string }).controlPlaneUrl =
          undefined;
      },
    ],
    [
      "no credential for it",
      () => {
        h.credential = null;
      },
    ],
  ])(
    "a pod with %s says it has nothing to send with, and hands over the link",
    async (_what, setUp) => {
      setUp();
      const { person } = await sharePage(fresh());
      expect(person).toMatchObject({
        status: "invited",
        emailSent: false,
        emailIssue: "no_mailer",
      });
      expect(person.emailError).toBeTruthy();
      expect(person.token).toMatch(/^[0-9a-f]{64}$/);
      expect(cpCalls).toEqual([]);
    }
  );

  it("a pod whose old shared key is refused (401) cannot send; a signed pod's 401 is a refusal", async () => {
    cpAnswer = () =>
      new Response(JSON.stringify({ error: "signed token required" }), {
        status: 401,
      });
    h.credential = "internal-key";
    const old = await sharePage(fresh());
    expect(old.person).toMatchObject({
      emailSent: false,
      emailIssue: "no_mailer",
      emailError: expect.stringMatching(/not enrolled/),
    });
    h.credential = "pod-jwt";
    const signed = await sharePage(fresh());
    expect(signed.person).toMatchObject({ emailIssue: "not_sent" });
  });

  it("no answer in time: the link is handed over, and a late email is never denied", async () => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    const asked: number[] = [];
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) => {
        asked.push(ms);
        return real(20);
      });
    // The pod gives up; the Control Plane goes on and sends.
    let sentLate = false;
    let late: Promise<void> = Promise.resolve();
    cpAnswer = (signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => {
          late = new Promise((done) => setTimeout(done, 20)).then(() => {
            sentLate = true;
          });
          reject(signal.reason);
        });
      });
    try {
      const { person } = await sharePage(fresh());
      expect(sentLate).toBe(false);
      await late;
      expect(sentLate).toBe(true);
      expect(person).toMatchObject({
        emailSent: false,
        emailIssue: "no_answer",
        emailError: expect.stringMatching(/may still arrive/),
      });
      expect(person.emailError).not.toMatch(/not sent|could not be reached/);
      expect(person.token).toMatch(/^[0-9a-f]{64}$/);
      expect(asked).toEqual([10_000]);
    } finally {
      timeout.mockRestore();
    }
  }, 5_000);

  it("a gateway that gave up waiting is the same doubt", async () => {
    cpAnswer = () => new Response("Gateway Time-out", { status: 504 });
    const { person } = await sharePage(fresh());
    expect(person).toMatchObject({
      emailSent: false,
      emailIssue: "no_answer",
    });
  });

  it("a pod that cannot read the sharer's name still shares and hands over the link", async () => {
    const db = h.db as { query: { users: { findFirst: unknown } } };
    const read = vi
      .spyOn(db.query.users as { findFirst: () => unknown }, "findFirst")
      .mockRejectedValue(new Error("connection lost"));
    try {
      const { person } = await sharePage(fresh());
      expect(read).toHaveBeenCalled();
      expect(person).toMatchObject({
        emailSent: false,
        emailIssue: "not_sent",
      });
      expect(person.token).toMatch(/^[0-9a-f]{64}$/);
      expect(cpCalls).toEqual([]);
    } finally {
      read.mockRestore();
    }
  });
});

describe("who may share, and what", () => {
  it("an editor who may write the page cannot bring an outsider in; an admin can", async () => {
    const before = await count(`resource_shares`);
    for (const who of [ED, X])
      expect(await codeOf(sharePage("o@example.test", {}, who))).toBe(
        "FORBIDDEN"
      );
    expect(await count(`resource_shares`)).toBe(before);
    expect((await sharePage("by.admin@example.test", {}, AD)).status).toBe(
      "created"
    );
  });

  it("the list with its addresses is theirs alone", async () => {
    for (const who of [ED, X, G])
      expect(
        await codeOf(shares(who).listPageShares({ documentId: PAGE }))
      ).toBe("FORBIDDEN");
    expect(await codeOf(agent().listPageShares({ documentId: PAGE }))).toBe(
      "FORBIDDEN"
    );
    expect(
      (await shares(AD).listPageShares({ documentId: PAGE })).people.length
    ).toBeGreaterThan(0);
  });

  it("refuses a text document, a page with no space, another page's version, a closed space", async () => {
    const to = "x@example.test";
    expect(
      await errOf(sharePage(to, { documentId: SRC, versionId: V_SRC }))
    ).toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(/Only a page/),
    });
    expect(
      (
        await errOf(
          sharePage(to, { documentId: LOOSE_PAGE, versionId: V_LOOSE })
        )
      )?.message
    ).toMatch(/File this page in a space first/);
    for (const versionId of [V_OTHER, V_SRC, randomUUID()])
      expect((await errOf(sharePage(to, { versionId })))?.message).toMatch(
        /not one of this page's/
      );
    expect(
      await codeOf(
        sharePage(to, { documentId: CLOSED_PAGE, versionId: V_CLOSED })
      )
    ).toBe("FORBIDDEN");
    expect(await count(`resource_shares where grantee_email=$1`, [to])).toBe(0);
  });
});

describe("an agent", () => {
  const approve = async (payload: unknown) => {
    const proposalId = randomUUID();
    return proposalExecRegistry.resolve("share/create", "create")!.execute({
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
  };

  it("only proposes: the review names the person, the version and the data; approval applies it with no token", async () => {
    const email = "agent.pick@example.test";
    const res = await agent().sharePage({
      documentId: PAGE,
      versionId: V1,
      email,
    });
    expect(res.status).toBe("proposed");
    expect(await count(`resource_shares where grantee_email=$1`, [email])).toBe(
      0
    );
    expect(await count(`invites where email=$1`, [email])).toBe(0);
    expect(cpCalls).toEqual([]);
    const payload = h.gateCalls.at(-1)!.data as Record<string, unknown>;
    expect(payload).toMatchObject({
      op: "share_page",
      audience: "person",
      inviteEmail: email,
      pageTitle: "Quarterly update",
      versionId: V1,
      versionNumber: 1,
      pageReads: { undeclared: false },
    });

    const out = await approve(payload);
    expect(out).toMatchObject({
      success: true,
      effect: { applied: "verified" },
    });
    expect(out).toMatchObject({
      invitation: { on: "page", emailSent: true, emailError: null },
    });
    expect(JSON.stringify(out)).not.toMatch(/[0-9a-f]{64}/);
    expect(await count(`resource_shares where grantee_email=$1`, [email])).toBe(
      1
    );
    // Emailed now, in the owner's name, never the agent's.
    expect(cpCalls.map((c) => c.body)).toEqual([
      expect.objectContaining({ email, inviterName: "Ada Owner" }),
    ]);
  });

  it("is approved as it was filed: a revision is refused and changes nothing", async () => {
    const email = "as.filed@example.test";
    await agent().sharePage({ documentId: PAGE, versionId: V1, email });
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data, created_by, subject_user_id, agent_user_id) values ($1,$2,'share',$3,'create','pending',$4::jsonb,$5,$6,$5)`,
      [
        id,
        W,
        PAGE,
        JSON.stringify({
          targetType: "share",
          changeType: "create",
          data: h.gateCalls.at(-1)!.data,
        }),
        AG,
        A,
      ]
    );
    const other = await addVersion(9, "another version");
    expect(
      await codeOf(
        mergeProposalRevision({
          proposalId: id,
          actorId: A,
          actingAgentUserId: AG,
          patch: { kind: "inner", fields: { versionId: other } },
        })
      )
    ).toBe("BAD_REQUEST");
    const { rows } = await q<{ data: { data: unknown } }>(
      `select data from proposals where id=$1`,
      [id]
    );
    await approve(rows[0]!.data.data);
    expect(
      (
        await q(
          `select published_document_version_id as pin from resource_shares where grantee_email=$1`,
          [email]
        )
      ).rows
    ).toEqual([{ pin: V1 }]);
    await q(`delete from document_versions where id=$1`, [other]);
  });

  const READ = { op: "entities.list", params: { profileSlug: "deal" } };
  /** File a share of the page, change the page, then put it back. */
  const changedSince = async (
    set: string,
    params: unknown[],
    then: (payload: unknown, sent: () => Promise<number>) => Promise<void>
  ) => {
    const { rows } = await q<{ title: string; metadata: unknown }>(
      `select title, metadata from documents where id=$1`,
      [PAGE]
    );
    const email = `${randomUUID()}@example.test`;
    await agent().sharePage({ documentId: PAGE, versionId: V1, email });
    const payload = h.gateCalls.at(-1)!.data;
    try {
      await q(`update documents set ${set} where id=$1`, [PAGE, ...params]);
      await then(payload, () =>
        count(`resource_shares where grantee_email=$1`, [email])
      );
    } finally {
      await q(
        `update documents set title=$2, metadata=$3::jsonb, workspace_id=$4 where id=$1`,
        [PAGE, rows[0]!.title, JSON.stringify(rows[0]!.metadata), W]
      );
    }
  };

  it("approval refuses a page renamed since", async () => {
    await changedSince(`title=$2`, ["Salaries"], async (payload, sent) => {
      expect(await errOf(approve(payload))).toMatchObject({
        code: "CONFLICT",
        message: expect.stringMatching(/changed since.*ask to share it again/),
      });
      expect(await sent()).toBe(0);
    });
  });

  it.each([
    ["one more", [READ, { op: "lifecycle.board" }]],
    ["none left", []],
    ["another read", [{ op: "lifecycle.board" }]],
    [
      "the same read of another kind",
      [{ op: "entities.list", params: { profileSlug: "salary" } }],
    ],
    ["any kind", [{ op: "entities.list", params: { profileSlug: "*" } }]],
    ["no longer declared", null],
  ])(
    "approval refuses a page whose declared reads changed since: %s",
    async (_what, reads) => {
      await changedSince(
        `metadata=$2::jsonb`,
        [JSON.stringify(reads ? { reads } : {})],
        async (payload, sent) => {
          expect(await errOf(approve(payload))).toMatchObject({
            code: "CONFLICT",
            message: expect.stringMatching(/changed since/),
          });
          expect(await sent()).toBe(0);
        }
      );
    }
  );

  it("approval refuses a page moved to another space since: its reads run there", async () => {
    // As open as the first, and A's too: only the move can refuse.
    const space = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) select $1, 'Elsewhere', owner_id, settings from workspaces where id=$2`,
      [space, W]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), space, A]
    );
    await changedSince(`workspace_id=$2`, [space], async (payload, sent) => {
      expect(await errOf(approve(payload))).toMatchObject({
        code: "CONFLICT",
        message: expect.stringMatching(/changed since/),
      });
      expect(await sent()).toBe(0);
    });
  });

  it("anything else the page keeps is no change: it is sent", async () => {
    await changedSince(
      `metadata = metadata || '{"note":"seen"}'::jsonb, updated_at = now()`,
      [],
      async (payload, sent) => {
        expect(await approve(payload)).toMatchObject({ success: true });
        expect(await sent()).toBe(1);
      }
    );
  });

  it("a request that kept no trace of the page is refused, and says to ask again", async () => {
    await changedSince(`updated_at = now()`, [], async (payload, sent) => {
      const { pageFingerprint: _gone, ...rest } = payload as Record<
        string,
        unknown
      >;
      expect(await errOf(approve(rest))).toMatchObject({
        code: "PRECONDITION_FAILED",
        message: expect.stringMatching(/ask to share the page again/),
      });
      expect(await sent()).toBe(0);
    });
  });

  it("the approver is told when the invitation's email did not go", async () => {
    const email = "agent.nomail@example.test";
    await agent().sharePage({ documentId: PAGE, versionId: V1, email });
    const payload = h.gateCalls.at(-1)!.data;
    cpAnswer = () =>
      new Response(JSON.stringify({ sent: false }), { status: 200 });
    expect(await approve(payload)).toMatchObject({
      success: true,
      invitation: {
        emailSent: false,
        emailError: expect.stringMatching(/did not send/),
        emailIssue: "not_sent",
      },
    });
    // Approved again with the invite still open: no email was due, none claimed.
    expect(await approve(payload)).not.toHaveProperty("invitation");
  });

  it("the request names the address, so it is read by who it is for, not by the space", async () => {
    const email = "private.address@example.test";
    await agent().sharePage({ documentId: PAGE, versionId: V1, email });
    const filed = h.gateCalls.at(-1)! as {
      workspaceId: string;
      proposalWorkspaceId?: string | null;
      data: unknown;
    };
    // Judged by the page's space all the same.
    expect(filed.workspaceId).toBe(W);
    const seenBy = async (workspaceId: string | null, userId: string) => {
      const id = randomUUID();
      await q(
        `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data, created_by, subject_user_id, agent_user_id, created_at, updated_at) values ($1,$2,'share',$3,'create','pending',$4::jsonb,$5,$6,$5,now(),now())`,
        [id, workspaceId, PAGE, JSON.stringify(filed.data), AG, A]
      );
      const rows = await scopedDb(AccessContext.operator({ userId })).findMany<{
        id: string;
      }>(proposals);
      return rows.some((r) => r.id === id);
    };
    const place =
      filed.proposalWorkspaceId === undefined
        ? filed.workspaceId
        : filed.proposalWorkspaceId;
    expect(await seenBy(place, A)).toBe(true);
    expect(await seenBy(place, ED)).toBe(false);
    // Non-vacuity: filed in the space, its editor does read it.
    expect(await seenBy(W, ED)).toBe(true);
  });

  it("an update approved after the person stopped sharing shares nothing again", async () => {
    const p = await joined();
    const v = await addVersion(3, "third version");
    expect(
      (await agent().updatePage({ shareId: p.shareId, versionId: v })).status
    ).toBe("proposed");
    const payload = h.gateCalls.at(-1)!.data;
    await shares(A).unsharePage({ shareId: p.shareId });
    expect(await codeOf(approve(payload))).toBe("NOT_FOUND");
    expect(
      await count(
        `resource_shares where grantee_email=$1 and revoked_at is null`,
        [p.email]
      )
    ).toBe(0);
  });

  it("a stored request with an unknown shape is refused, never read as another share", async () => {
    expect(
      await codeOf(
        approve({
          audience: "person",
          resourceType: "document",
          resourceId: PAGE,
          anchorProjectId: randomUUID(),
        })
      )
    ).toBe("PRECONDITION_FAILED");
  });
});
