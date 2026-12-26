/**
 * An AI's send reaches the person as a request: the REAL run core
 * (`executeCapability`), the REAL capability gate and approval-row read, the
 * REAL `messaging.send` builtin with its grant check, the REAL send door and
 * the REAL approval executor, on PGlite, for an agent holding the default AI
 * key (`aiDefaultCapabilities`).
 *
 * Stubbed: the provider (it records what it is asked to send), the proposal
 * insert's notification plumbing (the row is real), the event log and the run
 * telemetry.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
    connector: null as unknown,
    /** The faked connection service behind the Google tools. */
    broker: null as unknown,
    /** The provider call's own gate files this request instead of sending. */
    providerAsks: null as string | null,
    /** Everything handed to a provider. */
    sent: [] as unknown[],
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const pg = await h.init();
  return {
    ...actual,
    db: pg,
    getDb: async () => pg,
  };
});
vi.mock("../../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMessagingConnector: async () => h.connector,
  resolveBroker: async () =>
    h.broker
      ? { ok: true, broker: h.broker, source: "vault" }
      : { ok: false, reason: "not-configured", error: "none" },
}));
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined),
    emitSideEffects: async () => undefined,
    getBoss: () => ({ send: async () => null }),
  };
});
vi.mock("../../utils/domain-mutation.js", () => ({
  recordDomainMutation: async () => ({ id: "evt" }),
}));
vi.mock("../../utils/ai-feedback-events.js", () => ({
  emitAiDecision: async () => undefined,
}));
vi.mock("./execute-provider-verb.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  executeProviderVerb: async (_spec: unknown, params: unknown) => {
    if (h.providerAsks) {
      return { success: false, proposed: true, proposalId: h.providerAsks };
    }
    h.sent.push(params);
    return { sent: true };
  },
}));
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createPendingProposal: async (input: Record<string, unknown>) => {
    const id = randomUUID();
    await h.client!.query(
      `insert into proposals (id, proposed_by_user_id, created_by, workspace_id, target_type, target_id, proposal_type, status, data, agent_user_id, governance_reason, subject_user_id, session_id, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9,$10,$2,$11,now(),now())`,
      [
        id,
        input.userId,
        input.createdBy ?? input.userId,
        input.workspaceId ?? null,
        input.targetType,
        input.targetId,
        input.proposalType,
        JSON.stringify(input.data ?? {}),
        input.agentUserId ?? null,
        input.governanceReason ?? null,
        input.sessionId ?? null,
      ]
    );
    return { id };
  },
}));

import { runWithActingAgent, runWithGrant } from "@synap/database";
import { aiDefaultCapabilities } from "@synap-core/types/grants";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import "../../access/grant-read.js";
import { executeCapability } from "./execute-capability.js";
import { sendExternalMessage } from "../../connectors/external-dispatch.js";
import { resolveMessagingAccountForPlatform } from "../../routers/proposals/apply-approval.js";
import { mergeProposalRevision } from "../proposals/proposals-service.js";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import { registerMessagingExecutors } from "../../routers/proposals/executors/messaging.js";

registerMessagingExecutors();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const AGENT = randomUUID();
const SPACE = randomUUID();
const KIND = randomUUID();
const TOOL = randomUUID();
const TOM = randomUUID();
const PAUL = randomUUID(); // do not contact

const DEFAULT_KEY = {
  scopes: [{ permissions: aiDefaultCapabilities(), workspaceIds: null }],
  clientId: null,
};
const FULL_KEY = {
  scopes: [{ permissions: ["*"], workspaceIds: null }],
  clientId: null,
};

