/**
 * A VIEW SHARED WITH ONE PERSON (0601), end to end on PGlite: live for the
 * team, a frozen copy for anybody else.
 *
 * Driven through the REAL `shares` router, the REAL `views.execute` on the real
 * read floor, the REAL invite and accept procedures, the REAL `share/create`
 * approval executor and migrations 0276, 0336, 0588 and 0601.
 *
 * Stood in: the gate (a person is granted, an agent proposes), the audit log,
 * the mailer's network, the brand, the split-brain guard.
 *
 * What this CANNOT see: a browser drawing the copy, the app's own table (its
 * column rule is mirrored in `shownColumns`, not imported), real Postgres
 * locking.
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
    eventRepository: {
      append: async () => undefined,
      emitCompleted: async () => undefined,
    },
    podCpAuthHeaders: async () => ({
      via: "pod-jwt",
      headers: { Authorization: "Bearer pod-signed" },
      bearer: "pod-signed",
    }),
    recordInviteAcceptance: (invite: unknown, userId: string, conn: unknown) =>
      (actual.recordInviteAcceptance as (...a: unknown[]) => Promise<boolean>)(
        invite,
        userId,
        conn ?? db
      ),
  };
});
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async (opts: Record<string, unknown>) => {
    h.gateCalls.push(opts);
    return opts.agentUserId
      ? { granted: false, proposalId: randomUUID() }
      : { granted: true };
  }),
  previewPermissionDecision: vi.fn(),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async (line: unknown) => {
    h.audits.push(line);
  }),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => 0,
}));
vi.mock("../../surfaces/surface-context.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveSurfaceContext: vi.fn(async () => ({
    ok: true,
    context: { brand: { id: "b", hash: "h", css: ":root{--x:1}" } },
  })),
}));

import { config } from "@synap-core/core";
import { runWithCallingKey } from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { AccessContext, scopedDb } from "../../../access/index.js";
import { resourceShares } from "@synap/database/schema";
import { sharesRouter } from "../../../routers/shares.js";
import { viewsRouter } from "../../../routers/views.js";
import { workspacesRouter } from "../../../routers/workspaces.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";
import { cellOf, drawFrozenView, shownColumns } from "../view-freeze.js";

const A = randomUUID(); // owns W and the views
const AG = randomUUID(); // an agent acting for A
const ED = randomUUID(); // an editor of W who owns one view of it
const VW = randomUUID(); // a viewer of W
const FAR = randomUUID(); // on the pod, not in W
const OUT = randomUUID(); // an account that takes part in nothing
const W = randomUUID();
const CLOSED = randomUUID(); // lets no view out
const KIND = randomUUID();
const KEY = randomUUID();
const TARGET = randomUUID(); // a record another record points at

const TABLE = randomUUID();
const LIST = randomUUID();
const BOARD = randomUUID();
const LOOSE = randomUUID(); // A's, in no space
const ED_VIEW = randomUUID();
const CLOSED_VIEW = randomUUID();

const mail = (id: string) => `${id}@example.test`;
const KEPT = ["title", "stage", "budget", "due"];

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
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
const views = (userId: string) => viewsRouter.createCaller(ctxOf(userId));
const people = (userId: string) => workspacesRouter.createCaller(ctxOf(userId));

async function errOf(p: Promise<unknown>) {
  try {
    await p;
    return { code: "OK", message: "" };
  } catch (err) {
    const e = err as { code?: string; message?: string };
    return { code: e.code ?? String(err), message: e.message ?? "" };
  }
}
const codeOf = async (p: Promise<unknown>) => (await errOf(p)).code;

async function insertView(
  id: string,
  owner: string,
  ws: string | null,
  type: string,
  cfg: unknown,
  query: unknown = {}
) {
  await q(
    `insert into views (id, workspace_id, user_id, name, type, category, scope_profile_ids, query, config, metadata)
     values ($1,$2,$3,$4,$5,'structured',$6::uuid[],$7::jsonb,$8::jsonb,'{}'::jsonb)`,
    [
      id,
      ws,
      owner,
      "Open deals",
      type,
      `{${KIND}}`,
      JSON.stringify(query),
      JSON.stringify(cfg),
    ]
  );
}

async function insertDeal(
  title: string,
  ws: string | null,
  properties: Record<string, unknown>,
  owner = A
) {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, title, properties) values ($1,$2,$3,$4,$5,$6::jsonb)`,
    [id, owner, ws, KIND, title, JSON.stringify(properties)]
  );
  return id;
}

/** Send the table to a fresh account and accept it. */
async function joined() {
  const id = randomUUID();
  await q(
    `insert into users (id, email, name, user_type) values ($1,$2,'Pat Person','human')`,
    [id, mail(id)]
  );
  const res = await shares(A).shareViewCopy({
    viewId: TABLE,
    email: mail(id),
    columns: KEPT,
  });
  if (res.status === "proposed") throw new Error("unreachable");
  await people(id).acceptInvite({ token: res.person.token! });
  return { id, shareId: res.shareId };
}

