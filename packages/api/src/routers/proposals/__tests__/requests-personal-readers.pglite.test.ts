/**
 * A PERSONAL REQUEST IS READ BY ITS PERSON ALONE, on every reader of a
 * session, a conversation or the event log: the person sees all of it, a
 * colleague of the same space sees neither who it is for nor what it says, and
 * an ordinary request reads the same for both.
 *
 * Real, on PGlite. Not covered: production Postgres.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

vi.mock("@synap/database", async (importOriginal) => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  const db = drizzle(client, { schema });
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    db,
    getDb: async () => db,
    pglite: client,
  };
});

/** What the event writer was handed. */
const written = vi.hoisted(() => [] as Array<{ data?: unknown }>);
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: async (opts: { data?: unknown }) => {
    written.push(opts);
    return null;
  },
}));

/** Who the room events were addressed to. */
const emitted = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock(
  "../../../utils/chat-realtime-broadcast.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    emitChatEvent: (event: Record<string, unknown>) => emitted.push(event),
  })
);

// The close asks to write its own session: not what is tested here.
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ allowed: true }),
}));

import * as database from "@synap/database";
import { and, db, eq, events, focusSessions, proposals } from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { eventVisibleWhere } from "../../../access/event-visibility.js";
import { requestEventData } from "../../../lib/event-helpers.js";
import { createAutoApprovedProposal } from "../../../utils/event-backed-proposal.js";
import { listSessionChanges } from "../../../services/focus-sessions/session-changes.js";
import { projectContinuationPacket } from "../../../services/focus-sessions/continuation-packet.js";
import { attachPathSections } from "../../../services/focus-sessions/session-path-sections.js";
import { readOutputProposals } from "../../../services/focus-sessions/review-bundle.js";
import { authoredByUser } from "../../../services/agent-identity-service.js";
import { withdrawOwnProposal } from "../../proposals.js";
import { assertProposalVisibleTo } from "../../../utils/proposal-visibility.js";
import { emitProposalReviewed } from "../apply-approval.js";
import { renderProposalForPrompt } from "../render-for-prompt.js";
import { proposalUserFloor } from "../scope-conditions.js";
import { proposalsRouter } from "../../proposals.js";
import { othersMayOpenSession } from "../../../access/session-visibility.js";
import { emitAiCorrection } from "../../../utils/ai-feedback-events.js";
import { ordinaryApprovalVerdict } from "../../../services/proposals/ordinary-approval.js";
import { pauseEarnedRuleAfterReverts } from "../../../services/proposals/recommend-tighten.js";
import { applyCleanupPack } from "../executors/pod-hygiene.js";
import { completeProposalApproval } from "../apply-approval.js";
import { registerProposalExecutor } from "../execution-registry.js";
import { listSessionOutputs } from "../../../services/focus-sessions/session-outputs.js";
import { findCreatingProposals } from "../../../services/proposals/object-subject.js";
import { pendingReviewSet } from "../../../services/proposals/pending-review-set.js";
import { notifyUnseenApprovalFailure } from "../../../services/proposals/unseen-approval-failure.js";
import { loadOpenRequiredWork } from "../../../services/focus-sessions/close-not-done.js";
import {
  cancelRecordMetadataSql,
  stopSessionWork,
} from "../../../services/focus-sessions/cancel-session.js";
import { completeFocusSession } from "../../../services/focus-sessions/complete-session.js";
import { loadDecisions } from "../../../services/session-document/closing-report.js";
import { channelsRouter } from "../../channels.js";

const client = (
  database as unknown as {
    pglite: {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<unknown>;
    };
  }
).pglite;
const q = (sql: string, params?: unknown[]) => client.query(sql, params);

const [ANA, BEN] = [randomUUID(), randomUUID()];
const SPACE = randomUUID();
/** One conversation and one session per reader, each holding both requests. */
const CHANNEL = { [ANA]: randomUUID(), [BEN]: randomUUID() };
const SESSION = { [ANA]: randomUUID(), [BEN]: randomUUID() };
const MESSAGE = { [ANA]: randomUUID(), [BEN]: randomUUID() };
const RECIPIENT = "zed@recipient.test";
const BODY = "the words of the message";
const ORDINARY_WORDS = "an ordinary change";

/** Ids of the requests in one person's session, by kind and status. */
const ids: Record<string, Record<string, string>> = {};

