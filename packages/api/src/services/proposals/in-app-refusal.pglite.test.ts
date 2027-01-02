/**
 * The person's NO with a tap inside a trusted pod app, on PGlite (founder,
 * 29 Dec 2026). The rule is `inAppRefusalVerdict`; the door is
 * `proposals.rejectInApp`, called here for real, which rejects through the same
 * `applyRejection` as `proposals.reject`.
 *
 * Real: PGlite with every table, the router procedures, the grant checks (verb
 * and D3 fence), the verdict, the status door, the revision held by the write.
 *
 * Seams replaced, and why: the app's trust and its live connection, the access
 * layer's visibility floor and the review ladder have their own suites, as in
 * `ordinary-approval.pglite.test.ts`; here each answers what a case sets.
 *
 * NOT covered: the REST door's wire (`POST /proposals/:id/reject`), only the
 * rule by which it picks this lane (`refusesWithATap`).
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  /** What the pod admin lets people approve inside the app. */
  decides: ["changes", "followups", "imports"],
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  app: null as null | Record<string, unknown>,
  trusted: true,
  canReview: true,
  readable: true,
  /** Runs once the door has read the row: what lands before its write. */
  afterRead: null as null | (() => Promise<void>),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema: schema as never });
  h.db = db;
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../../access/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  scopedDb: () => ({
    findFirst: async (table: unknown, o: { where: unknown }) =>
      h.readable
        ? ((
            await (h.db as any).select().from(table).where(o.where).limit(1)
          )[0] ?? null)
        : null,
  }),
}));
vi.mock("../../routers/oauth/app-client.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadPersonTokenApp: async () => h.app,
  podAppTrustNow: async () =>
    h.trusted ? { documentSha256: "aaa", decides: h.decides } : null,
}));
vi.mock(
  "../../routers/proposals/review-authority.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    computeCanReviewApproval: async () => {
      await h.afterRead?.();
      return { allowed: h.canReview, reason: "owner" };
    },
  })
);

import { runWithGrant, type KeyGrant } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { proposalsRouter } from "../../routers/proposals.js";
import { refusesWithATap } from "./ordinary-approval.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const W = randomUUID(); // the space the connection was granted
const W2 = randomUUID(); // another space of the person's
const APP = `app_${randomUUID()}`;
const RIGHTS = ["proposal.approve_ordinary", "proposal.read"];
let PERSON = randomUUID();

const grantOf = (
  permissions: string[] = RIGHTS,
  clientId: string | null = APP
): KeyGrant => ({ clientId, scopes: [{ permissions, workspaceIds: [W] }] });

async function agent(agentType: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_at, updated_at) values ($1, $2, 'A', 'agent', $3, now(), now())`,
    [id, `${id}@agents.test`, agentType]
  );
  return id;
}

async function file(
  over: {
    targetType?: string;
    proposalType?: string;
    data?: unknown;
    workspaceId?: string | null;
    status?: string;
    revisions?: number;
    agentUserId?: string;
  } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, data, comments, revision_history, workspace_id, agent_user_id, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6::jsonb, '[]'::jsonb, $7::jsonb, $8, $9, now(), now())`,
    [
      id,
      over.status ?? "pending",
      over.proposalType ?? "create",
      over.targetType ?? "entity",
      randomUUID(),
      JSON.stringify(over.data ?? { data: { profileSlug: "note" } }),
      JSON.stringify(Array.from({ length: over.revisions ?? 0 }, () => ({}))),
      over.workspaceId === undefined ? W : over.workspaceId,
      over.agentUserId ?? null,
    ]
  );
  return id;
}

const caller = (agentUserId: string | null = null) =>
  proposalsRouter.createCaller({
    authenticated: true,
    userId: PERSON,
    agentUserId,
  } as never);

const refuse = (
  proposalId: string,
  o: {
    grant?: KeyGrant;
    expectedRevision?: number;
    agent?: string;
    reason?: string;
  } = {}
) =>
  runWithGrant(o.grant ?? grantOf(), () =>
    caller(o.agent ?? null).rejectInApp({
      proposalId,
      expectedRevision: o.expectedRevision ?? 0,
      ...(o.reason ? { reason: o.reason } : {}),
    })
  );

const rowOf = async (id: string) =>
  (
    await q<Record<string, unknown>>(`select * from proposals where id=$1`, [
      id,
    ])
  ).rows[0]!;

const opensSheet = async (p: Promise<unknown>, id: string, why: string) => {
  await expect(p).rejects.toMatchObject({
    code: "FORBIDDEN",
    cause: expect.objectContaining({ reasonCode: "OPEN_THE_SHEET", why }),
  });
  expect((await rowOf(id)).status).not.toBe("rejected");
};

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 60_000);

beforeEach(async () => {
  h.decides = ["changes", "followups", "imports"];
  PERSON = randomUUID();
  h.trusted = true;
  h.canReview = true;
  h.readable = true;
  h.afterRead = null;
  h.app = {
    publicId: APP,
    name: "Menteo",
    mode: "oauth",
    oauthClientId: "https://menteo.example/client.json",
    ownerUserId: PERSON,
  };
});