const SUBJECT = "Invoice 2026-024 (640 EUR)";
const TEXT = "Hello Tom,\n\nThe invoice 2026-024 is still open.\n\nThank you.";

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The helper reads this default, written as text in the schema, as a word:
  // every mailbox would get the same id. As the migration (0022) has it.
  await h.client!.exec(
    `alter table messaging_accounts alter column id set default gen_random_uuid()::text`
  );
  await h.client!.exec(
    `create unique index messaging_accounts_uniq on messaging_accounts (user_id, provider, external_id);
     create unique index channels_ext_uniq on channels (external_source, external_id) where external_id is not null;
     create unique index receipts_key_bucket_uniq on capability_run_receipts (idempotency_key, dedup_bucket);
     create unique index channels_external_pending_uniq on channels (user_id, external_source, context_object_id, coalesce(metadata->>'accountId', ''))
       where channel_type = 'external' and external_id is null and status = 'active';`
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,'owner@example.test','human',null), ($2,'agent@example.test','agent',$1)`,
    [OWNER, AGENT]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Money',$2,'{}'::jsonb)`,
    [SPACE, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), SPACE, OWNER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'person','Person','kind','system','pod',true,'{}'::jsonb,null)`,
    [KIND]
  );
  for (const [id, title, props] of [
    [TOM, "Tom Arbel", { email: "tom@example.test" }],
    [PAUL, "Paul Martin", { email: "paul@example.test", doNotContact: true }],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,null,$3,'person',$4,$5::jsonb,'{}'::jsonb)`,
      [id, OWNER, KIND, title, JSON.stringify(props)]
    );
  }
  await q(
    `insert into tools (id, name, kind, approved, created_by, workspace_id) values ($1,'mail','api',true,$2,null)`,
    [TOOL, OWNER]
  );
  for (const [name, kind, intent, spec, inputMap] of [
    ["messaging.send", "builtin", "send_message", null, null],
    [
      "gmail_send",
      "declarative",
      "send_message",
      { tool: "mail", method: "POST", pathTemplate: "/send" },
      { params: { to: "$to.email" } },
    ],
    [
      "unipile_publish_post",
      "declarative",
      "publish_post",
      { tool: "mail", method: "POST", pathTemplate: "/posts" },
      null,
    ],
  ] as const) {
    const id = randomUUID();
    await q(
      `insert into skills (id, user_id, name, kind, scope, status, approved, execution_mode, parameters, provider_spec, metadata, intent, input_map)
       values ($1,$2,$3,$4,'pod','active',true,'sync','{}'::jsonb,$5::jsonb,'{}'::jsonb,$6,$7::jsonb)`,
      [
        id,
        OWNER,
        name,
        kind,
        spec ? JSON.stringify(spec) : null,
        intent,
        inputMap ? JSON.stringify(inputMap) : null,
      ]
    );
    if (spec)
      await q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type) values ($1,'skill',$2,'tool',$3,'requires')`,
        [randomUUID(), id, TOOL]
      );
  }
}, 120_000);

const connector = {
  requiresAccount: () => true,
  sendMessage: async (...a: unknown[]) => {
    h.sent.push(a);
    return { messageId: "m-1" };
  },
  startChat: async (...a: unknown[]) => {
    h.sent.push(a);
    return { chatId: "chat-1", messageId: "m-1" };
  },
};

beforeEach(async () => {
  h.sent.length = 0;
  h.connector = null;
  h.broker = null;
  h.providerAsks = null;
  await h.client!.exec(
    `delete from proposals; delete from channels; delete from messaging_accounts; delete from governance_rules; delete from messages; delete from capability_run_receipts;`
  );
});

async function connectMailbox(externalId = "acc-mail") {
  h.connector = connector;
  await q(
    `insert into messaging_accounts (id, user_id, provider, external_id, display_name, status)
     values ($1,$2,'gmail',$3,$4,'connected')`,
    [randomUUID(), OWNER, externalId, `Mailbox ${externalId}`]
  );
}

/** A person's standing "this agent may run this without asking". */
const allow = (verb: string) =>
  q(
    `insert into governance_rules (id, principal_kind, agent_user_id, scope_kind, target_kind, target_pattern, verdict, created_by)
     values ($1,'agent',$2,'pod','capability',$3,'auto',$4)`,
    [randomUUID(), AGENT, verb, OWNER]
  );

const proposals = async () =>
  (
    await q<{
      id: string;
      proposal_type: string;
      status: string;
      data: Record<string, any>;
    }>(`select id, proposal_type, status, data from proposals`)
  ).rows;

async function agentRuns(
  verbId: string,
  parameters: Record<string, unknown>,
  grant: typeof DEFAULT_KEY | typeof FULL_KEY = DEFAULT_KEY,
  idempotencyKey?: string
): Promise<Record<string, any>> {
  // As the key doors run it: the key's grant, and the agent acting.
  return runWithActingAgent(AGENT, () =>
    runWithGrant(grant as never, () =>
      executeCapability({
        verbId,
        parameters,
        workspaceId: SPACE,
        userId: OWNER,
        agentUserId: AGENT,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      }).catch((err: Error) => ({ kind: "threw", message: err.message }))
    )
  ) as Promise<Record<string, any>>;
}

const mail = (to: string, over: Record<string, unknown> = {}) => ({
  to,
  provider: "email",
  subject: SUBJECT,
  content: TEXT,
  ...over,
});

/** The request filed: the whole message, addressed, and nothing sent. */
async function expectAsked(out: Record<string, any>) {
  expect(out, JSON.stringify(out)).toMatchObject({
    kind: "proposed",
    ackState: "proposed",
  });
  expect(out.reviewUrl).toContain(out.proposalId);
  const rows = await proposals();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    id: out.proposalId,
    proposal_type: "messaging.external.send",
    status: "pending",
    data: { body: TEXT, entityId: TOM },
  });
  expect(h.sent).toHaveLength(0);
  return rows[0]!;
}

for (const [key, grant] of [
  ["the default AI key", DEFAULT_KEY],
  ["a full-access agent key", FULL_KEY],
] as const) {
  describe(`messaging.send by an agent on ${key}`, () => {
    for (const [why, setUp] of [
      ["no messaging service is set up", () => undefined],
      [
        "the service is set up but no mailbox is connected",
        () => {
          h.connector = connector;
        },
      ],
    ] as const) {
      it(`${why}: the message is kept as a held request that says why`, async () => {
        setUp();
        const out = await agentRuns("messaging.send", mail(TOM), grant);
        const row = await expectAsked(out);
        expect(row.data.held).toMatchObject({
          errorClass: "no_connection",
          reason: expect.stringMatching(
            /^No Email account is connected .*not sent.*Sources/
          ),
        });
        expect(out.result.held).toEqual(row.data.held);
      });
    }

    it("no account and no tool named: says so and how to keep the message", async () => {
      const out = await agentRuns(
        "messaging.send",
        mail(TOM, { provider: undefined }),
        grant
      );
      expect(JSON.stringify(out)).toMatch(
        /Nothing was sent or kept: no messaging account is connected.*provider/
      );
      expect(await proposals()).toHaveLength(0);
    });

    it("a mailbox is connected: the send is a request, not held", async () => {
      await connectMailbox();
      const row = await expectAsked(
        await agentRuns(
          "messaging.send",
          mail(TOM, { subject: undefined }),
          grant
        )
      );
      expect(row.data.held).toBeUndefined();
    });

    it("a person allowed the verb: it is still a request with its link, never a refusal", async () => {
      await connectMailbox();
      await allow("messaging.send");
      await expectAsked(await agentRuns("messaging.send", mail(TOM), grant));
    });

    for (const allowed of [false, true]) {
      it(`the caller's own idempotency key, twice, verb ${allowed ? "allowed" : "not allowed"}: both answers are the one request, never "applied"`, async () => {
        await connectMailbox();
        if (allowed) await allow("messaging.send");
        const key = randomUUID();
        const first = await agentRuns("messaging.send", mail(TOM), grant, key);
        await expectAsked(first);
        const second = await agentRuns("messaging.send", mail(TOM), grant, key);
        await expectAsked(second);
        expect(second.proposalId).toBe(first.proposalId);
      });
    }

    it("do not contact: refused, nothing filed, with or without a mailbox or an allow", async () => {
      for (const setUp of [
        async () => undefined,
        () => connectMailbox(),
        () => allow("messaging.send"),
      ]) {
        await setUp();
        const out = await agentRuns("messaging.send", mail(PAUL), grant);
        expect(out).toMatchObject({
          kind: "error",
          errorClass: "do_not_contact",
        });
        expect(out).not.toHaveProperty("ackState");
        expect(await proposals()).toHaveLength(0);
        expect(h.sent).toHaveLength(0);
      }
    });
  });
}