async function request(
  reader: string,
  personal: boolean,
  status: "pending" | "approved"
): Promise<string> {
  const id = randomUUID();
  const correlationId = randomUUID();
  const targetType = personal ? "messaging" : "entity";
  const data = personal
    ? { summary: `${BODY} to ${RECIPIENT}`, expectedKey: "out" }
    : { summary: ORDINARY_WORDS, expectedKey: "out" };
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, subject_user_id, created_by, session_id, thread_id, source_message_id, correlation_id, reviewed_at)
     values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$8,$9,$10,$11,$12,now())`,
    [
      id,
      SPACE,
      targetType,
      id,
      personal ? "messaging.send" : "entity.update",
      JSON.stringify(data),
      status,
      // The personal one is always Ana's, in either session.
      personal ? ANA : BEN,
      SESSION[reader],
      CHANNEL[reader],
      MESSAGE[reader],
      correlationId,
    ]
  );
  // The line as it was written before a personal request's held no content.
  await q(
    `insert into events (id, type, subject_id, subject_type, data, user_id, workspace_id, correlation_id, source, timestamp)
     values ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,'api',now())`,
    [
      randomUUID(),
      `${targetType}.update.requested`,
      id,
      targetType,
      JSON.stringify({ ...data, proposalType: "x", of: id }),
      personal ? ANA : BEN,
      SPACE,
      correlationId,
    ]
  );
  for (const [type, subjectId, extra] of [
    [`${targetType}.update.validated`, randomUUID(), { sourceProposalId: id }],
    ["linkedin.send.completed", randomUUID(), { proposalId: id }],
  ] as const)
    await q(
      `insert into events (id, type, subject_id, subject_type, data, user_id, workspace_id, source, timestamp)
       values ($1,$2,$3,$4,$5::jsonb,$6,$7,'api',now())`,
      [
        randomUUID(),
        type,
        subjectId,
        targetType,
        JSON.stringify({ ...data, ...extra }),
        personal ? ANA : BEN,
        SPACE,
      ]
    );
  // A reviewer's correction: their words, the request named by correlation only.
  await q(
    `insert into events (id, type, subject_id, subject_type, data, user_id, workspace_id, source, timestamp)
     values ($1,'ai_correction.reject.completed',$2,'ai_correction',$3::jsonb,$4,$5,'api',now())`,
    [
      randomUUID(),
      randomUUID(),
      JSON.stringify({ correlationId, reason: data.summary, of: id }),
      personal ? ANA : BEN,
      SPACE,
    ]
  );
  return id;
}

beforeAll(async () => {
  await client.exec(pgliteAllTablesDdl());
  for (const id of [ANA, BEN]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
  }
  await q(
    `insert into workspaces (id, name, owner_id) values ($1,'Shared',$2)`,
    [SPACE, BEN]
  );
  for (const [user, role] of [
    [ANA, "editor"],
    [BEN, "owner"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), SPACE, user, role]
    );
  for (const reader of [ANA, BEN]) {
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, status) values ($1,$2,$3,'ai_thread','active')`,
      [CHANNEL[reader], reader, SPACE]
    );
    await q(
      `insert into messages (id, channel_id, role, content, user_id, hash, ephemeral) values ($1,$2,'user','hello',$3,$4,false)`,
      [MESSAGE[reader], CHANNEL[reader], reader, randomUUID()]
    );
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status, expected_outputs) values ($1,$2,$3,'work','active','[{"key":"out","label":"Out","kind":"data"}]'::jsonb)`,
      [SESSION[reader], reader, SPACE]
    );
    ids[reader] = {
      personalPending: await request(reader, true, "pending"),
      personalApproved: await request(reader, true, "approved"),
      ordinaryPending: await request(reader, false, "pending"),
      ordinaryApproved: await request(reader, false, "approved"),
    };
  }
});

const sessionRow = async (reader: string) =>
  (
    await db
      .select()
      .from(focusSessions)
      .where(eq(focusSessions.id, SESSION[reader]!))
  )[0]!;

const caller = (userId: string) =>
  channelsRouter.createCaller({
    db,
    userId,
    authenticated: true,
    workspaceId: SPACE,
  } as never);

/**
 * Every reader, as one string: what it handed this person about their own
 * session or conversation.
 */
const READERS: Record<string, (reader: string) => Promise<unknown>> = {
  "session changes": (reader) =>
    listSessionChanges({
      sessionId: SESSION[reader]!,
      userId: reader,
      kinds: new Set(["proposal_decided"]),
    }),
  "continuation packet": async (reader) =>
    projectContinuationPacket(await sessionRow(reader), { userId: reader }),
  "session list sections": async (reader) =>
    attachPathSections([await sessionRow(reader)], { userId: reader }),
  "review claims": (reader) =>
    readOutputProposals(
      db,
      SESSION[reader]!,
      [{ key: "out", label: "Out" }],
      0,
      reader
    ),
  "closing report": (reader) =>
    loadDecisions(SESSION[reader]!, { userId: reader }),
  "conversation timeline": (reader) =>
    caller(reader).getTimeline({ channelId: CHANNEL[reader]! }),
  "conversation tree": (reader) =>
    caller(reader).getWorkspaceBranchTree({ workspaceId: SPACE }),
  "event log": (reader) =>
    db
      .select()
      .from(events)
      .where(eventVisibleWhere({ userId: reader, roster: false })),
};

describe("a personal request on the readers of a session and a conversation", () => {
  it.each(["session changes", "continuation packet"])("%s", async (name) => {
    const colleague = JSON.stringify(await READERS[name]!(BEN));
    const person = JSON.stringify(await READERS[name]!(ANA));
    for (const hidden of [
      ids[BEN]!.personalPending!,
      ids[BEN]!.personalApproved!,
      RECIPIENT,
      BODY,
    ])
      expect(colleague).not.toContain(hidden);
    const seen = name === "session changes" ? "Approved" : "Pending";
    expect(colleague).toContain(ids[BEN]![`ordinary${seen}`]);
    expect(person).toContain(ids[ANA]![`ordinary${seen}`]);
    expect(person).toContain(ids[ANA]![`personal${seen}`]);
  });

  it("session list sections count what the reader may decide", async () => {
    const [colleague, person] = await Promise.all(
      [BEN, ANA].map(
        async (reader) =>
          (await READERS["session list sections"]!(reader)) as Array<{
            unitFacts: { pendingDecisions: number };
          }>
      )
    );
    expect(colleague![0]!.unitFacts.pendingDecisions).toBe(1);
    expect(person![0]!.unitFacts.pendingDecisions).toBe(2);
    expect(JSON.stringify(colleague)).not.toContain(RECIPIENT);
  });

  it("review claims", async () => {
    const colleague = (await READERS["review claims"]!(BEN)) as {
      total: number;
    };
    const person = (await READERS["review claims"]!(ANA)) as { total: number };
    expect(colleague.total).toBe(2);
    expect(person.total).toBe(4);
    expect(JSON.stringify(colleague)).not.toContain(RECIPIENT);
  });

  it("closing report, for its owner and for the whole space", async () => {
    const colleague = await loadDecisions(SESSION[BEN]!, { userId: BEN });
    const person = await loadDecisions(SESSION[ANA]!, { userId: ANA });
    const space = await loadDecisions(SESSION[ANA]!, { spaceId: SPACE });
    expect([colleague.total, person.total, space.total]).toEqual([1, 2, 1]);
  });

  it("conversation timeline", async () => {
    const colleague = JSON.stringify(
      await READERS["conversation timeline"]!(BEN)
    );
    const person = JSON.stringify(await READERS["conversation timeline"]!(ANA));
    expect(colleague).not.toContain(ids[BEN]!.personalPending);
    expect(colleague).not.toContain(BODY);
    expect(colleague).toContain(ids[BEN]!.ordinaryPending);
    expect(person).toContain(ids[ANA]!.personalPending);
    expect(person).toContain(ids[ANA]!.ordinaryPending);
  });

  it("conversation tree counts what the reader may read", async () => {
    const count = async (reader: string) =>
      (
        (await READERS["conversation tree"]!(reader)) as {
          proposalCounts: Record<string, number>;
        }
      ).proposalCounts;
    expect((await count(BEN))[CHANNEL[BEN]!]).toBe(1);
    expect((await count(ANA))[CHANNEL[ANA]!]).toBe(2);
  });
});

describe("a personal request in the event log", () => {
  it("a colleague's search finds no line of it; its person finds every one", async () => {
    const colleague = JSON.stringify(await READERS["event log"]!(BEN));
    const person = JSON.stringify(await READERS["event log"]!(ANA));
    for (const reader of [ANA, BEN]) {
      expect(colleague).not.toContain(ids[reader]!.personalPending);
      expect(person).toContain(ids[reader]!.personalPending);
      expect(colleague).toContain(ids[reader]!.ordinaryPending);
      expect(person).toContain(ids[reader]!.ordinaryPending);
    }
    expect(colleague).not.toContain(RECIPIENT);
    expect(colleague).not.toContain(BODY);
    // Stored content stays findable by its person.
    expect(person).toContain(RECIPIENT);
  });

  it("counts for a colleague only the lines of ordinary requests", async () => {
    const count = async (userId: string) =>
      (
        await db
          .select()
          .from(events)
          .where(eventVisibleWhere({ userId, roster: false }))
      ).length;
    // Four ordinary requests and four personal ones, four lines each.
    expect([await count(BEN), await count(ANA)]).toEqual([16, 32]);
  });

  it("looks a request up only for the lines that carry one", async () => {
    await q(
      `insert into events (id, type, subject_id, subject_type, data, user_id, workspace_id, correlation_id, source, timestamp)
       select gen_random_uuid(), 'entity.update.completed', gen_random_uuid()::text, 'entity', '{}'::jsonb, $1, $2, gen_random_uuid(), 'api', now() - interval '1 day'
       from generate_series(1, 4000)`,
      [BEN, SPACE]
    );
    await q(`analyze`);
    const query = db
      .select({ id: events.id })
      .from(events)
      .where(eventVisibleWhere({ userId: BEN, roster: false }))
      .toSQL();
    const explained = (await q(
      `explain (analyze, costs off) ${query.sql}`,
      query.params
    )) as { rows: Array<Record<string, string>> };
    const plan = explained.rows.map((r) => r["QUERY PLAN"]).join("\n");
    console.log(plan);
    const probes = [
      ...plan.matchAll(/on proposals[^\n]*\(actual [^)]*loops=(\d+)\)/g),
    ].map((m) => Number(m[1]));
    expect(probes.every((loops) => loops <= 32)).toBe(true);
    await q(`delete from events where type = 'entity.update.completed'`);
  });

  it("the line written for one holds its type and whom it is for", async () => {
    written.length = 0;
    await createAutoApprovedProposal({
      userId: ANA,
      workspaceId: SPACE,
      targetType: "messaging",
      targetId: randomUUID(),
      proposalType: "messaging.send",
      data: { recipient: RECIPIENT, body: BODY },
      summary: `${BODY} to ${RECIPIENT}`,
    });
    expect(written.map((w) => w.data)).toEqual([
      { proposalType: "messaging.send", forUserId: ANA },
      { proposalType: "messaging.send", forUserId: ANA },
    ]);
  });

  it("the line written for an ordinary one is unchanged, and no caller stamps it", () => {
    const content = { summary: ORDINARY_WORDS };
    expect(
      requestEventData(
        {
          targetType: "entity",
          proposalType: "entity.update",
          userId: ANA,
          data: { actsWithAccountOf: BEN },
        },
        content
      )
    ).toBe(content);
  });
});

describe("a request filed by one person on another's account", () => {
  /** Ben asks; approving it would act with Ana's account. */
  const askOnAnas = async () => {
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, subject_user_id, created_by)
       values ($1,$2,'capability',$5,'capability.run',$3::jsonb,'pending',$4,$4)`,
      [id, SPACE, JSON.stringify({ actsWithAccountOf: ANA }), BEN, id]
    );
    return id;
  };

  it("is not among the asker's own requests, and says only that it waits", async () => {
    const id = await askOnAnas();
    const own = async (userId: string) =>
      (
        await db
          .select({ id: proposals.id })
          .from(proposals)
          .where(and(eq(proposals.id, id), authoredByUser(userId)))
      ).length;
    expect(await own(BEN)).toBe(0);
    await expect(assertProposalVisibleTo(id, BEN)).rejects.toThrow(
      "This is waiting for the person whose account it uses"
    );
  });

  it("can still be withdrawn by the asker", async () => {
    const id = await askOnAnas();
    await withdrawOwnProposal({ userId: BEN }, id, {
      reason: "author",
    } as never);
    const [row] = await db
      .select({ status: proposals.status })
      .from(proposals)
      .where(eq(proposals.id, id));
    expect(row!.status).toBe("withdrawn");
  });
});