const TABLE_CONFIG = {
  columns: [
    "title",
    { id: "stage", field: "properties.stage" },
    { id: "budget", field: "budget", title: "Budget (k€)" },
    { id: "due", field: "due" },
    { id: "company", field: "company" },
    { id: "apiToken", field: "apiToken" },
    { id: "salary", field: "salary", visible: false },
    { id: "ghost", field: "ghost" },
  ],
};

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const file of [
    "0276_exposure_substrate.sql",
    "0336_site_collections.sql",
    "0588_person_page_shares.sql",
    "0601_view_copy_shares.sql",
  ]) {
    await h.client!.exec(
      readFileSync(
        path.resolve(here, "../../../../../database/migrations", file),
        "utf8"
      )
    );
  }
  for (const [id, name, type] of [
    [A, "Ada Owner", "human"],
    [ED, "Ed Itor", "human"],
    [VW, "Vera Viewer", "human"],
    [FAR, "Fay Faraway", "human"],
    [OUT, "Otto Outside", "human"],
    [AG, "Agent", "agent"],
  ]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,$3,$4)`,
      [id, mail(id!), name, type]
    );
  }
  await q(`insert into pod_members (id, user_id, pod_role) values ($1,$2,$3)`, [
    randomUUID(),
    FAR,
    "member",
  ]);
  const closed = { read: "denied", create: "denied" };
  const cell = {
    guest: closed,
    link: closed,
    public: { ...closed, fields: [] },
  };
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Sales',$2,'{}'::jsonb),($3,'Closed',$2,$4::jsonb)`,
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
    [W, ED, "editor"],
    [W, VW, "viewer"],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), ws, user, role]
    );
  }
  await q(
    `insert into api_keys (id, user_id, key_name, key_prefix, key_hash, key_type, is_active, usage_count) values ($1,$2,'k','p',$3,'agent',true,0)`,
    [KEY, A, randomUUID()]
  );
  await q(
    `insert into grants (id, api_key_id, permissions) values ($1,$2,$3)`,
    [randomUUID(), KEY, ["*"]]
  );

  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, is_active) values ($1,'deal','Deal','kind','system',true)`,
    [KIND]
  );
  for (const [slug, valueType, constraints] of [
    ["stage", "string", { enum: ["in_talks", "won"] }],
    ["budget", "number", {}],
    ["due", "date", {}],
    ["company", "entity_id", {}],
    ["apiToken", "secret", {}],
    ["salary", "number", {}],
  ] as const) {
    const def = randomUUID();
    await q(
      `insert into property_defs (id, slug, value_type, constraints, ui_hints) values ($1,$2,$3,$4::jsonb,'{}'::jsonb)`,
      [def, slug, valueType, JSON.stringify(constraints)]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id) values ($1,$2)`,
      [KIND, def]
    );
  }
  await insertDeal("Alpha <script>alert(1)</script>", W, {
    stage: "in_talks",
    budget: 1200,
    due: "2025-03-05",
    company: TARGET,
    apiToken: "sk-live-secret",
    salary: 98765,
    ghost: "undeclared value",
    note: `never shown ${TARGET}`,
  });
  // A's own, in no space: A sees it in the view, nobody else does.
  await insertDeal("Private deal", null, { stage: "won", budget: 5 });

  await insertView(TABLE, A, W, "table", TABLE_CONFIG);
  await insertView(LIST, A, W, "list", { cardFields: ["properties.stage"] });
  await insertView(BOARD, A, W, "kanban", {});
  await insertView(LOOSE, A, null, "table", TABLE_CONFIG);
  await insertView(ED_VIEW, ED, W, "table", TABLE_CONFIG);
  await insertView(CLOSED_VIEW, A, CLOSED, "table", TABLE_CONFIG);
}, 180_000);