const approve = async (proposalId: string) => {
  const [row] = (
    await q<Record<string, unknown>>(
      `select id, workspace_id as "workspaceId", session_id as "sessionId",
                target_type as "targetType", target_id as "targetId", proposal_type as "proposalType",
                agent_user_id as "agentUserId", data from proposals where id=$1`,
      [proposalId]
    )
  ).rows;
  return proposalExecRegistry.resolveExact("messaging.external.send")!.execute({
    proposal: row as never,
    payload: (row as { data: unknown }).data as never,
    userId: OWNER,
    input: { proposalId },
    ctx: {} as never,
    deps: {
      emitProposalReviewed: () => undefined,
      reportProposalOutcome: () => undefined,
      resolveMessagingAccountForPlatform: (
        userId: string,
        platform?: string,
        named?: string | null
      ) =>
        resolveMessagingAccountForPlatform(
          h.db as never,
          userId,
          platform,
          named
        ),
    } as never,
  });
};

describe("approving a kept message", () => {
  it("still no account: nothing is sent and the message stays pending, held", async () => {
    const out = await agentRuns("messaging.send", mail(TOM));
    await expect(approve(out.proposalId)).rejects.toThrow(/account/);
    const [row] = await proposals();
    expect(row).toMatchObject({
      status: "pending",
      data: { body: TEXT, held: { errorClass: "no_connection" } },
    });
    expect(h.sent).toHaveLength(0);
  });

  it("two mailboxes connected meanwhile: the request asks which one, nothing sent", async () => {
    const out = await agentRuns("messaging.send", mail(TOM));
    await connectMailbox();
    await connectMailbox("acc-mail-2");
    await expect(approve(out.proposalId)).rejects.toThrow(
      /Several Gmail accounts are connected \(Mailbox acc-mail, Mailbox acc-mail-2\)/
    );
    expect(h.sent).toHaveLength(0);
    expect((await proposals())[0]).toMatchObject({
      status: "pending",
      data: { held: { errorClass: "choose_account" } },
    });
  });

  it("the mailbox the message was filed for is gone and another is connected: nothing goes out from the other", async () => {
    await connectMailbox();
    const out = await agentRuns(
      "messaging.send",
      mail(TOM, { subject: undefined })
    );
    await q(`delete from messaging_accounts`);
    await connectMailbox("acc-mail-2");
    await expect(approve(out.proposalId)).rejects.toThrow(
      /no longer connected/
    );
    expect(h.sent).toHaveLength(0);
  });

  it("connecting an account sends nothing by itself; the approval sends the text shown, once", async () => {
    await connectMailbox();
    const out = await agentRuns(
      "messaging.send",
      mail(TOM, { subject: undefined })
    );
    expect(h.sent).toHaveLength(0);
    await q(
      `update entities set properties = properties || '{"gmailProviderId":"tom-id"}'::jsonb where id=$1`,
      [TOM]
    );
    await approve(out.proposalId);
    expect(h.sent).toEqual([["acc-mail", "tom-id", TEXT]]);
    await approve(out.proposalId);
    expect(h.sent).toHaveLength(1);
    expect((await proposals())[0]!.data.held).toBeUndefined();
  });

  it("a first email whose mailbox cannot carry its subject waits and says so, before and at the yes; nothing goes out without it", async () => {
    await connectMailbox();
    await q(
      `update entities set properties = properties || '{"gmailProviderId":"tom-id"}'::jsonb where id=$1`,
      [TOM]
    );
    const out = await agentRuns("messaging.send", mail(TOM));
    const row = await expectAsked(out);
    expect(row.data).toMatchObject({
      subject: SUBJECT,
      held: {
        errorClass: "no_subject",
        reason: expect.stringMatching(/cannot send a first email.*Google/),
      },
    });
    await expect(approve(out.proposalId)).rejects.toThrow(/its subject/);
    expect(h.sent).toHaveLength(0);
    expect(await proposals()).toMatchObject([
      { status: "pending", data: { held: { errorClass: "no_subject" } } },
    ]);
  });

  it("a reply through that mailbox goes out; its request and its record show no subject", async () => {
    await connectMailbox();
    const channelId = await mailConversation();
    const out = await agentRuns("messaging.send", {
      channelId,
      subject: SUBJECT,
      content: TEXT,
    });
    expect((await expectAsked(out)).data).not.toHaveProperty("subject");
    await approve(out.proposalId);
    expect(wentOut()).toEqual([{ from: "acc-mail", text: TEXT }]);
    const kept = await q<{ metadata: Record<string, unknown> }>(
      `select metadata from messages`
    );
    expect(kept.rows).toHaveLength(1);
    expect(kept.rows[0]!.metadata).not.toHaveProperty("subject");
  });
});