describe("deciding a personal request tells nobody else", () => {
  it("the review event goes to its person, an ordinary one to the space", async () => {
    emitted.length = 0;
    emitProposalReviewed(ids[BEN]!.personalPending!, SPACE, "rejected", ANA);
    emitProposalReviewed(ids[BEN]!.ordinaryPending!, SPACE, "rejected", BEN);
    await vi.waitFor(() => expect(emitted).toHaveLength(2));
    const to = (id: string) =>
      emitted.find(
        (e) => (e.data as { proposalId: string }).proposalId === id
      )!;
    expect(to(ids[BEN]!.personalPending!).userId).toBe(ANA);
    expect(to(ids[BEN]!.personalPending!).workspaceId).toBeUndefined();
    expect(to(ids[BEN]!.ordinaryPending!).workspaceId).toBe(SPACE);
  });

  it("a session another may open is told apart", async () => {
    expect(await othersMayOpenSession(SESSION[BEN]!, ANA)).toBe(true);
    expect(await othersMayOpenSession(SESSION[ANA]!, ANA)).toBe(false);
  });

  it("a correction of it holds no words and names it", async () => {
    written.length = 0;
    const [row] = await db
      .select()
      .from(proposals)
      .where(eq(proposals.id, ids[ANA]!.personalPending!));
    await emitAiCorrection({
      action: "reject",
      userId: ANA,
      subjectId: row!.id,
      workspaceId: SPACE,
      data: {
        kind: "extract",
        correlationId: row!.correlationId!,
        reason: BODY,
      },
    });
    expect(written.map((w) => w.data)).toEqual([
      {
        kind: "extract",
        correlationId: row!.correlationId,
        proposalId: row!.id,
      },
    ]);
  });

  it("another's answers as one that is not there", async () => {
    const reject = (proposalId: string) =>
      proposalsRouter
        .createCaller({ db, userId: BEN, authenticated: true } as never)
        .reject({ proposalId })
        .then(
          () => "done",
          (err: { code: string; message: string }) =>
            `${err.code} ${err.message}`
        );
    expect(await reject(ids[ANA]!.personalPending!)).toBe(
      await reject(randomUUID())
    );
  });

  it("a run never read stays its person's once ended", async () => {
    for (const status of ["rejected", "withdrawn"]) {
      const id = randomUUID();
      await q(
        `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, subject_user_id, created_by)
         values ($1,$2,'capability',$5,'capability.run','{}'::jsonb,$3,$4,$4)`,
        [id, SPACE, status, ANA, id]
      );
      const sees = async (userId: string) =>
        (
          await db
            .select({ id: proposals.id })
            .from(proposals)
            .where(and(eq(proposals.id, id), proposalUserFloor(userId)))
        ).length;
      expect([await sees(BEN), await sees(ANA)]).toEqual([0, 1]);
    }
  });

  it("goes into a prompt only for who may read it", async () => {
    const id = ids[BEN]!.personalPending!;
    expect(await renderProposalForPrompt(id, { readerUserId: BEN })).toBeNull();
    expect(
      await renderProposalForPrompt(id, { readerUserId: ANA })
    ).not.toBeNull();
  });

  it("is never an ordinary one", async () => {
    const verdict = async (id: string) => {
      const [proposal] = await db
        .select()
        .from(proposals)
        .where(eq(proposals.id, id));
      return ordinaryApprovalVerdict({
        proposal: { ...proposal!, status: "pending" },
        userId: ANA,
        ctx: {},
        roster: false,
      });
    };
    expect(await verdict(ids[ANA]!.personalPending!)).toEqual({
      ok: false,
      why: "not_ordinary",
    });
    // The same asker without a grant: refused later, for another reason.
    expect(await verdict(ids[ANA]!.ordinaryPending!)).toEqual({
      ok: false,
      why: "not_an_app_person",
    });
  });
});