const cpCalls: Array<Record<string, unknown>> = [];
beforeEach(() => {
  (config.server as { controlPlaneUrl?: string }).controlPlaneUrl =
    "https://cp.test";
  cpCalls.length = 0;
  h.gateCalls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: { body?: string }) => {
      cpCalls.push(JSON.parse(init?.body ?? "{}"));
      return new Response(JSON.stringify({ sent: true }), { status: 200 });
    })
  );
});

describe("what sharing with an address does, said before it is done", () => {
  it("an address nobody here has gets a copy, with its rows and columns named", async () => {
    expect(
      await shares(A).viewPerson({ viewId: TABLE, email: "ana@x.test" })
    ).toEqual({
      mode: "copy",
      here: false,
      copy: {
        rows: 2,
        more: false,
        columns: [
          { key: "title", label: "Title", core: "title" },
          { key: "stage", label: "Stage", core: null },
          { key: "budget", label: "Budget (k€)", core: null },
          { key: "due", label: "Due", core: null },
        ],
        leftOut: ["Company", "API token", "Ghost"],
      },
    });
  });

  it("an account that takes part in nothing reads exactly like an unknown address", async () => {
    const known = await shares(A).viewPerson({
      viewId: TABLE,
      email: mail(OUT),
    });
    const unknown = await shares(A).viewPerson({
      viewId: TABLE,
      email: "nobody@x.test",
    });
    expect(known).toEqual(unknown);
  });

  it("a member who can open it sees it live, with how many of the sharer's rows", async () => {
    expect(
      await shares(A).viewPerson({
        viewId: TABLE,
        email: mail(VW).toUpperCase(),
      })
    ).toEqual({
      mode: "live",
      rows: { seen: 1, of: 2, more: false },
    });
  });

  it("says nothing of a person but that they are here", async () => {
    for (const [viewId, who] of [
      [TABLE, VW],
      [TABLE, FAR],
      [LOOSE, FAR],
    ] as const) {
      const said = JSON.stringify(
        await shares(A).viewPerson({ viewId, email: mail(who) })
      );
      expect(said).toContain("mode");
      expect(said).not.toMatch(/Vera|Fay|@example/);
    }
  });

  it("is asked a bounded number of times, and sending counts too", async () => {
    // A person of their own: the count is kept for the life of the process.
    const id = randomUUID();
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      mail(id),
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'admin')`,
      [randomUUID(), W, id]
    );
    const ask = () =>
      codeOf(shares(id).viewPerson({ viewId: TABLE, email: mail(id) }));
    const answers: string[] = [];
    for (let i = 0; i < 61; i++) answers.push(await ask());
    expect(answers.slice(0, 60).every((a) => a === "OK")).toBe(true);
    expect(answers[60]).toBe("TOO_MANY_REQUESTS");
    expect(
      await codeOf(
        shares(id).shareViewCopy({
          viewId: TABLE,
          email: "z@x.test",
          columns: KEPT,
        })
      )
    ).toBe("TOO_MANY_REQUESTS");
  });

  it("is never said to a guest, even about a view of their own", async () => {
    const id = randomUUID();
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      mail(id),
    ]);
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,'guest')`,
      [randomUUID(), randomUUID(), id]
    );
    const own = randomUUID();
    await insertView(own, id, null, "table", TABLE_CONFIG);
    expect(
      await codeOf(shares(id).viewPerson({ viewId: own, email: mail(FAR) }))
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(
        shares(id).shareViewCopy({
          viewId: own,
          email: mail(FAR),
          columns: KEPT,
        })
      )
    ).toBe("FORBIDDEN");
  });

  it("a view that can't be copied is still live for the team", async () => {
    expect(
      await shares(A).viewPerson({ viewId: BOARD, email: mail(VW) })
    ).toMatchObject({ mode: "live" });
    expect(
      await shares(A).viewPerson({ viewId: BOARD, email: "ana@x.test" })
    ).toEqual({ mode: "no_copy", here: false, why: "type" });
  });

  it("somebody on the pod who can't open it: the space's owner may add them", async () => {
    expect(
      await shares(A).viewPerson({ viewId: TABLE, email: mail(FAR) })
    ).toMatchObject({
      mode: "live_blocked",
      copy: { rows: 2, more: false },
      space: { id: W, name: "Sales" },
      add: { userId: FAR },
      admins: [],
    });
  });

  it("an editor sharing their own view is told who can add them instead", async () => {
    expect(
      await shares(ED).viewPerson({ viewId: ED_VIEW, email: mail(FAR) })
    ).toMatchObject({
      mode: "live_blocked",
      copy: { rows: 1, more: false },
      space: { id: W, name: "Sales" },
      add: null,
      admins: ["Ada Owner"],
    });
  });

  it("a view in no space can't be live for anybody else, so a member gets a copy", async () => {
    expect(
      await shares(A).viewPerson({ viewId: LOOSE, email: mail(FAR) })
    ).toMatchObject({ mode: "copy", here: true });
  });

  it("your own address, and a space that lets no view out, are said plainly", async () => {
    expect(
      await shares(A).viewPerson({ viewId: TABLE, email: mail(A) })
    ).toEqual({ mode: "self" });
    expect(
      await shares(A).viewPerson({ viewId: CLOSED_VIEW, email: "ana@x.test" })
    ).toEqual({ mode: "no_copy", here: false, why: "policy" });
  });

  it("only the people who may share the view may ask, signed in", async () => {
    const ask = { viewId: TABLE, email: mail(FAR) };
    expect(await codeOf(shares(ED).viewPerson(ask))).toBe("FORBIDDEN");
    expect(await codeOf(shares(VW).viewPerson(ask))).toBe("FORBIDDEN");
    expect(await codeOf(shares(FAR).viewPerson(ask))).toBe("FORBIDDEN");
    expect(
      await codeOf(shares(FAR).viewPerson({ ...ask, viewId: LOOSE }))
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        shares(A, { agentUserId: AG, keyType: "agent" }).viewPerson(ask)
      )
    ).toBe("FORBIDDEN");
  });

  it("a filter the pod can't read refuses the copy: it would show more rows", async () => {
    const id = randomUUID();
    await insertView(id, A, W, "table", TABLE_CONFIG, {
      filters: [{ field: "stage", operator: "no-such-operator", value: "won" }],
    });
    expect(
      await shares(A).viewPerson({ viewId: id, email: "ana@x.test" })
    ).toEqual({ mode: "no_copy", here: false, why: "filter" });
  });
});