describe("the tools' own send verbs ask as before", () => {
  for (const verb of ["gmail_send", "unipile_publish_post"]) {
    it(`${verb}: a request, nothing sent`, async () => {
      const out = await agentRuns(verb, {
        to: "tom@example.test",
        subject: SUBJECT,
        body: TEXT,
      });
      expect(out.kind, JSON.stringify(out)).toBe("proposed");
      expect(h.sent).toHaveLength(0);
    });
  }

  it('gmail_send allowed, but the provider call\'s own gate asks: the answer is that request, twice, never "applied"', async () => {
    await allow("gmail_send");
    // A request this pod really holds.
    const held = await agentRuns("messaging.send", mail(TOM));
    h.providerAsks = held.proposalId as string;
    const params = { to: "tom@example.test", subject: SUBJECT, body: TEXT };
    const key = randomUUID();
    for (const k of [undefined, key, key]) {
      const out = await agentRuns("gmail_send", params, DEFAULT_KEY, k);
      expect(out, JSON.stringify(out)).toMatchObject({
        kind: "proposed",
        ackState: "proposed",
        proposalId: h.providerAsks,
      });
      expect(out.reviewUrl).toContain(h.providerAsks);
    }
    expect(h.sent).toHaveLength(0);
  });

  it("a public post stays a request even when a person allowed the verb", async () => {
    await allow("unipile_publish_post");
    const out = await agentRuns("unipile_publish_post", { text: TEXT });
    expect(out.kind, JSON.stringify(out)).toBe("proposed");
    expect(h.sent).toHaveLength(0);
  });
});

/** Everything the faked provider was handed: which account, which text. */
const wentOut = () =>
  (h.sent as unknown[][]).map((a) => ({ from: a[0], text: a[a.length - 1] }));

const pending = async () =>
  (await proposals()).filter((p) => p.status === "pending");