describe("an earned rule of Ana's agent", () => {
  /** A rule for an agent of `person`, with three undone receipts of Ana's. */
  const ruleOf = async (person: string) => {
    const [agent, rule] = [randomUUID(), randomUUID()];
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
      [agent, `${agent}@x.test`, person]
    );
    await q(
      `insert into governance_rules (id, principal_kind, agent_user_id, scope_kind, target_kind, target_pattern, verdict, source_proposal_id, created_by)
       values ($1,'agent',$2,'pod','action','messaging.send','auto',$3,$4)`,
      [rule, agent, randomUUID(), person]
    );
    for (let i = 0; i < 3; i++) {
      await q(
        `insert into proposals (id, target_type, target_id, proposal_type, data, status, subject_user_id, created_by, reviewed_at)
         values ($1,'messaging',$4,'messaging.send',$2::jsonb,'reverted',$3,$3,now())`,
        [
          randomUUID(),
          JSON.stringify({ _autoApprove: { governanceRuleId: rule } }),
          ANA,
          randomUUID(),
        ]
      );
    }
    return rule;
  };

  it("pauses on her own undos, and never on another's", async () => {
    expect(await pauseEarnedRuleAfterReverts(await ruleOf(ANA))).toBe(true);
    expect(await pauseEarnedRuleAfterReverts(await ruleOf(BEN))).toBe(false);
  });
});