describe("a no with a tap", () => {
  it("rejects a pending request as the person, with their words and the app's name", async () => {
    const id = await file({ agentUserId: await agent("claude-code") });
    await expect(refuse(id, { reason: "Pas ce client" })).resolves.toEqual({
      success: true,
    });
    const row = await rowOf(id);
    expect(row).toMatchObject({
      status: "rejected",
      reviewed_by: PERSON,
      rejection_reason: "Pas ce client",
    });
    expect((row.data as Record<string, unknown>).rejectedInApp).toMatchObject({
      name: "Menteo",
    });
  });

  it("whatever is turned off for the app: a no applies nothing", async () => {
    h.decides = [];
    const id = await file();
    await refuse(id);
    expect((await rowOf(id)).status).toBe("rejected");
  });

  it.each([
    ["a deletion", "entity", "delete"],
    ["a message to send", "channel", "messaging.external.send"],
    ["a playbook to start", "playbook", "run"],
    ["an automation to turn on", "automation", "create"],
  ])(
    "also what only the sheet may approve, a no applies nothing: %s",
    async (_what, targetType, proposalType) => {
      const id = await file({ targetType, proposalType });
      await refuse(id);
      expect((await rowOf(id)).status).toBe("rejected");
    }
  );
});

describe("hostile: everything else changes nothing", () => {
  it("an app not trusted, somebody else's connection, a Synap app", async () => {
    const id = await file();
    h.trusted = false;
    await opensSheet(refuse(id), id, "app_not_trusted");
    h.trusted = true;
    h.app = { ...h.app!, ownerUserId: randomUUID() };
    await opensSheet(refuse(id), id, "not_an_app_person");
    h.app = {
      ...h.app!,
      ownerUserId: PERSON,
      oauthClientId: "https://content-studio.synap.live",
    };
    await opensSheet(refuse(id), id, "not_an_app_person");
  });

  it("a key of no app, and an agent", async () => {
    const id = await file();
    await opensSheet(
      refuse(id, { grant: grantOf(RIGHTS, null) }),
      id,
      "not_an_app_person"
    );
    await expect(refuse(id, { agent: randomUUID() })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect((await rowOf(id)).status).toBe("pending");
  });

  it("a space the connection was not granted, or no space", async () => {
    const elsewhere = await file({ workspaceId: W2 });
    await opensSheet(refuse(elsewhere), elsewhere, "not_granted_here");
    const podWide = await file({ workspaceId: null });
    await opensSheet(refuse(podWide), podWide, "not_granted_here");
  });

  it("without the right, and the plain reject door stays shut to it", async () => {
    const id = await file();
    await expect(
      refuse(id, { grant: grantOf(["proposal.read"]) })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      runWithGrant(grantOf(), () => caller().reject({ proposalId: id }))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await rowOf(id)).status).toBe("pending");
  });

  it("a request the app may not read, or cannot see", async () => {
    const id = await file();
    await opensSheet(
      refuse(id, { grant: grantOf(["proposal.approve_ordinary"]) }),
      id,
      "not_readable_here"
    );
    h.readable = false;
    await expect(refuse(id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await rowOf(id)).status).toBe("pending");
  });

  it("one the person may not decide themselves", async () => {
    h.canReview = false;
    const id = await file();
    await opensSheet(refuse(id), id, "not_yours_to_decide");
  });

  it.each(["approved", "rejected", "withdrawn", "approval_failed"])(
    "one that is not pending: %s",
    async (status) => {
      const id = await file({ status });
      await expect(refuse(id)).rejects.toMatchObject({
        cause: expect.objectContaining({ why: "not_pending" }),
      });
      expect((await rowOf(id)).status).toBe(status);
    }
  );

  it("a version the person did not see, before the read or after it", async () => {
    const id = await file({ revisions: 1 });
    await expect(refuse(id, { expectedRevision: 0 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    // Revised between the door's read and its write: the write holds it too.
    h.afterRead = async () => {
      await q(
        `update proposals set revision_history = '[{},{}]'::jsonb where id=$1`,
        [id]
      );
    };
    await expect(refuse(id, { expectedRevision: 1 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect((await rowOf(id)).status).toBe("pending");
    h.afterRead = null;
    await refuse(id, { expectedRevision: 2 });
    expect((await rowOf(id)).status).toBe("rejected");
  });

  it("one whose no would throw something away for good", async () => {
    const file1 = await file({
      data: {
        data: { profileSlug: "note" },
        sourceFile: { documentId: randomUUID(), storageKey: "k" },
      },
    });
    await opensSheet(refuse(file1), file1, "refusal_destroys");
    const held = await file({
      targetType: "agent",
      proposalType: "held_writes",
    });
    await opensSheet(refuse(held), held, "refusal_destroys");
    const guest = await file({ agentUserId: await agent("form:contact") });
    await opensSheet(refuse(guest), guest, "refusal_destroys");
    const unknown = await file({ agentUserId: randomUUID() });
    await opensSheet(refuse(unknown), unknown, "refusal_destroys");
  });

  it("is rate limited per person", async () => {
    const id = await file({ workspaceId: W2 });
    let last: unknown;
    for (let i = 0; i < 31; i++)
      last = await refuse(id).catch((e: unknown) => e);
    expect(last).toMatchObject({ code: "TOO_MANY_REQUESTS" });
  });
});

describe("which reject requests take this lane", () => {
  const tap = (g: KeyGrant | null) => runWithGrant(g, () => refusesWithATap());

  it("an app's person token with the in-app right and not the reject right", () => {
    expect(tap(grantOf())).toBe(true);
    // Every other caller keeps the plain door.
    expect(tap(grantOf([...RIGHTS, "proposal.reject"]))).toBe(false);
    expect(tap(grantOf(["*"]))).toBe(false);
    expect(tap(grantOf(["proposal.read"]))).toBe(false);
    expect(tap(grantOf(RIGHTS, null))).toBe(false);
    expect(tap(null)).toBe(false);
  });
});