describe("the copy", () => {
  it("holds the visible cells and nothing else of a record", async () => {
    const email = "ana@x.test";
    const res = await shares(A).shareViewCopy({
      viewId: TABLE,
      email: ` ${email.toUpperCase()} `,
      columns: KEPT,
    });
    expect(res).toMatchObject({
      status: "created",
      email,
      copy: { rows: 2 },
      person: { status: "invited", emailSent: true },
    });
    const { rows } = await q<{ kept: Record<string, unknown>; ws: unknown }>(
      `select published_properties as kept, workspace_id as ws from resource_shares where grantee_email=$1`,
      [email]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.ws).toBeNull();
    const kept = JSON.stringify(rows[0]!.kept);
    expect(kept).toContain("In talks"); // non-vacuity: the cells are there
    expect(kept).toContain("1200");
    for (const secret of [
      "sk-live-secret",
      "98765",
      "undeclared value",
      "never shown",
      TARGET,
      TABLE,
      W,
    ])
      expect(kept, secret).not.toContain(secret);
    // The mailer is told the view's name, never its rows.
    expect(cpCalls).toHaveLength(1);
    expect(cpCalls[0]).toMatchObject({
      type: "page",
      email,
      resourceTitle: "Open deals",
    });
    expect(JSON.stringify(cpCalls)).not.toContain("Private deal");
  });

  it("is the smaller choice for somebody here who can't open the view: no seat comes with it", async () => {
    const id = randomUUID();
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      mail(id),
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), id]
    );
    const res = await shares(A).shareViewCopy({
      viewId: TABLE,
      email: mail(id),
      columns: KEPT,
    });
    if (res.status === "proposed") throw new Error("unreachable");
    await people(id).acceptInvite({ token: res.person.token! });
    expect((await shares(id).openPage({ shareId: res.shareId })).copy).toEqual({
      rows: 2,
      more: false,
    });
    expect(await codeOf(views(id).execute({ id: TABLE }))).toBe("FORBIDDEN");
  });

  it("holds the rows of the moment it is sent, and says how many", async () => {
    const said = await shares(A).viewPerson({
      viewId: TABLE,
      email: "now@x.test",
    });
    expect(said).toMatchObject({ copy: { rows: 2 } });
    const added = await insertDeal("Just in time", W, { stage: "won" });
    expect(
      await shares(A).shareViewCopy({
        viewId: TABLE,
        email: "now@x.test",
        columns: KEPT,
      })
    ).toMatchObject({ copy: { rows: 3 } });
    await q(`delete from entities where id=$1`, [added]);
  });

  it("is refused to somebody who can open the view: they have it live", async () => {
    const res = await errOf(
      shares(A).shareViewCopy({
        viewId: TABLE,
        email: mail(VW),
        columns: KEPT,
      })
    );
    expect(res.code).toBe("BAD_REQUEST");
    expect(res.message).toContain("live view");
  });

  it("never carries a column the sharer was not shown", async () => {
    const email = "unseen@x.test";
    expect(
      await codeOf(
        shares(A).shareViewCopy({
          viewId: TABLE,
          email,
          columns: ["title", "stage"],
        })
      )
    ).toBe("CONFLICT");
    const { rows } = await q(
      `select id from resource_shares where grantee_email=$1`,
      [email]
    );
    expect(rows).toEqual([]);
  });

  it("is refused to those who may not share, and by a space that lets no view out", async () => {
    const send = (by: string, viewId: string) =>
      codeOf(
        shares(by).shareViewCopy({ viewId, email: "b@x.test", columns: KEPT })
      );
    expect(await send(ED, TABLE)).toBe("FORBIDDEN");
    expect(await send(VW, TABLE)).toBe("FORBIDDEN");
    expect(await send(FAR, LOOSE)).toBe("NOT_FOUND");
    expect(await send(A, CLOSED_VIEW)).toBe("FORBIDDEN");
    expect(await send(A, BOARD)).toBe("PRECONDITION_FAILED");
  });

  it("opens for the person who joined, drawn as text, and for nobody else", async () => {
    const { id, shareId } = await joined();
    const page = await shares(id).openPage({ shareId, locale: "fr" });
    expect(page).toMatchObject({
      title: "Open deals",
      sharedBy: "Ada Owner",
      copy: { rows: 2, more: false },
    });
    expect(page.page).toContain("<table>");
    expect(page.page).toContain(">Titre<");
    expect(page.page).toContain("5 mars 2025");
    expect(page.page).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(page.page).not.toContain("<script>alert(1)");
    expect(page.page).not.toMatch(/<a\b/);

    expect(await codeOf(shares(OUT).openPage({ shareId }))).toBe("NOT_FOUND");
    expect(await codeOf(shares(A).openPage({ shareId }))).toBe("NOT_FOUND");
    // The copy, and nothing of the view.
    expect(await codeOf(views(id).execute({ id: TABLE }))).toBe("FORBIDDEN");
    for (const table of ["workspace_members", "pod_members", "project_members"])
      expect(
        (await q(`select 1 from ${table} where user_id=$1`, [id])).rows,
        table
      ).toEqual([]);
  });

  it("does not move when the view does, until it is sent again", async () => {
    const { id, shareId } = await joined();
    const added = await insertDeal("Late deal", W, { stage: "won" });
    const open = async () => (await shares(id).openPage({ shareId })).page;
    expect(await open()).not.toContain("Late deal");
    cpCalls.length = 0;
    const res = await shares(A).shareViewCopy({
      viewId: TABLE,
      email: mail(id),
      columns: KEPT,
    });
    expect(cpCalls).toEqual([]); // they joined: no second invitation
    expect(res).toMatchObject({
      status: "updated",
      shareId,
      person: { status: "joined" },
    });
    expect(await open()).toContain("Late deal");
    await q(`delete from entities where id=$1`, [added]);
  });

  it("stops for good; a page's own door never touches it", async () => {
    const { id, shareId } = await joined();
    // `updatePage` pins a page's version: a view's copy has none.
    expect(
      await codeOf(shares(A).updatePage({ shareId, versionId: randomUUID() }))
    ).toBe("NOT_FOUND");
    expect(await shares(A).unsharePage({ shareId })).toEqual({
      status: "revoked",
      shareId,
    });
    expect(await codeOf(shares(id).openPage({ shareId }))).toBe("NOT_FOUND");
  });

  it("a person it was sent to can't manage it, nor can an editor of the space", async () => {
    const { id, shareId } = await joined();
    expect(await codeOf(shares(id).unsharePage({ shareId }))).toBe("NOT_FOUND");
    expect(await codeOf(shares(ED).unsharePage({ shareId }))).toBe("NOT_FOUND");
  });

  it("ends when the view is deleted, or its space stops letting views out", async () => {
    const view = randomUUID();
    await insertView(view, A, W, "table", TABLE_CONFIG);
    const send = async () => {
      const id = randomUUID();
      await q(
        `insert into users (id, email, user_type) values ($1,$2,'human')`,
        [id, mail(id)]
      );
      const res = await shares(A).shareViewCopy({
        viewId: view,
        email: mail(id),
        columns: KEPT,
      });
      if (res.status === "proposed") throw new Error("unreachable");
      await people(id).acceptInvite({ token: res.person.token! });
      return { id, shareId: res.shareId };
    };
    const { id, shareId } = await send();
    const open = () => codeOf(shares(id).openPage({ shareId }));
    expect(await open()).toBe("OK");
    await q(`update views set workspace_id=$2 where id=$1`, [view, CLOSED]);
    expect(await open()).toBe("NOT_FOUND");
    await q(`update views set workspace_id=$2 where id=$1`, [view, W]);
    expect(await open()).toBe("OK");
    await views(A).delete({ id: view });
    expect(await open()).toBe("NOT_FOUND");
    const { rows } = await q<{ revoked: boolean }>(
      `select revoked_at is not null as revoked from resource_shares where id=$1`,
      [shareId]
    );
    expect(rows).toEqual([{ revoked: true }]);
  });

  it("its rows are not readable by the space's other members", async () => {
    await joined();
    const read = async (userId: string) =>
      (
        await scopedDb(AccessContext.operator({ userId })).findMany<{
          resourceType: string;
        }>(resourceShares, {})
      ).filter((r) => r.resourceType === "view").length;
    expect(await read(A)).toBeGreaterThan(0);
    expect(await read(ED)).toBe(0);
  });
});