/** A person already in conversation by email, so an approval can go out. */
async function mailConversation(accountId?: string) {
  const id = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, scope, status, title, external_source, external_id, external_channel_id, context_object_type, context_object_id, metadata)
     values ($1,$2,'external','pod','active','Tom Arbel','gmail','chat-tom','chat-tom','entity',$3,$4::jsonb)`,
    [id, OWNER, TOM, JSON.stringify(accountId ? { accountId } : {})]
  );
  return id;
}

describe("two accounts: the message goes out from the one chosen, or not at all", () => {
  it("none chosen: the request asks which, naming them; the choice replaces it and is the one used", async () => {
    await connectMailbox("acc-a");
    await connectMailbox("acc-b");
    const channelId = await mailConversation();
    const ask = { channelId, subject: SUBJECT, content: TEXT };
    const first = await agentRuns("messaging.send", ask);
    const row = await expectAsked(first);
    expect(row.data.held).toMatchObject({
      errorClass: "choose_account",
      reason: expect.stringMatching(
        /Several Gmail .*Mailbox acc-a, Mailbox acc-b/
      ),
    });
    expect(JSON.stringify(first)).not.toMatch(/No Email account/);
    await expect(approve(first.proposalId)).rejects.toThrow(/Several Gmail/);
    expect(wentOut()).toEqual([]);

    const second = await agentRuns("messaging.send", {
      ...ask,
      accountId: "acc-b",
    });
    expect(second.result.note).toMatch(/takes the place/);
    const open = await pending();
    expect(open.map((p) => p.id)).toEqual([second.proposalId]);
    expect(open[0]!.data).toMatchObject({ accountId: "acc-b" });
    expect(open[0]!.data.held).toBeUndefined();
    await approve(second.proposalId);
    expect(wentOut()).toEqual([{ from: "acc-b", text: TEXT }]);
  });

  it("asked again for another mailbox: the waiting request is replaced, never sent from the first", async () => {
    await connectMailbox("acc-a");
    await connectMailbox("acc-b");
    const channelId = await mailConversation();
    const ask = { channelId, subject: SUBJECT, content: TEXT };
    const a = await agentRuns("messaging.send", { ...ask, accountId: "acc-a" });
    const b = await agentRuns("messaging.send", { ...ask, accountId: "acc-b" });
    expect(b.proposalId).not.toBe(a.proposalId);
    expect((await pending()).map((p) => p.id)).toEqual([b.proposalId]);
    await approve(b.proposalId);
    expect(wentOut()).toEqual([{ from: "acc-b", text: TEXT }]);
  });
});

describe("one request per conversation", () => {
  it("the same person: the same text is still waiting, a new one updates the request; two approvals send the newest once", async () => {
    await connectMailbox();
    const channelId = await mailConversation();
    const ask = (content: string) =>
      agentRuns("messaging.send", { channelId, subject: SUBJECT, content });
    const first = await ask("First text");
    const same = await ask("First text");
    expect(same.proposalId).toBe(first.proposalId);
    expect(same.result.note).toMatch(/still waiting/);
    const newer = await ask("Newer text");
    expect(newer.proposalId).toBe(first.proposalId);
    expect(newer.result.note).toMatch(/now holds this text/);
    expect(await proposals()).toHaveLength(1);
    await approve(first.proposalId);
    await approve(first.proposalId);
    expect(wentOut()).toEqual([{ from: "acc-mail", text: "Newer text" }]);
  });

  it("a person edited it: the assistant's next text does not touch their words, and the yes sends theirs", async () => {
    await connectMailbox();
    const channelId = await mailConversation();
    const ask = (content: string) =>
      agentRuns("messaging.send", { channelId, subject: SUBJECT, content });
    const first = await ask("Assistant's text");
    await mergeProposalRevision({
      proposalId: first.proposalId,
      patch: { kind: "envelope", fields: { body: "The person's own words" } },
      actorId: OWNER,
    });
    const next = await ask("Assistant's second text");
    expect(next.proposalId).toBe(first.proposalId);
    expect(next.result.note).toMatch(/their text stays/);
    expect(await proposals()).toHaveLength(1);
    await approve(first.proposalId);
    expect(wentOut()).toEqual([
      { from: "acc-mail", text: "The person's own words" },
    ]);
  });

  it("one person, another mailbox by name of the person: still one request, for the new mailbox", async () => {
    await connectMailbox("acc-a");
    await connectMailbox("acc-b");
    const a = await agentRuns(
      "messaging.send",
      mail(TOM, { accountId: "acc-a" })
    );
    const b = await agentRuns(
      "messaging.send",
      mail(TOM, { accountId: "acc-b" })
    );
    expect(b.proposalId).not.toBe(a.proposalId);
    const open = await pending();
    expect(open.map((p) => p.id)).toEqual([b.proposalId]);
    expect(open[0]!.data).toMatchObject({ accountId: "acc-b" });
  });

  const reply = (body: string, accountId: string) =>
    runWithGrant(FULL_KEY as never, () =>
      sendExternalMessage({
        threadId: "thread-1",
        accountId,
        body,
        userId: OWNER,
        agentUserId: AGENT,
        workspaceId: SPACE,
      })
    );

  it("a reply to a bare thread: one request, the named account kept through the update, sent once from it", async () => {
    await connectMailbox("acc-a");
    await connectMailbox("acc-b");
    const first = await reply("First text", "acc-b");
    expect(first).toMatchObject({ success: false, proposed: true });
    const same = await reply("First text", "acc-b");
    expect(same).toMatchObject({
      proposalId: first.proposalId,
      waiting: "unchanged",
    });
    const newer = await reply("Newer text", "acc-b");
    expect(newer).toMatchObject({
      proposalId: first.proposalId,
      waiting: "updated",
    });
    expect((await proposals()).map((p) => p.data)).toMatchObject([
      { body: "Newer text", accountId: "acc-b" },
    ]);
    await approve(first.proposalId!);
    await approve(first.proposalId!);
    expect(wentOut()).toEqual([{ from: "acc-b", text: "Newer text" }]);
  });

  it("an AI post waiting for the same thread is not touched by a reply", async () => {
    await connectMailbox("acc-b");
    const post = await reply("The AI post", "acc-b");
    await q(
      `update proposals set data = data || '{"delivery":{"postId":"p1"}}'::jsonb where id = $1`,
      [post.proposalId]
    );
    const answer = await reply("A reply", "acc-b");
    expect(answer.proposalId).not.toBe(post.proposalId);
    expect((await pending()).map((p) => p.data.body).sort()).toEqual([
      "A reply",
      "The AI post",
    ]);
  });

  it("the thread's named account is gone: the approval sends nothing from the other one", async () => {
    await connectMailbox("acc-a");
    await connectMailbox("acc-b");
    const out = await reply("Text", "acc-b");
    await q(`delete from messaging_accounts where external_id = 'acc-b'`);
    await expect(approve(out.proposalId!)).rejects.toThrow();
    expect(wentOut()).toEqual([]);
  });
});

it("the tool's messages are not enabled: the refusal hands over the enable request", async () => {
  await connectMailbox();
  const id = randomUUID();
  await q(
    `insert into tools (id, name, kind, approved, created_by, workspace_id, credential_ref) values ($1,'gmail messages','api',false,$2,null,'messaging://gmail')`,
    [id, OWNER]
  );
  try {
    const out = await agentRuns("messaging.send", mail(TOM));
    expect(out.kind, JSON.stringify(out)).toBe("error");
    expect(out.enableProposal, JSON.stringify(out)).toMatchObject({
      originalActionRan: false,
    });
    expect(h.sent).toEqual([]);
  } finally {
    await q(`delete from tools where id = $1`, [id]);
  }
});

describe("an automation that cannot send", () => {
  const AUTOMATION = randomUUID();
  async function run(content: string, to: string = TOM) {
    // Each run has its own session, stamped with its automation.
    const sessionId = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, metadata) values ($1,$2,$3::jsonb)`,
      [sessionId, OWNER, JSON.stringify({ automationId: AUTOMATION })]
    );
    return (await executeCapability({
      verbId: "messaging.send",
      parameters: mail(to, { content }),
      workspaceId: SPACE,
      userId: OWNER,
      automationRun: { sessionId, agentUserId: null, authorAgentUserId: AGENT },
    })) as Record<string, any>;
  }

  it("run after run for one person: ONE request, holding the newest text, or still waiting", async () => {
    const first = await run("Monday");
    expect(first).toMatchObject({ kind: "proposed" });
    const again = await run("Monday");
    expect(again.result.note).toMatch(/still waiting/);
    const next = await run("Tuesday");
    expect(next.proposalId).toBe(first.proposalId);
    const rows = await proposals();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.data).toMatchObject({
      body: "Tuesday",
      held: { errorClass: "no_connection" },
    });
  });

  it("do not contact: the answer is the refusal, never a run, also when the verb is allowed", async () => {
    for (const setUp of [
      async () => undefined,
      () => allow("messaging.send"),
      // Approved for everybody: the verb runs, and its own door refuses.
      () =>
        q(`update skills set approved = true where name = 'messaging.send'`),
    ]) {
      await setUp();
      expect(await run("Hello", PAUL)).toMatchObject({
        kind: "error",
        errorClass: "do_not_contact",
      });
    }
    expect(await proposals()).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it("at its limit of waiting messages it files no more and says it is blocked", async () => {
    await run("One");
    const [session] = (
      await q<{ session_id: string }>(`select session_id from proposals`)
    ).rows;
    for (let i = 0; i < 49; i++)
      await q(
        `insert into proposals (id, proposal_type, target_type, target_id, status, data, session_id) values ($1,'messaging.external.send','messaging',$2,'pending','{}'::jsonb,$3)`,
        [randomUUID(), randomUUID(), session!.session_id]
      );
    const out = await run("One more");
    expect(out.kind, JSON.stringify(out)).toBe("error");
    expect(out.message).toMatch(/limit of 50 .*blocked and files no more/);
    expect(await proposals()).toHaveLength(50);
    expect(h.sent).toHaveLength(0);
  });
});

