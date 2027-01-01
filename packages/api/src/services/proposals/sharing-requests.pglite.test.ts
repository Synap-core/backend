/**
 * A request that shares something is approved as it was filed: nobody revises
 * it, in anything (`sharing-requests.ts`).
 *
 * SEAM: the REAL doors on PGlite (MCP `synap_revise_proposal`, the Hub REST
 * `PATCH /proposals/:id` over the real `updateProposal`, tRPC
 * `proposals.revise`), the real authority ladder, the one revise core. Stood in:
 * the API-key check, and the row lock (PGlite has one connection). The approval half, that what was filed is what is
 * done, is `page-share.pglite.test.ts`.
 *
 * Each row rules something out: the words (`summary`, `reasoning`) are held as
 * the payload is, at either level a patch reaches; where the request sits is
 * held too; an agent that did not file it still learns nothing (NOT_FOUND); a
 * person who may review it is held as well; and other requests are revised as
 * before, or the rule would pass by refusing everything.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  hubCaller: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  // PGlite has one connection: the authority ladder reads through the pool
  // while the revise core holds its transaction, which would wait for itself.
  Object.assign(db, {
    transaction: (run: (tx: typeof db) => Promise<unknown>) => run(db),
  });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../middleware/api-key-auth.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../middleware/api-key-auth.js")>();
  const { t } =
    await vi.importActual<typeof import("../../trpc.js")>("../../trpc.js");
  return { ...actual, scopedProcedure: () => t.procedure };
});
vi.mock("../../routers/hub-protocol/rest/_shared.js", async (original) => ({
  ...(await original<
    typeof import("../../routers/hub-protocol/rest/_shared.js")
  >()),
  getCaller: async () => ({ proposals: h.hubCaller }),
  resolveProposalId: async (_user: string, id: string) => id,
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { buildHandlers } from "../../routers/mcp/handlers/build.js";
import type { McpToolContext } from "../../routers/mcp/handlers/shared.js";
import { proposalsRouter as hubProposals } from "../../routers/hub-protocol/proposals.js";
import { registerProposalsRoutes } from "../../routers/hub-protocol/rest/proposals.js";
import { proposalsRouter } from "../../routers/proposals.js";
import { SHARING_REQUEST_PINNED } from "./sharing-requests.js";

const OWNER = randomUUID();
const AGENT = randomUUID();
const OTHER = randomUUID();
const WS = randomUUID();
const WS2 = randomUUID(); // the owner's too: a request may be sent there

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

interface Filed {
  targetType: string;
  proposalType: string;
  data: Record<string, unknown>;
}
const filed = (
  targetType: string,
  proposalType: string,
  data: Record<string, unknown>
): Filed => ({ targetType, proposalType, data });

/** One of each request that shares something, as its door files it. */
const SHARING: Array<[string, Filed]> = [
  [
    "a page for a person",
    filed("share", "create", { op: "share_page", versionId: "v1" }),
  ],
  [
    "a copy of a view for a person",
    filed("share", "create", { op: "share_view", columns: ["title"] }),
  ],
  ["a publication", filed("share", "create", { op: "publish" })],
  ["a site", filed("share", "create", { op: "configure_site" })],
  ["records in a site", filed("share", "create", { op: "publish_records" })],
  ["charts in a site", filed("share", "create", { op: "publish_charts" })],
  ["a link or a guest", filed("share", "create", { audience: "link" })],
  ["a sharing act not made yet", filed("share", "create", { op: "new_one" })],
  ["a seat in a space", filed("workspaceMember", "add", { role: "viewer" })],
  ["another role", filed("workspaceMember", "updateRole", { role: "editor" })],
  ["a seat in a project", filed("projectMember", "create", { role: "guest" })],
  ["a record opened", filed("relation", "expose", { type: "visible_to" })],
  ["a kind for a space", filed("profile", "grant_access", { slug: "deal" })],
  [
    "a public page of a space",
    filed("workspace", "configure_public_projection", { enabled: true }),
  ],
  [
    "a playbook for a space",
    filed("workspace", "update", { operation: "share", objectId: "o1" }),
  ],
  [
    "a thing moved into a space",
    filed("workspace", "update", { operation: "move_in", objectId: "o1" }),
  ],
];