describe("who holds a copy", () => {
  it("is listed for the people who may share the view, and nobody else", async () => {
    const { id, shareId } = await joined();
    const list = await shares(A).listViewCopies({ viewId: TABLE });
    expect(list.people.find((p) => p.shareId === shareId)).toMatchObject({
      email: mail(id),
      name: "Pat Person",
      status: "joined",
    });
    expect(list.people.find((p) => p.email === "ana@x.test")?.status).toBe(
      "invited"
    );
    expect(await codeOf(shares(ED).listViewCopies({ viewId: TABLE }))).toBe(
      "FORBIDDEN"
    );
    expect(await codeOf(shares(id).listViewCopies({ viewId: TABLE }))).toBe(
      "FORBIDDEN"
    );
  });
});

describe("an agent", () => {
  const agent = () => shares(A, { agentUserId: AG, keyType: "agent" });
  const approve = (data: unknown) =>
    proposalExecRegistry.resolve("share/create", "create")!.execute({
      proposal: {
        id: randomUUID(),
        targetType: "share",
        proposalType: "create",
        data: { data },
        subjectUserId: A,
        agentUserId: AG,
        apiKeyId: KEY,
        workspaceId: null,
      },
      userId: A,
      input: { proposalId: randomUUID() },
      deps: { emitProposalReviewed: vi.fn(), reportProposalOutcome: vi.fn() },
    } as never);

  it("only proposes, naming what goes; approval sends it and hands out no token", async () => {
    const email = "agent.pick@x.test";
    const res = await runWithCallingKey(KEY, () =>
      agent().shareViewCopy({ viewId: TABLE, email, columns: KEPT })
    );
    expect(res.status).toBe("proposed");
    const filed = h.gateCalls[0]!;
    expect(filed).toMatchObject({
      proposalWorkspaceId: null,
      subjectType: "share",
      action: "create",
    });
    expect(filed.data).toMatchObject({
      op: "share_view",
      viewName: "Open deals",
      inviteEmail: email,
      copy: {
        rows: 2,
        columns: ["Title", "Stage", "Budget (k€)", "Due"],
        leftOut: ["Company", "API token", "Ghost"],
      },
    });
    const count = async () =>
      (
        await q(`select id from resource_shares where grantee_email=$1`, [
          email,
        ])
      ).rows.length;
    expect(await count()).toBe(0);
    const applied = await approve(filed.data);
    expect(applied).toMatchObject({
      success: true,
      invitation: { on: "page", emailSent: true },
    });
    expect(JSON.stringify(applied)).not.toMatch(/[0-9a-f]{64}/);
    expect(await count()).toBe(1);
  });

  it("approval refuses a column added since the review", async () => {
    expect(
      await codeOf(
        Promise.resolve(
          approve({
            op: "share_view",
            audience: "person",
            resourceType: "view",
            resourceId: TABLE,
            inviteEmail: "late@x.test",
            columns: ["title"],
          })
        )
      )
    ).not.toBe("OK");
    expect(
      (
        await q(
          `select id from resource_shares where grantee_email='late@x.test'`
        )
      ).rows
    ).toEqual([]);
  });

  it("is not told who is here: its request is filed the same for a member", async () => {
    const res = await runWithCallingKey(KEY, () =>
      agent().shareViewCopy({ viewId: TABLE, email: mail(VW), columns: KEPT })
    );
    expect(res.status).toBe("proposed");
    expect(JSON.stringify(res)).not.toMatch(/live|here/);
  });

  it("whose key can't be found reads nothing", async () => {
    expect(
      await codeOf(
        agent().shareViewCopy({
          viewId: TABLE,
          email: "nokey@x.test",
          columns: KEPT,
        })
      )
    ).toBe("FORBIDDEN");
    expect(h.gateCalls).toEqual([]);
  });
});