describe("a cleanup approved by somebody else", () => {
  it("neither ends a personal request nor says anything of it", async () => {
    const [target, packId] = [ids[BEN]!.personalPending!, randomUUID()];
    const packData = {
      changeType: "update",
      items: [
        {
          ref: "$item0",
          action: "expire_proposal",
          targetId: target,
          label: "Old request",
          reason: "Its moment passed",
        },
      ],
    };
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data, created_by, subject_user_id)
       values ($1,'pending','cleanup_pack','pod','pod',$2::jsonb,$3,$3)`,
      [packId, JSON.stringify(packData), BEN]
    );
    const { outcomes } = await applyCleanupPack({
      proposal: { id: packId, subjectUserId: BEN, data: packData },
      userId: BEN,
      input: { proposalId: packId },
    } as never);
    expect(outcomes.map((o) => o.outcome)).not.toContain("applied");
    expect(JSON.stringify(outcomes)).toContain("Proposal not found");
    const [row] = await db
      .select({ status: proposals.status })
      .from(proposals)
      .where(eq(proposals.id, target));
    expect(row!.status).toBe("pending");
  });
});

describe("what an approved personal request made, on a session shared later", () => {
  it("is Ana's to see, and never the person seated afterwards", async () => {
    const [session, room, id, made, file] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, channel_id, goal, status) values ($1,$2,$3,$4,'solo','active')`,
      [session, ANA, SPACE, room]
    );
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, status, context_object_type, context_object_id) values ($1,$2,$3,'ai_thread','active','focus_session',$4)`,
      [room, ANA, SPACE, session]
    );
    // Personal because approving it acts with Ana's account.
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, subject_user_id, created_by, session_id)
       values ($1,$2,'entity',$3,'create',$4::jsonb,'pending',$5,$5,$6)`,
      [
        id,
        SPACE,
        made,
        JSON.stringify({
          actsWithAccountOf: ANA,
          targetName: BODY,
          // The request also attaches a file.
          sourceFile: {
            documentId: file,
            storageKey: "k",
            filename: "attached-by-the-request.pdf",
          },
        }),
        ANA,
        session,
      ]
    );
    registerProposalExecutor({
      key: "entity/create",
      async execute({ proposal }) {
        await q(`update proposals set status = 'approved' where id = $1`, [
          proposal.id,
        ]);
        return { success: true };
      },
    });
    const [proposal] = await db
      .select()
      .from(proposals)
      .where(eq(proposals.id, id));
    await completeProposalApproval(
      {
        proposal: proposal!,
        userId: ANA,
        input: { proposalId: id },
        ctx: { db, authenticated: true, userId: ANA } as never,
      },
      null
    );
    // Alone, then seated beside: the roster read itself, both answers.
    expect(await othersMayOpenSession(session, ANA)).toBe(false);
    // Seated after the approval.
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind) values ($1,$2,$3,'human')`,
      [randomUUID(), room, BEN]
    );
    expect(await othersMayOpenSession(session, ANA)).toBe(true);
    // A read that fails is never "nobody else".
    expect(await othersMayOpenSession("not-an-id", ANA)).toBe(true);
    const outputs = async (userId: string) =>
      JSON.stringify(
        await listSessionOutputs({
          db,
          userId,
          sessionId: session,
          roster: true,
        })
      );
    expect(await outputs(ANA)).toContain(made);
    const colleague = await outputs(BEN);
    // Ben does read the session.
    expect(colleague).not.toBe("null");
    expect(colleague).not.toContain(made);
    expect(colleague).not.toContain(BODY);
    expect(await outputs(ANA)).toContain(file);
    expect(colleague).not.toContain(file);
    expect(colleague).not.toContain("attached-by-the-request.pdf");

    // As written before a row kept its request's id.
    await q(`update artifacts set props = '{}'::jsonb where session_id = $1`, [
      session,
    ]);
    expect(await outputs(ANA)).toContain(made);
    expect(await outputs(BEN)).not.toContain(made);
  });
});

/**
 * Ben asked for it on Ana's account: Ben (the filer) is told its id and where
 * it stands; Cal, seated beside them, is told nothing.
 */
describe("what whoever asked is still told", () => {
  const CAL = randomUUID();
  const asked = async (status: string, session: string) => {
    const [id, agent, target] = [randomUUID(), randomUUID(), randomUUID()];
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, subject_user_id, created_by, agent_user_id, session_id)
       values ($1,$2,'entity',$3,'create',$4::jsonb,$5,$6,$7,$7,$8)`,
      [
        id,
        SPACE,
        target,
        JSON.stringify({
          actsWithAccountOf: ANA,
          summary: BODY,
          expectedKey: "out",
        }),
        status,
        BEN,
        agent,
        session,
      ]
    );
    return { id, agent, target };
  };
  const session = async (owner: string) => {
    const id = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status, expected_outputs) values ($1,$2,$3,'work','active','[{"key":"out","label":"Out","kind":"data"}]'::jsonb)`,
      [id, owner, SPACE]
    );
    return id;
  };
  const row = async (id: string) =>
    (await db.select().from(focusSessions).where(eq(focusSessions.id, id)))[0]!;

  it("the review set counts it, with its id alone", async () => {
    const at = await session(BEN);
    const { id, agent } = await asked("pending", at);
    const set = (userId: string) =>
      pendingReviewSet({
        agentUserId: agent,
        userId,
        sessionIds: [at],
        leadIds: [],
        limit: 10,
      });
    expect(await set(BEN)).toEqual({ ids: [id], pending: 1, facts: [] });
    expect((await set(CAL)).pending).toBe(0);
  });

  it("its slot still waits at the close", async () => {
    const at = await session(BEN);
    await asked("pending", at);
    const work = async (userId: string) =>
      JSON.stringify(
        await loadOpenRequiredWork({ ...(await row(at)), userId })
      );
    expect(await work(BEN)).toContain("proposal");
    expect(await work(CAL)).not.toContain("proposal");
  });

  it("an accepted one is not unknown", async () => {
    const at = await session(BEN);
    const { id, target } = await asked("approved", at);
    const found = async (viewer: string) =>
      (
        await findCreatingProposals(
          db,
          [{ id: target, sourceProposalId: id } as never],
          viewer
        )
      ).get(target);
    expect(await found(BEN)).toMatchObject({
      id,
      status: "approved",
      visible: true,
      reviewedBy: null,
    });
    expect(await found(CAL)).toBeUndefined();
  });

  it("a cancel names what it cannot stop, and keeps none of it", async () => {
    const at = await session(BEN);
    const { id } = await asked("approved", at);
    const outcome = await stopSessionWork({
      session: { id: at, userId: BEN, channelId: null },
    });
    expect(outcome.finished).toEqual([
      { kind: "proposal", id, detail: "accepted", filerOnly: true },
    ]);
    const other = await stopSessionWork({
      session: { id: at, userId: CAL, channelId: null },
    });
    expect(other.finished).toEqual([]);
    await db
      .update(focusSessions)
      .set({
        metadata: cancelRecordMetadataSql({
          ...outcome,
          at: "now",
          by: BEN,
          state: "done",
        }),
      })
      .where(eq(focusSessions.id, at));
    expect(JSON.stringify((await row(at)).metadata)).not.toContain(id);
  });

  it("a close says it still waits, and nothing of it", async () => {
    const at = await session(BEN);
    const { id } = await asked("pending", at);
    const closed = await completeFocusSession({
      sessionId: at,
      userId: BEN,
      terminalStatus: "closed",
    });
    expect(closed?.pendingProposals).toMatchObject([
      { id, status: "waiting", summary: null, proposalType: null },
    ]);
    expect(JSON.stringify(closed?.pendingProposals)).not.toContain(BODY);
  });

  it("a failed approval is told to the account's person, not the filer", async () => {
    const at = await session(BEN);
    const { id } = await asked("approval_failed", at);
    await notifyUnseenApprovalFailure(id, { sentence: "It did not apply." });
    const told = (await q(
      `select user_id from notifications where source_id = $1`,
      [id]
    )) as { rows: Array<{ user_id: string }> };
    expect(told.rows.map((r) => r.user_id)).toEqual([ANA]);
  });
});