async function insert({ targetType, proposalType, data }: Filed) {
  const id = randomUUID();
  const targetId = randomUUID();
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, status, proposal_type, data, agent_user_id, created_by, subject_user_id)
     values ($1,$2,$3,$4,'pending',$5,$6::jsonb,$7,$8,$8)`,
    [
      id,
      WS,
      targetType,
      targetId,
      proposalType,
      JSON.stringify({
        requestId: randomUUID(),
        targetType,
        targetId,
        changeType: proposalType,
        data: { name: "As filed", ...data },
        _summary: "As filed",
        reasoning: "As filed",
      }),
      AGENT,
      OWNER,
    ]
  );
  return id;
}
/**
 * The row as a revision would change it. Whose the request is (its reading)
 * is written by the door that reads it before deciding anything, and is no
 * part of the request's words.
 */
const stored = async (id: string) => {
  const row = (
    await q<{
      workspace_id: string | null;
      project_id: string | null;
      data: Record<string, unknown>;
      revision_history: unknown;
      status: string;
    }>(
      `select workspace_id, project_id, data, revision_history, status from proposals where id=$1`,
      [id]
    )
  ).rows[0]!;
  const { actsWithAccountOf: _reading, ...data } = row.data ?? {};
  return { ...row, data };
};

async function errOf(p: Promise<unknown>) {
  try {
    await p;
    return { code: "OK", message: "" };
  } catch (err) {
    const e = err as { code?: string; message?: string };
    return { code: e.code ?? String(err), message: e.message ?? "" };
  }
}
const PINNED = { code: "BAD_REQUEST", message: SHARING_REQUEST_PINNED };

const mcp = (id: string, args: Record<string, unknown>, agentUserId = AGENT) =>
  buildHandlers.synap_revise_proposal!({
    toolName: "synap_revise_proposal",
    args: { proposalId: id, ...args },
    userId: OWNER,
    apiKeyScopes: ["mcp.read", "mcp.write"],
    agentUserId,
  } as unknown as McpToolContext);

async function rest(id: string, body: Record<string, unknown>, agent = AGENT) {
  h.hubCaller = hubProposals.createCaller({
    userId: OWNER,
    agentUserId: agent,
  } as never);
  const app = new OpenAPIHono<{
    Variables: { scopes: string[]; userId: string };
  }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.write"]);
    c.set("userId", OWNER);
    await next();
  });
  registerProposalsRoutes(app as never);
  return app.request(`/proposals/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const person = proposalsRouter.createCaller({
  authenticated: true,
  userId: OWNER,
  workspaceId: null,
} as never);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, user_type) values ($1,'o@x.test','human'),($2,'a@x.test','agent'),($3,'b@x.test','agent')`,
    [OWNER, AGENT, OTHER]
  );
  for (const ws of [WS, WS2]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
      [ws, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, OWNER]
    );
  }
}, 120_000);
beforeEach(async () => {
  await q(`delete from proposals`);
});

describe("a request that shares something is not revised", () => {
  it.each(SHARING)(
    "%s: not by its agent, through either door",
    async (_name, request) => {
      const id = await insert(request);
      const before = await stored(id);
      for (const revision of [
        { patch: { kind: "inner", fields: { name: "Other" } } },
        { patch: { kind: "inner", fields: { added: true } } },
        { patch: { kind: "envelope", fields: { _summary: "Other" } } },
        { patch: { kind: "envelope", fields: { data: { name: "Other" } } } },
        { summary: "Other" },
        { reasoning: "Other" },
      ]) {
        expect(
          await errOf(mcp(id, revision)),
          JSON.stringify(revision)
        ).toEqual(PINNED);
      }
      const res = await rest(id, { data: { name: "Other" } });
      expect(res.status).toBe(400);
      expect(await res.text()).toContain("Withdraw it and file a new one");
      expect(await stored(id)).toEqual(before);
    }
  );

  it.each(SHARING)(
    "%s: not by the person who reviews it, nor sent elsewhere",
    async (_name, request) => {
      const id = await insert(request);
      const before = await stored(id);
      const data = (before.data as { data: Record<string, unknown> }).data;
      expect(
        await errOf(
          person.revise({
            proposalId: id,
            data: { data: { ...data, name: "Other" } },
          })
        )
      ).toEqual(PINNED);
      expect(
        await errOf(
          person.revise({ proposalId: id, data: {}, workspaceId: WS2 })
        )
      ).toEqual(PINNED);
      expect(await stored(id)).toEqual(before);
    }
  );

  it("another agent is told nothing, as for any request", async () => {
    const id = await insert(SHARING[0]![1]);
    const before = await stored(id);
    expect((await errOf(mcp(id, { summary: "Other" }, OTHER))).code).toBe(
      "NOT_FOUND"
    );
    expect((await rest(id, { data: { name: "Other" } }, OTHER)).status).toBe(
      404
    );
    expect(await stored(id)).toEqual(before);
  });

  it("one whose approval failed is not reopened as something else", async () => {
    const id = await insert(SHARING[0]![1]);
    await q(`update proposals set status='approval_failed' where id=$1`, [id]);
    expect(
      await errOf(
        mcp(id, { patch: { kind: "inner", fields: { name: "Other" } } })
      )
    ).toEqual(PINNED);
    expect((await stored(id)).status).toBe("approval_failed");
  });

  it("the whole request sent back as it is changes nothing, and is let through", async () => {
    const id = await insert(SHARING[0]![1]);
    const before = await stored(id);
    const { data } = before.data as { data: Record<string, unknown> };
    expect(await person.revise({ proposalId: id, data: { data } })).toEqual({
      success: true,
    });
    expect((await stored(id)).data).toEqual(before.data);
  });
});

describe("other requests are revised as before", () => {
  it.each([
    ["a space's update", filed("workspace", "update", { name: "N" })],
    [
      "a space's other operation",
      filed("workspace", "update", { operation: "set_note" }),
    ],
    ["a seat taken away", filed("workspaceMember", "remove", {})],
  ])("%s: its reasoning, and where it is", async (_name, request) => {
    const id = await insert(request);
    await mcp(id, { reasoning: "Better said" });
    await person.revise({ proposalId: id, data: {}, workspaceId: WS2 });
    expect(await stored(id)).toMatchObject({
      data: { reasoning: "Better said" },
      workspace_id: WS2,
    });
  });
});
