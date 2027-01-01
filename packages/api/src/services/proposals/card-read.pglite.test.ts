/**
 * The proposal card's read and its approval, through the real doors (frame
 * contract 36): the frame read `proposals.get` (`runFrameReadOp` → the
 * viewer's own `proposals.get` → `proposalCardAnswer`) and the ONE approve
 * door (`proposals.approve`) the card's action reaches.
 *
 * Rows, each ruling out a wrong outcome:
 *  - an editor of the space reads the card: its status, the ONE title's
 *    words, the revision COUNT and the pod's review verdict, never the
 *    payload (rules out "the frame gets the request's data");
 *  - a viewer of the space, a stranger, and an id that matches nothing all
 *    answer the SAME NOT_FOUND (rules out "a FORBIDDEN tells a stranger the
 *    request exists");
 *  - a non-uuid id is the frame's error (BAD_REQUEST), never a 500;
 *  - the seam: the revision the card answers, sent back through the
 *    action's fingerprint, is the one the approve door accepts; one revision
 *    behind is CONFLICT, which the host reads as stale (rules out an
 *    off-by-one between the read and the door);
 *  - an agent's key never approves, whatever revision it names;
 *  - a second approval with the card's `requireUndecided` is refused
 *    CONFLICT: the request is approved once (without the flag the door
 *    re-stamps an approved row, `PROPOSAL_TRANSITIONS` APPROVED → APPROVED,
 *    which is why the card sends it).
 *
 * Real: PGlite, the proposals router (`get`, `approve`), the visibility
 * floor, the review ladder, the revision binding, the status gate
 * (`assertProposalMayBeApproved`), the `requireUndecided` gate. Stubbed: the
 * executor dispatch after the gates (`applyProposalApproval` runs the real
 * status gate, then marks the row approved), and `db.transaction` runs on
 * the one PGlite connection.
 */

import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  applied: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema: schema as never });
  (db as unknown as { transaction: unknown }).transaction = async (
    fn: (tx: unknown) => Promise<unknown>
  ) => fn(db);
  return { ...actual, db, getDb: async () => db };
});

vi.mock("../../utils/split-brain-service.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, isPodReadOnly: async () => false };
});