it("a service's own answer that only looks like a request is not reported as one", async () => {
  await allow("gmail_send");
  h.providerAsks = randomUUID(); // no such request on this pod
  const out = await agentRuns("gmail_send", { to: "tom@example.test" });
  expect(out.kind, JSON.stringify(out)).toBe("run");
});

/**
 * Email through the person's own Google mailboxes, on a faked connection
 * service that keeps every mail it was handed and from which mailbox.
 */
describe("an email through the person's Google mailbox", () => {
  const COLLEAGUE = randomUUID();
  const SEND = "https://www.googleapis.com/auth/gmail.send";
  type Box = {
    id: string;
    userId: string;
    address: string | null;
    scopes: string[] | null;
  };
  let boxes: Box[] = [];
  let mails: Array<{ from: string; to: string; subject: string; text: string }>;
  /** What Gmail answers a send with, after it kept the mail or not. */
  let answer: "ok" | "lost" | "no right" = "ok";

  const decode = (raw: string) => {
    const mail = Buffer.from(raw, "base64url").toString("utf8");
    const cut = mail.indexOf("\r\n\r\n");
    const head = mail.slice(0, cut).replace(/\r\n /g, " ");
    const header = (n: string) =>
      new RegExp(`^${n}: (.*)$`, "m").exec(head)?.[1]?.trim() ?? "";
    return {
      to: header("To"),
      subject: header("Subject")
        .split(" =?")
        .map((w, i) => (i ? `=?${w}` : w))
        .map((w) => {
          const m = /^=\?UTF-8\?B\?(.*)\?=$/.exec(w);
          return m ? Buffer.from(m[1]!, "base64").toString("utf8") : w;
        })
        .join(""),
      text: Buffer.from(mail.slice(cut).replace(/\s/g, ""), "base64")
        .toString("utf8")
        .replace(/\r\n/g, "\n"),
    };
  };

  beforeEach(async () => {
    boxes = [];
    mails = [];
    answer = "ok";
    await q(
      `insert into tools (id, name, kind, approved, created_by, workspace_id, credential_ref, config)
       select gen_random_uuid(),'google','provider',true,$1,null,'nango://google','{}'::jsonb
        where not exists (select 1 from tools where credential_ref = 'nango://google')`,
      [OWNER]
    );
    await q(
      `update entities set properties = '{"email":"tom@example.test"}'::jsonb where id = $1`,
      [TOM]
    );
    const mine = (userId: string) => boxes.filter((b) => b.userId === userId);
    h.broker = {
      listConnectionsResult: async (userId: string) => ({
        ok: true,
        connections: mine(userId).map((b) => ({
          connectionId: b.id,
          provider: "google",
          userId,
          createdAt: null,
        })),
      }),
      getConnectionResult: async (userId: string, _k: string, id: string) => {
        const b = mine(userId).find((x) => x.id === id);
        return {
          ok: true,
          connection: b
            ? {
                connectionId: id,
                provider: "google",
                userId,
                createdAt: null,
                grantedScopes: b.scopes,
              }
            : null,
        };
      },
      proxyRequest: async (p: {
        userId: string;
        connectionId: string;
        method: string;
        path: string;
        body?: { raw: string; threadId?: string };
      }) => {
        const box = mine(p.userId).find((b) => b.id === p.connectionId);
        if (!box) throw new Error("not this person's connection");
        const ok = (body: unknown) => ({ status: 200, headers: {}, body });
        if (p.path.endsWith("/profile") || p.path.endsWith("/userinfo"))
          return box.address && p.path.endsWith("/userinfo")
            ? ok({ email: box.address })
            : { status: 403, headers: {}, body: {} };
        if (p.method === "GET")
          return ok({
            messages: [
              {
                payload: {
                  headers: [
                    { name: "Subject", value: "Devis" },
                    { name: "Message-ID", value: "<m0@example.test>" },
                  ],
                },
              },
            ],
          });
        if (answer === "no right")
          return {
            status: 403,
            headers: {},
            body: {
              error: {
                message: "Request had insufficient authentication scopes.",
              },
            },
          };
        mails.push({ from: box.address!, ...decode(p.body!.raw) });
        if (answer === "lost") throw new Error("socket hang up");
        return ok({
          id: `gm-${mails.length}`,
          threadId: p.body!.threadId ?? `thread-${mails.length}`,
        });
      },
    };
  });

  const box = (id: string, over: Partial<Box> = {}): Box => ({
    id,
    userId: OWNER,
    address: `${id}@owner.test`,
    scopes: [SEND],
    ...over,
  });
  const ACCENTS = "Relance : facture 2026-024 échue (640 €)";
  const ask = (over: Record<string, unknown> = {}) =>
    agentRuns("messaging.send", mail(TOM, { subject: ACCENTS, ...over }));

  it("the first email: the request shows sender, address, subject and text; the yes sends exactly that, once, recorded once", async () => {
    boxes = [box("main")];
    await allow("messaging.send");
    const out = await ask();
    const row = await expectAsked(out);
    expect(row.data).toMatchObject({
      accountId: "main",
      fromAddress: "main@owner.test",
      toAddress: "tom@example.test",
      subject: ACCENTS,
      body: TEXT,
      summary:
        "Send an email to Tom Arbel <tom@example.test> from main@owner.test",
    });
    expect(row.data.held).toBeUndefined();
    expect(mails).toEqual([]);
    await approve(out.proposalId);
    await approve(out.proposalId);
    expect(mails).toEqual([
      {
        from: "main@owner.test",
        to: "tom@example.test",
        subject: ACCENTS,
        text: TEXT,
      },
    ]);
    const kept = await q(
      `select content, external_message_id, external_source, metadata from messages`
    );
    expect(kept.rows).toMatchObject([
      {
        content: TEXT,
        external_message_id: "gm-1",
        external_source: "gmail",
        metadata: { subject: ACCENTS, accountId: "main" },
      },
    ]);
  });

  it("every email asks, the second one too, whatever is allowed", async () => {
    boxes = [box("main")];
    await allow("messaging.send");
    await allow("messaging://gmail");
    await q(
      `insert into tools (id, name, kind, approved, created_by, workspace_id, credential_ref) values (gen_random_uuid(),'messaging.gmail','api',true,$1,null,'messaging://gmail')`,
      [OWNER]
    );
    await allow("messaging.gmail");
    try {
      await approve((await ask()).proposalId);
      const second = await ask({ subject: undefined, content: "Encore" });
      expect(second.kind, JSON.stringify(second)).toBe("proposed");
      expect(mails).toHaveLength(1);
      const open = await pending();
      expect(open[0]!.data).toMatchObject({ subject: "Re: Devis" });
      await approve(second.proposalId);
      expect(mails[1]).toMatchObject({ subject: "Re: Devis", text: "Encore" });
    } finally {
      await q(`delete from tools where credential_ref = 'messaging://gmail'`);
    }
  });

  it("the answer is lost right after the send: the mail is not sent a second time", async () => {
    boxes = [box("main")];
    const out = await ask();
    answer = "lost";
    await expect(approve(out.proposalId)).rejects.toThrow();
    answer = "ok";
    await expect(approve(out.proposalId)).rejects.toThrow();
    expect(mails).toHaveLength(1);
  });

  it("the mailboxes cannot be read: it says so in plain words, before and at the yes, and the request can be approved again", async () => {
    boxes = [box("main")];
    const broker = h.broker as Record<string, unknown>;
    const { listConnectionsResult } = broker;
    const down = async () => ({ ok: false, error: "select secret from t" });

    broker.listConnectionsResult = down;
    const early = await ask();
    expect(early).toMatchObject({ kind: "error", errorClass: "transient" });
    expect(early.message).toMatch(/^Nothing was sent or kept: .*Run it again/);
    expect(await proposals()).toEqual([]);

    broker.listConnectionsResult = listConnectionsResult;
    const out = await ask();
    broker.listConnectionsResult = down;
    const failed = await approve(out.proposalId).catch((e: Error) => e);
    expect((failed as Error).message).toMatch(/request is kept/);
    for (const text of [early.message, (failed as Error).message])
      expect(text).not.toMatch(/select/);
    expect(mails).toEqual([]);

    broker.listConnectionsResult = listConnectionsResult;
    await approve(out.proposalId);
    expect(mails).toHaveLength(1);
  });

  it("a colleague's mailbox is never listed, offered or used", async () => {
    boxes = [box("theirs", { userId: COLLEAGUE })];
    const out = await ask();
    expect(out.result.held).toMatchObject({ errorClass: "no_connection" });
    const named = await ask({ accountId: "theirs" });
    expect(JSON.stringify(named)).toMatch(/not one of your connected accounts/);
    await expect(approve(out.proposalId)).rejects.toThrow();
    expect(mails).toEqual([]);
  });

  it("two mailboxes: the request asks which; the one named is shown and used", async () => {
    boxes = [box("one"), box("two")];
    const first = await ask();
    expect(first.result.held).toMatchObject({
      errorClass: "choose_account",
      reason: expect.stringMatching(/one@owner\.test, two@owner\.test/),
    });
    await expect(approve(first.proposalId)).rejects.toThrow();
    const second = await ask({ accountId: "two" });
    expect((await pending()).map((p) => p.data)).toMatchObject([
      { fromAddress: "two@owner.test" },
    ]);
    await approve(second.proposalId);
    expect(mails.map((m) => m.from)).toEqual(["two@owner.test"]);
  });

  it("the mailbox of the request is gone by the yes: nothing goes out from the other", async () => {
    boxes = [box("one"), box("two")];
    const out = await ask({ accountId: "two" });
    boxes = [box("one")];
    await expect(approve(out.proposalId)).rejects.toThrow(
      /no longer connected/
    );
    expect(mails).toEqual([]);
    expect((await pending())[0]!.data.held).toMatchObject({
      errorClass: "choose_account",
    });
  });

  it("connected without the right to send: says so, before and at the send", async () => {
    boxes = [
      box("main", { scopes: ["https://www.googleapis.com/auth/calendar"] }),
    ];
    const out = await ask();
    expect(out.result.held).toMatchObject({
      errorClass: "no_send_right",
      reason: expect.stringMatching(/not allowed to send mail/),
    });
    await h.client!.exec(
      `delete from proposals; delete from messaging_accounts`
    );
    boxes = [box("main", { scopes: null })];
    const unknown = await ask();
    expect(unknown.result.held).toBeUndefined();
    answer = "no right";
    await expect(approve(unknown.proposalId)).rejects.toThrow(
      /not allowed to send mail/
    );
    expect((await pending())[0]!.data.held).toMatchObject({
      errorClass: "no_send_right",
    });
    answer = "ok";
    await approve(unknown.proposalId);
    expect(mails).toHaveLength(1);
  });

  it("a mailbox whose address Google does not give sends nothing, whoever says yes; once it does, the request shows it and asks again", async () => {
    boxes = [box("main", { address: null })];
    const out = await ask();
    expect(out.result.held).toMatchObject({ errorClass: "no_sender" });
    await expect(approve(out.proposalId)).rejects.toThrow(/read its address/);
    expect(mails).toEqual([]);

    boxes = [box("main")];
    await expect(approve(out.proposalId)).rejects.toThrow(
      /from main@owner\.test to tom@example\.test\. Approve it again/
    );
    expect(mails).toEqual([]);
    const [row] = await pending();
    expect(row!.data).toMatchObject({
      fromAddress: "main@owner.test",
      toAddress: "tom@example.test",
      subject: ACCENTS,
    });
    expect(row!.data.held).toBeUndefined();
    const [{ n }] = (
      await q<{ n: number }>(
        `select jsonb_array_length(revision_history) as n from proposals`
      )
    ).rows as [{ n: number }];
    expect(n).toBe(1);
    await approve(out.proposalId);
    expect(mails.map((m) => m.from)).toEqual(["main@owner.test"]);
  });

  it("kept while no mailbox was connected: after connecting, the first yes only shows the sender, the second sends", async () => {
    const out = await ask();
    expect(out.result.held).toMatchObject({ errorClass: "no_connection" });
    boxes = [box("main")];
    await expect(approve(out.proposalId)).rejects.toThrow(/Approve it again/);
    expect(mails).toEqual([]);
    await approve(out.proposalId);
    expect(mails).toHaveLength(1);
  });

  it("a mailbox connected another way beside it: the first email waits for Google, then goes out from there", async () => {
    await connectMailbox();
    const out = await ask();
    expect(out.result.held).toMatchObject({ errorClass: "no_subject" });
    boxes = [box("main")];
    await expect(approve(out.proposalId)).rejects.toThrow(
      /from main@owner\.test .*Approve it again/
    );
    expect(mails).toEqual([]);
    await approve(out.proposalId);
    expect(mails).toMatchObject([
      { from: "main@owner.test", subject: ACCENTS },
    ]);
    expect(h.sent).toHaveLength(0);
  });

  it("the address: none, several, a changed one, or one that is not theirs never sends", async () => {
    boxes = [box("main")];
    const record = (email: string | null) =>
      q(`update entities set properties = $2::jsonb where id = $1`, [
        TOM,
        JSON.stringify(email ? { email } : {}),
      ]);
    await record(null);
    expect((await ask()).result.held).toMatchObject({
      errorClass: "choose_address",
      reason: expect.stringMatching(/no email address/),
    });
    await record("tom@example.test, tom@home.test");
    expect((await ask()).result.held).toMatchObject({
      reason: expect.stringMatching(/tom@example\.test, tom@home\.test/),
    });
    const wrong = await ask({ address: "someone@else.test" });
    expect(wrong).toMatchObject({ kind: "error", errorClass: "validation" });
    const chosen = await ask({ address: "tom@home.test" });
    expect((await pending()).map((p) => p.data)).toMatchObject([
      { toAddress: "tom@home.test" },
    ]);
    await record("tom@new.test");
    await expect(approve(chosen.proposalId)).rejects.toThrow(
      /no longer on Tom Arbel's record/
    );
    expect(mails).toEqual([]);
    const again = await ask();
    await approve(again.proposalId);
    expect(mails.map((m) => m.to)).toEqual(["tom@new.test"]);
  });

  it("a record its owner does not read has no address for them, asked for or approved", async () => {
    boxes = [box("main")];
    const before = await ask();
    const [was] = (
      await q<{ user_id: string; workspace_id: string | null }>(
        `select user_id, workspace_id from entities where id = $1`,
        [TOM]
      )
    ).rows;
    const place = (userId: string, workspaceId: string | null) =>
      q(`update entities set user_id = $2, workspace_id = $3 where id = $1`, [
        TOM,
        userId,
        workspaceId,
      ]);
    await place(COLLEAGUE, randomUUID());
    try {
      await expect(approve(before.proposalId)).rejects.toThrow(
        /no longer on this person's record/
      );
      expect(mails).toEqual([]);
      await h.client!.exec(`delete from proposals; delete from channels`);
      const send = { channelId: await mailConversation(), content: TEXT };
      // The default key asks only for a person it reads: refused, not filed.
      const refused = await agentRuns("messaging.send", send);
      expect(refused).toMatchObject({
        kind: "error",
        errorClass: "permission",
      });
      expect(await proposals()).toEqual([]);
      // A key that may send reaches the address, and finds none.
      const out = await agentRuns("messaging.send", send, FULL_KEY);
      expect(out.result?.held, JSON.stringify(out)).toMatchObject({
        errorClass: "choose_address",
        reason: expect.stringMatching(/no email address on this person's/),
      });
      expect(JSON.stringify([refused, out])).not.toMatch(/tom@example/);
      expect(mails).toEqual([]);
    } finally {
      await place(was!.user_id, was!.workspace_id);
    }
  });

  it("a first email without a subject is not filed; the answer says what to add", async () => {
    boxes = [box("main")];
    const out = await ask({ subject: undefined });
    expect(out).toMatchObject({ kind: "error", errorClass: "validation" });
    expect(out.message).toMatch(/needs a subject/);
    expect(await proposals()).toEqual([]);
  });

  it("do not contact: refused, no request, no mail", async () => {
    boxes = [box("main")];
    await allow("messaging.send");
    const out = await agentRuns("messaging.send", mail(PAUL));
    expect(out).toMatchObject({ kind: "error", errorClass: "do_not_contact" });
    expect(await proposals()).toEqual([]);
    expect(mails).toEqual([]);
  });
});