describe("the columns and cells a view shows", () => {
  const props = [
    { slug: "stage", valueType: "string" as const },
    { slug: "budget", valueType: "number" as const },
  ];
  const keys = (type: "table" | "list", cfg: unknown) =>
    shownColumns(type, cfg, props).map((c) => c.key);

  it("follow the saved columns, else every property of the kind", () => {
    expect(keys("table", {})).toEqual(["title", "stage", "budget"]);
    expect(keys("table", { columns: ["budget"] })).toEqual(["title", "budget"]);
    expect(
      keys("table", { columns: [{ field: "title", visible: false }, "stage"] })
    ).toEqual(["stage"]);
    expect(keys("table", { hiddenColumns: ["properties.budget"] })).toEqual([
      "title",
      "stage",
    ]);
    expect(keys("table", { visibleColumns: ["budget"] })).toEqual(["budget"]);
    expect(keys("list", { cardFields: ["stage"] })).toEqual(["title", "stage"]);
    expect(keys("list", { cardFields: [] })).toEqual(["title"]);
  });

  it("an id or an object is no cell; an id inside a text is hidden", () => {
    expect(cellOf(TARGET, "text")).toBeUndefined();
    expect(cellOf(`entity:${TARGET}`, "text")).toBeUndefined();
    expect(cellOf([TARGET], "tags")).toBeUndefined();
    expect(cellOf({ id: TARGET }, "text")).toBeUndefined();
    expect(cellOf(["a", "b"], "tags")).toBe("a, b");
    expect(cellOf(false, "boolean")).toBe(false);
    const hidden = cellOf(`see the note at ${TARGET} please`, "text");
    expect(hidden).toContain("see the note");
    expect(hidden).not.toContain(TARGET);
  });

  it("a list draws each row's name and its filled facts; an empty view says so", () => {
    const list = (rows: Array<Array<string | null>>) =>
      drawFrozenView(
        {
          v: 1,
          type: "list",
          columns: [
            { label: "Title", core: "title" },
            { label: "Stage", core: null },
          ],
          rows,
          more: false,
          brandCss: null,
          takenAt: "2026-12-29T00:00:00.000Z",
        },
        "en"
      );
    const drawn = list([
      ["Alpha", "Won"],
      ["Beta", null],
    ]);
    expect(drawn).toContain(
      "<li><p>Alpha</p><dl><div><dt>Stage</dt><dd>Won</dd></div></dl></li>"
    );
    expect(drawn).toContain("<li><p>Beta</p></li>");
    expect(list([])).toContain("This view had no rows.");
  });
});