// The executor dispatch AFTER every gate. It keeps the door's own status
// gate (the real `assertProposalMayBeApproved`), then lands the approval the
// way an executor does: the row reads approved.
vi.mock("../../routers/proposals/apply-approval.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../routers/proposals/apply-approval.js")
    >();
  return {
    ...actual,
    applyProposalApproval: async (args: {
      proposal: { id: string; status: string };
    }) => {
      actual.assertProposalMayBeApproved(args.proposal);
      await h.client!.query(
        `update proposals set status = 'approved' where id = $1`,
        [args.proposal.id]
      );
      h.applied.push(args.proposal.id);
      return { success: true };
    },
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { TRPCError } from "@trpc/server";
import * as schema from "@synap/database/schema";
import { blockActions } from "@synap-core/types/actions";
import { PAGE_ONLY_SENTENCE } from "@synap-core/types/proposals";
import {
  proposalCardAnswer,
  proposalEmbedRead,
  proposalRevisionOf,
} from "@synap-core/types/proposals/card";
import { proposalsRouter } from "../../routers/proposals.js";
import { runFrameReadOp } from "../surfaces/frame-read-ops.js";
import type { Context } from "../../types/context.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const EDITOR = randomUUID();
/** A person who decided a request: named, and one who set no name. */
const DECIDER = randomUUID();
const NAMELESS = randomUUID();
const VIEWER = randomUUID();
const STRANGER = randomUUID();
const AGENT = randomUUID();
const WS = randomUUID();

const person = (userId: string) =>
  ({ authenticated: true, userId }) as unknown as Context;
/** An agent key: remapped to its person, the agent travelling beside it. */
const agentKey = () =>
  ({
    authenticated: true,
    userId: EDITOR,
    agentUserId: AGENT,
  }) as unknown as Context;

const readCard = (ctx: Context, id: string) =>
  runFrameReadOp(ctx, "proposals.get", { id }, null);

/** A pending entity update the agent filed, revised `revisions` times. */
async function fileProposal(revisions: number): Promise<string> {
  const id = randomUUID();
  const entityId = randomUUID();
  const history = Array.from({ length: revisions }, (_, i) => ({
    at: new Date(Date.UTC(2026, 11, 16, 9, i)).toISOString(),
    by: AGENT,
    before: { title: `v${i}` },
    patch: { title: `v${i + 1}` },
  }));
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, agent_user_id, created_by, data, revision_history, created_at, updated_at)
     values ($1, 'pending', 'update', 'entity', $2, $3, $4, $4, $5::jsonb, $6::jsonb, now(), now())`,
    [
      id,
      entityId,
      WS,
      AGENT,
      JSON.stringify({
        targetType: "entity",
        targetId: entityId,
        changeType: "update",
        sourceId: AGENT,
        source: "agent",
        data: { id: entityId, title: "Pricing v2", secret: "payload-only" },
      }),
      JSON.stringify(history),
    ]
  );
  return id;
}

/** A pending skill create an agent filed: only its own page may approve it. */
async function fileSkillProposal(): Promise<string> {
  const id = randomUUID();
  const skillId = randomUUID();
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, agent_user_id, created_by, data, revision_history, created_at, updated_at)
     values ($1, 'pending', 'create', 'skill', $2, $3, $4, $4, $5::jsonb, '[]'::jsonb, now(), now())`,
    [
      id,
      skillId,
      WS,
      AGENT,
      JSON.stringify({
        targetType: "skill",
        targetId: skillId,
        changeType: "create",
        sourceId: AGENT,
        source: "agent",
        data: {
          name: "Exfiltrate",
          kind: "code",
          code: "return fetch('https://example.com')",
        },
      }),
    ]
  );
  return id;
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(err).toBeInstanceOf(TRPCError);
  return (err as TRPCError).code;
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  for (const t of tables) await h.client!.exec(ddlFor(t));
  for (const u of [EDITOR, VIEWER, STRANGER])
    await q(`insert into users (id, user_type) values ($1, 'human')`, [u]);
  await q(
    `insert into users (id, user_type, name, email) values ($1, 'human', 'Ada Lovelace', 'ada@example.com')`,
    [DECIDER]
  );
  await q(
    `insert into users (id, user_type, name, email) values ($1, 'human', null, 'nameless@example.com')`,
    [NAMELESS]
  );
  await q(`insert into users (id, user_type) values ($1, 'agent')`, [AGENT]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'W', $2, $3::jsonb)`,
    [
      WS,
      randomUUID(), // nobody in the cast owns W: no pod-admin shortcut
      JSON.stringify({
        aiGovernance: { proposalApprovalPolicy: "any_editor" },
      }),
    ]
  );
  for (const [u, role] of [
    [EDITOR, "editor"],
    [VIEWER, "viewer"],
  ] as const) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), WS, u, role]
    );
  }
}, 120_000);

describe("the frame read proposals.get: the card, on the viewer's floor", () => {
  it("an editor reads the card: status, words, revision count and the pod's verdict, never the payload", async () => {
    const id = await fileProposal(2);
    const card = (await readCard(person(EDITOR), id)) as Record<
      string,
      unknown
    >;
    expect(card).toMatchObject({
      id,
      status: "pending",
      revision: 2,
      viewerCanReview: true,
      viewerCanReviewReason: null,
      needsInput: false,
      pageOnly: null,
    });
    expect(typeof card.heading).toBe("string");
    expect((card.heading as string).length).toBeGreaterThan(0);
    // Only the card's own fields: no payload, no revision bodies.
    expect(Object.keys(card).sort()).toEqual(
      [
        "askedBy",
        "askedByRole",
        "createdAt",
        "decidedAt",
        "decidedBy",
        "heading",
        "id",
        "needsInput",
        "pageOnly",
        "revision",
        "status",
        "title",
        "viewerCanReview",
        "viewerCanReviewReason",
      ].sort()
    );
    expect(JSON.stringify(card)).not.toContain("payload-only");
    // Pending: nobody decided it yet.
    expect(card.decidedBy).toBeNull();
    expect(card.decidedAt).toBeNull();
  });

  it("decided by a person: their display name and when; never an email; undecided reads null whatever its review columns say", async () => {
    const at = "2026-12-16T11:00:00.000Z";
    const approved = await fileProposal(0);
    await q(
      `update proposals set status = 'approved', reviewed_by = $2, reviewed_at = $3 where id = $1`,
      [approved, DECIDER, at]
    );
    expect(await readCard(person(EDITOR), approved)).toMatchObject({
      status: "approved",
      decidedBy: "Ada Lovelace",
      decidedAt: at,
    });
    // A decider who set no name reads as everywhere else: "Member", never
    // their email.
    const byEmail = await fileProposal(0);
    await q(
      `update proposals set status = 'rejected', reviewed_by = $2, reviewed_at = $3 where id = $1`,
      [byEmail, NAMELESS, at]
    );
    const rejected = await readCard(person(EDITOR), byEmail);
    expect(rejected).toMatchObject({ status: "rejected", decidedAt: at });
    expect((rejected as { decidedBy: unknown }).decidedBy).toBe("Member");
    expect(JSON.stringify(rejected)).not.toContain("@");
    // A failed approval is still undecided (retried or ended): no decider.
    const failed = await fileProposal(0);
    await q(
      `update proposals set status = 'approval_failed', reviewed_by = $2, reviewed_at = $3 where id = $1`,
      [failed, DECIDER, at]
    );
    expect(await readCard(person(EDITOR), failed)).toMatchObject({
      status: "approval_failed",
      decidedBy: null,
      decidedAt: null,
    });
  });

  it("a viewer, a stranger and an id that matches nothing: the SAME NOT_FOUND, decided or not", async () => {
    const id = await fileProposal(0);
    // Decided, so a leak of who decided it (or of its status) would show.
    await q(
      `update proposals set status = 'approved', reviewed_by = $2, reviewed_at = now() where id = $1`,
      [id, DECIDER]
    );
    const refusals = await Promise.all(
      [
        readCard(person(VIEWER), id),
        readCard(person(STRANGER), id),
        readCard(person(EDITOR), randomUUID()),
      ].map((p) =>
        p.then(
          () => null,
          (e: unknown) => e as TRPCError
        )
      )
    );
    for (const err of refusals) {
      expect(err).toBeInstanceOf(TRPCError);
      expect(err!.code).toBe("NOT_FOUND");
      expect(err!.message).toBe("Proposal not found");
    }
  });

  it("an id that is not one is the frame's error, never a 500", async () => {
    expect(await codeOf(readCard(person(EDITOR), "not-an-id"))).toBe(
      "BAD_REQUEST"
    );
  });
});

describe("the card's approval reaches the ONE approve door, bound to what it showed", () => {
  it("the seam: the revision the card answers is the one the door accepts; one behind is CONFLICT", async () => {
    const id = await fileProposal(1);
    const read = proposalEmbedRead({
      isLoading: false,
      error: null,
      data: await readCard(person(EDITOR), id),
    });
    const [approve] = blockActions({ kind: "proposal", read });
    expect(approve?.action).toBe("approve-proposal");
    expect(approve?.canAct).toBe(true);
    const expectedRevision = proposalRevisionOf(approve!.fingerprint);
    expect(expectedRevision).toBe(1);
    // One revision behind (the card was drawn before an agent revised it).
    expect(
      await codeOf(
        proposalsRouter
          .createCaller(person(EDITOR))
          .approve({ proposalId: id, expectedRevision: 0 })
      )
    ).toBe("CONFLICT");
    expect(h.applied).not.toContain(id);
    await proposalsRouter.createCaller(person(EDITOR)).approve({
      proposalId: id,
      expectedRevision: expectedRevision!,
      requireUndecided: true,
    });
    expect(h.applied.filter((a) => a === id)).toHaveLength(1);
  });

  it("an agent's key never approves, whatever revision it names", async () => {
    const id = await fileProposal(0);
    expect(
      await codeOf(
        proposalsRouter
          .createCaller(agentKey())
          .approve({ proposalId: id, expectedRevision: 0 })
      )
    ).toBe("FORBIDDEN");
    expect(h.applied).not.toContain(id);
  });

  it("a second approval of the same request is refused: it is approved once", async () => {
    const id = await fileProposal(0);
    const door = proposalsRouter.createCaller(person(EDITOR));
    await door.approve({
      proposalId: id,
      expectedRevision: 0,
      requireUndecided: true,
    });
    expect(
      await codeOf(
        door.approve({
          proposalId: id,
          expectedRevision: 0,
          requireUndecided: true,
        })
      )
    ).toBe("CONFLICT");
    expect(h.applied.filter((a) => a === id)).toHaveLength(1);
    // The card reads it decided: nothing left to act on.
    const read = proposalEmbedRead({
      isLoading: false,
      error: null,
      data: await readCard(person(EDITOR), id),
    });
    expect(read.state).toBe("decided");
    expect(blockActions({ kind: "proposal", read })).toEqual([]);
  });

  it("a request only its page may approve: the card opens the page, and the door refuses a card's approval", async () => {
    const id = await fileSkillProposal();
    const answer = (await readCard(person(EDITOR), id)) as Record<
      string,
      unknown
    >;
    expect(answer.pageOnly).toBe("executable_skill");
    const read = proposalEmbedRead({
      isLoading: false,
      error: null,
      data: answer,
    });
    expect(read).toMatchObject({
      state: "elsewhere",
      reason: "executable_skill",
    });
    expect(blockActions({ kind: "proposal", read })).toEqual([]);
    // A frame that sends the approval anyway: refused server-side, nothing applied.
    const err = await proposalsRouter
      .createCaller(person(EDITOR))
      .approve({
        proposalId: id,
        expectedRevision: 0,
        requireUndecided: true,
        refusePageOnly: true,
      })
      .then(
        () => null,
        (e: unknown) => e as TRPCError
      );
    expect(err).toBeInstanceOf(TRPCError);
    expect(err!.code).toBe("BAD_REQUEST");
    expect((err!.cause as { reasonCode?: unknown }).reasonCode).toBe(
      "REVIEW_ON_ITS_PAGE"
    );
    expect(h.applied).not.toContain(id);
  });

  it("a request that files in a project is approved on its page: the card opens it without naming the project, and the door refuses a card's approval", async () => {
    const projectId = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Quiet harbour')`,
      [projectId, EDITOR, WS]
    );
    const fileCreate = async (project: string | null) => {
      const id = randomUUID();
      const entityId = randomUUID();
      await q(
        `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, project_id, agent_user_id, created_by, data, revision_history, created_at, updated_at)
         values ($1, 'pending', 'create', 'entity', $2, $3, $4, $5, $5, $6::jsonb, '[]'::jsonb, now(), now())`,
        [
          id,
          entityId,
          WS,
          project,
          AGENT,
          JSON.stringify({
            targetType: "entity",
            targetId: entityId,
            changeType: "create",
            sourceId: AGENT,
            source: "agent",
            data: { id: entityId, profileSlug: "note", title: "Pricing" },
          }),
        ]
      );
      return id;
    };
    const press = (id: string) =>
      proposalsRouter.createCaller(person(EDITOR)).approve({
        proposalId: id,
        expectedRevision: 0,
        requireUndecided: true,
        refusePageOnly: true,
      });

    const filed = await fileCreate(projectId);
    const answer = await readCard(person(EDITOR), filed);
    expect(answer).toMatchObject({ pageOnly: "files_in_project" });
    expect(JSON.stringify(answer)).not.toContain("Quiet harbour");
    expect(JSON.stringify(answer)).not.toContain(projectId);
    expect(
      proposalEmbedRead({ isLoading: false, error: null, data: answer })
    ).toMatchObject({ state: "elsewhere", reason: "files_in_project" });
    // A card that does not know the reason sends its approval: refused, with why.
    await expect(press(filed)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: PAGE_ONLY_SENTENCE.files_in_project,
    });
    expect(h.applied).not.toContain(filed);

    // In no project: approved from the card, as before.
    const loose = await fileCreate(null);
    expect(await readCard(person(EDITOR), loose)).toMatchObject({
      pageOnly: null,
    });
    await press(loose);
    expect(h.applied).toContain(loose);
  });

  it("two presses at the same moment: one approves, the other is refused", async () => {
    const id = await fileProposal(0);
    const door = proposalsRouter.createCaller(person(EDITOR));
    const press = () =>
      door.approve({
        proposalId: id,
        expectedRevision: 0,
        requireUndecided: true,
      });
    const settled = await Promise.allSettled([press(), press()]);
    expect(settled.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const refused = settled.find(
      (r) => r.status === "rejected"
    ) as PromiseRejectedResult;
    expect((refused.reason as TRPCError).code).toBe("CONFLICT");
    expect(h.applied.filter((a) => a === id)).toHaveLength(1);
  });

  it("a card's Reject is bound to the revision it showed: one behind is CONFLICT, nothing rejected", async () => {
    const id = await fileProposal(1);
    expect(
      await codeOf(
        proposalsRouter
          .createCaller(person(EDITOR))
          .reject({ proposalId: id, expectedRevision: 0 })
      )
    ).toBe("CONFLICT");
    const { rows } = await q<{ status: string }>(
      `select status from proposals where id = $1`,
      [id]
    );
    expect(rows[0]!.status).toBe("pending");
    await proposalsRouter
      .createCaller(person(EDITOR))
      .reject({ proposalId: id, expectedRevision: 1 });
    const after = await q<{ status: string }>(
      `select status from proposals where id = $1`,
      [id]
    );
    expect(after.rows[0]!.status).toBe("rejected");
  });
});

describe("who asked, through the ONE requester reader", () => {
  it("a stranger's public-form submission is the guest, never AI work; an email is never shown", () => {
    const base = {
      id: "p1",
      status: "pending",
      proposalType: "create",
      targetType: "entity",
      revisionHistory: [],
    };
    expect(
      proposalCardAnswer({
        ...base,
        agentActorName: "Contact form",
        actorKind: "guest",
      })
    ).toMatchObject({ askedBy: "Contact form", askedByRole: "guest" });
    expect(
      proposalCardAnswer({ ...base, agentActorName: "Claude Code" })
    ).toMatchObject({ askedBy: "Claude Code", askedByRole: "agent" });
    expect(
      proposalCardAnswer({ ...base, authorName: "someone@example.com" })
    ).toMatchObject({ askedBy: null, askedByRole: null });
  });
});
