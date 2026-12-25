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
        state.db = drizzle(client, { schema });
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
    workerAutomationOfSession: async () => null,
  };
});
vi.mock("../../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMessagingConnector: async () => h.connector,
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
      `insert into proposals (id, proposed_by_user_id, created_by, workspace_id, target_type, target_id, proposal_type, status, data, agent_user_id, governance_reason, subject_user_id, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9,$10,$2,now(),now())`,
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
      ]
    );
    return { id };
  },
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { runWithActingAgent, runWithGrant } from "@synap/database";
import { aiDefaultCapabilities } from "@synap-core/types/grants";
import "../../access/grant-read.js";
import { executeCapability } from "./execute-capability.js";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import { registerMessagingExecutors } from "../../routers/proposals/executors/messaging.js";

registerMessagingExecutors();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t)
      ? t.replace(/\(.*\)/, "")
      : t.endsWith("[]")
        ? t
        : "text";
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const d = (c as unknown as { default?: unknown }).default;
    const def = ["created_at", "updated_at", "timestamp"].includes(c.name)
      ? " default now()"
      : typeof d === "boolean" || typeof d === "number"
        ? ` default ${d}`
        : typeof d === "string" && !d.includes("(")
          ? ` default '${d.replace(/'/g, "''")}'`
          : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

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
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  await h.client!.exec(
    `create unique index channels_ext_uniq on channels (external_source, external_id) where external_id is not null;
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
  h.providerAsks = null;
  await h.client!.exec(
    `delete from proposals; delete from channels; delete from messaging_accounts; delete from governance_rules; delete from messages; delete from capability_run_receipts;`
  );
});

async function connectMailbox(externalId = "acc-mail") {
  h.connector = connector;
  await q(
    `insert into messaging_accounts (id, user_id, provider, external_id, display_name, status)
     values ($1,$2,'email',$3,'Owner mailbox','connected')`,
    [randomUUID(), OWNER, externalId]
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
    data: { body: TEXT, subject: SUBJECT, entityId: TOM, provider: "email" },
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
        await agentRuns("messaging.send", mail(TOM), grant)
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

describe("approving a kept message", () => {
  const approve = async (proposalId: string) => {
    const [row] = (
      await q<Record<string, unknown>>(
        `select id, workspace_id as "workspaceId", session_id as "sessionId",
                target_type as "targetType", target_id as "targetId", proposal_type as "proposalType",
                agent_user_id as "agentUserId", data from proposals where id=$1`,
        [proposalId]
      )
    ).rows;
    return proposalExecRegistry
      .resolveExact("messaging.external.send")!
      .execute({
        proposal: row as never,
        payload: (row as { data: unknown }).data as never,
        userId: OWNER,
        input: { proposalId },
        ctx: {} as never,
        deps: {
          emitProposalReviewed: () => undefined,
          reportProposalOutcome: () => undefined,
        } as never,
      });
  };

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

  it("two mailboxes connected meanwhile: never told that none is, nothing sent, not held", async () => {
    const out = await agentRuns("messaging.send", mail(TOM));
    await connectMailbox();
    await connectMailbox("acc-mail-2");
    await expect(approve(out.proposalId)).rejects.toThrow(
      /Several Email accounts/
    );
    expect(h.sent).toHaveLength(0);
  });

  it("the mailbox the message was filed for is gone and another is connected: nothing goes out from the other", async () => {
    await connectMailbox();
    const out = await agentRuns("messaging.send", mail(TOM));
    await q(`delete from messaging_accounts`);
    await connectMailbox("acc-mail-2");
    await expect(approve(out.proposalId)).rejects.toThrow(
      /no longer connected/
    );
    expect(h.sent).toHaveLength(0);
  });

  it("connecting an account sends nothing by itself; the approval sends the text shown, once", async () => {
    const out = await agentRuns("messaging.send", mail(TOM));
    await connectMailbox();
    expect(h.sent).toHaveLength(0);
    await q(
      `update entities set properties = properties || '{"emailProviderId":"tom-id"}'::jsonb where id=$1`,
      [TOM]
    );
    await approve(out.proposalId);
    expect(h.sent).toEqual([["acc-mail", "tom-id", TEXT]]);
    await approve(out.proposalId);
    expect(h.sent).toHaveLength(1);
    expect((await proposals())[0]!.data.held).toBeUndefined();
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
    h.providerAsks = randomUUID();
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
