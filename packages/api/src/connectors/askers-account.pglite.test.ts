/**
 * An approved request keeps its asker's account (`askers-account.ts`).
 *
 * Two people share a space. Claire asks through each door that files a run
 * request, on PGlite: the REAL dispatcher files it, the REAL approval executor
 * replays it as the person who approves. The broker is stubbed with one account
 * per person and records the account each call went out from.
 *
 * Also stubbed: the vault's decrypt, the outward HTTP of a vault key, the
 * insert's notification plumbing (the row is real), the event log.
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
    /** The broker account, or the vault key, each call went out with. */
    sentFrom: [] as string[],
    /** The message sends handed to the provider. */
    messages: [] as unknown[],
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
  };
  return state;
});

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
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
vi.mock("./index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMessagingConnector: async () => ({
    requiresAccount: () => true,
    sendMessage: async (...a: unknown[]) => {
      h.messages.push(a);
      return { messageId: "m-1" };
    },
  }),
  resolveBroker: async () => ({
    ok: true,
    broker: {
      listConnectionsResult: async (userId: string) => ({
        ok: true,
        connections: [
          {
            provider: "mail",
            connectionId: `account-of-${userId}`,
            createdAt: new Date(),
          },
        ],
      }),
      getConnectionResult: async () => ({ ok: true, connection: null }),
      proxyRequest: async (req: { connectionId: string }) => {
        h.sentFrom.push(req.connectionId);
        return { status: 200, headers: {}, body: { ok: true } };
      },
    },
  }),
}));
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined),
    getBoss: () => ({ send: async () => null }),
  };
});
vi.mock("../utils/ai-feedback-events.js", () => ({
  emitAiDecision: async () => undefined,
}));
vi.mock("../utils/vault-resolver.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveVaultSecret: async (id: string) => id,
}));
vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: async (_url: string, init: RequestInit = {}) => {
    h.sentFrom.push(new Headers(init.headers).get("authorization") ?? "");
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  },
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The columns the real door writes (`createPendingProposalRow`).
  createPendingProposal: async (input: Record<string, unknown>) => {
    const id = randomUUID();
    await h.client!.query(
      `insert into proposals (id, created_by, workspace_id, target_type, target_id, proposal_type, status, data, agent_user_id, subject_user_id, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,'pending',($7::jsonb || '{"actsWithAccountOf":null}'::jsonb),$8,$9,now(),now())`,
      [
        id,
        input.createdBy ?? input.agentUserId ?? input.userId,
        input.workspaceId ?? null,
        input.targetType,
        input.targetId,
        input.proposalType,
        JSON.stringify(input.data ?? {}),
        input.agentUserId ?? null,
        input.userId,
      ]
    );
    return { id };
  },
}));

import {
  runAsApprovedRequest,
  runWithActingAgent,
  runWithGrant,
} from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import "../access/grant-read.js";
import { proposalExecRegistry } from "../routers/proposals/execution-registry.js";
import { registerCapabilityExecutors } from "../routers/proposals/executors/capability.js";
import { registerMessagingExecutors } from "../routers/proposals/executors/messaging.js";
import { executeCapability } from "../services/capabilities/execute-capability.js";
import { buildSkillBridges } from "../services/skills/run-skill-in-sandbox.js";
import { approvedRequestOf } from "../services/proposals/approved-request.js";
import { triggerProviderAction } from "./external-dispatch.js";

registerCapabilityExecutors();
registerMessagingExecutors();

// Read in a failure as "account-of-bob", so it says whose account was used.
const CLAIRE = "claire";
const BOB = "bob";
/** Claire's AI, and one that acts as itself and answers to Bob. */
const CLAIRES_AI = "ai-of-claire";
const BOBS_OWN_AI = "ai-of-bob";
const SPACE = randomUUID();
const CAPABILITY = randomUUID();
const TOOLS = {
  mail: randomUUID(),
  shared: randomUUID(),
  personal: randomUUID(),
};
const TEAM_KEY = randomUUID();
const KEY_OF = { [CLAIRE]: randomUUID(), [BOB]: randomUUID() };
const MAIL_VERB = randomUUID();

const FOR_CLAIRE =
  /This was asked with Claire's account, so nothing was sent\. Claire can approve it, or you can ask for it yourself/;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index receipts_key_bucket_uniq on capability_run_receipts (idempotency_key, dedup_bucket);`
  );
  await q(
    `insert into users (id, email, name, user_type, created_by_user_id) values
       ($1,'claire@example.test','Claire','human',null),
       ($2,'bob@example.test','Bob','human',null),
       ($3,'ai-c@example.test','AI','agent',$1),
       ($4,'ai-b@example.test','AI','agent',$2)`,
    [CLAIRE, BOB, CLAIRES_AI, BOBS_OWN_AI]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Shared',$2,'{}'::jsonb)`,
    [SPACE, BOB]
  );
  // Claire is a plain member of the space, Bob its owner.
  for (const [person, role] of [
    [CLAIRE, "editor"],
    [BOB, "owner"],
  ] as const) {
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), person]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), SPACE, person, role]
    );
    await q(
      `insert into secrets (id, user_id, name, capability_id, context_type, context_id) values ($1,$2,'my key',$3,'participant',$2)`,
      [KEY_OF[person], person, CAPABILITY]
    );
  }
  await q(
    `insert into secrets (id, user_id, name, is_pod_wide) values ($1,$2,'team key',true)`,
    [TEAM_KEY, BOB]
  );
  for (const [name, ref, binding] of [
    ["mail", "nango://mail", "static"],
    ["shared", `vault://${TEAM_KEY}`, "static"],
    ["personal", `vault://${TEAM_KEY}`, "per_user"],
  ] as const) {
    await q(
      `insert into tools (id, name, kind, approved, created_by, workspace_id, credential_ref, auth_binding, config)
       values ($1,$2,'provider',true,$3,null,$4,$5,'{"baseUrl":"https://api.example.com"}'::jsonb)`,
      [TOOLS[name], name, BOB, ref, binding]
    );
    await q(
      `insert into links (id, from_type, from_id, link_type, to_type, to_id, state) values ($1,'tool',$2,'member_of','capability',$3,'active')`,
      [randomUUID(), TOOLS[name], CAPABILITY]
    );
  }
  await q(
    `insert into skills (id, user_id, name, kind, scope, status, approved, execution_mode, parameters, provider_spec, metadata, intent)
     values ($1,$2,'mail_post','declarative','pod','active',true,'sync','{}'::jsonb,
             '{"tool":"mail","method":"POST","pathTemplate":"/send"}'::jsonb,'{}'::jsonb,'publish_post')`,
    [MAIL_VERB, BOB]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, state) values ($1,'skill',$2,'tool',$3,'requires','active')`,
    [randomUUID(), MAIL_VERB, TOOLS.mail]
  );
}, 120_000);

beforeEach(async () => {
  h.sentFrom.length = 0;
  h.messages.length = 0;
  await q(`delete from proposals`);
  await q(`delete from messaging_accounts`);
  await q(`update workspaces set settings = '{}'::jsonb`);
});

const askTool =
  (provider: string, userId = CLAIRE, agentUserId = CLAIRES_AI) =>
  () =>
    triggerProviderAction({
      userId,
      agentUserId,
      workspaceId: SPACE,
      provider,
      method: "POST",
      path: "/send",
      body: {},
    });

const askVerb = () =>
  runWithActingAgent(CLAIRES_AI, () =>
    runWithGrant(
      {
        scopes: [{ permissions: ["*"], workspaceIds: null }],
        clientId: null,
      } as never,
      () =>
        executeCapability({
          verbId: "mail_post",
          parameters: {},
          workspaceId: SPACE,
          userId: CLAIRE,
          agentUserId: CLAIRES_AI,
        })
    )
  );

async function filed(ask: () => Promise<unknown>): Promise<string> {
  const out = await ask();
  const { rows } = await q<{ id: string }>(`select id from proposals`);
  expect(rows, JSON.stringify(out)).toHaveLength(1);
  expect(h.sentFrom).toEqual([]);
  return rows[0]!.id;
}

async function approveAs(
  person: string,
  proposalId: string,
  key = "capability.run"
): Promise<unknown> {
  const { rows } = await q<{ data: unknown }>(
    `select id, workspace_id as "workspaceId", session_id as "sessionId",
            target_type as "targetType", target_id as "targetId", proposal_type as "proposalType",
            agent_user_id as "agentUserId", created_by as "createdBy",
            proposed_by_user_id as "proposedByUserId", subject_user_id as "subjectUserId", data
     from proposals where id=$1`,
    [proposalId]
  );
  const run = () =>
    proposalExecRegistry.resolveExact(key)!.execute({
      proposal: rows[0] as never,
      payload: rows[0]!.data as never,
      userId: person,
      input: { proposalId },
      ctx: {} as never,
      deps: {
        emitProposalReviewed: () => undefined,
        reportProposalOutcome: () => undefined,
        resolveMessagingAccountForPlatform: async (userId: string) => ({
          id: "row",
          externalId: `mailbox-of-${userId}`,
        }),
      } as never,
    });
  return runAsApprovedRequest(
    await approvedRequestOf(rows[0] as never, person),
    run
  );
}

describe.each([
  ["a verb", askVerb],
  ["a direct tool call", askTool("mail")],
] as const)("Claire asks through %s, on a sign-in", (_door, ask) => {
  it("Bob approves: nothing goes out, and he is told Claire can approve it", async () => {
    const id = await filed(ask);
    const outcome = await approveAs(BOB, id).then(
      () => "sent",
      (e: Error) => e.message
    );
    expect(h.sentFrom).toEqual([]);
    expect(outcome).toMatch(FOR_CLAIRE);
  });

  it("Claire approves, also after Bob tried: it goes out from her account", async () => {
    const id = await filed(ask);
    await approveAs(BOB, id).catch(() => undefined);
    h.sentFrom.length = 0;
    await approveAs(CLAIRE, id);
    expect(h.sentFrom).toEqual([`account-of-${CLAIRE}`]);
  });

  it("a request filed before keys and ways were recorded is held to it too", async () => {
    const id = await filed(ask);
    await q(
      `update proposals set data = data - 'reviewedKeys' - 'authMethod' where id = $1`,
      [id]
    );
    await expect(approveAs(BOB, id)).rejects.toThrow(FOR_CLAIRE);
    expect(h.sentFrom).toEqual([]);
  });
});

describe("the words never send anybody to a dead end", () => {
  it("a space whose admins alone approve: Bob is told Claire may not", async () => {
    await q(
      `update workspaces set settings = '{"aiGovernance":{"proposalApprovalPolicy":"admins_only"}}'::jsonb`
    );
    const id = await filed(askTool("mail"));
    await expect(approveAs(BOB, id)).rejects.toThrow(
      /asked with Claire's account, so nothing was sent\. Claire may not approve it here, so nobody can\. Claire can do it themselves, or you can ask for it yourself/
    );
    expect(h.sentFrom).toEqual([]);
  });
});

describe("whose connection it is decides", () => {
  it("a key looked up per person: Bob is told Claire can approve it", async () => {
    const id = await filed(askTool("personal"));
    await expect(approveAs(BOB, id)).rejects.toThrow(FOR_CLAIRE);
    expect(h.sentFrom).toEqual([]);
  });

  it("the team's key is the same for both: Bob approves and it runs", async () => {
    const id = await filed(askTool("shared"));
    await approveAs(BOB, id);
    expect(h.sentFrom).toEqual([`Bearer ${TEAM_KEY}`]);
  });

  it("an AI that acts as itself asks for the person who answers for it", async () => {
    const id = await filed(askTool("mail", BOBS_OWN_AI, BOBS_OWN_AI));
    await approveAs(BOB, id);
    expect(h.sentFrom).toEqual([`account-of-${BOB}`]);
  });

  it("a row that names nobody: refused on a sign-in, without a name", async () => {
    const id = await filed(askTool("mail"));
    await q(
      `update proposals set subject_user_id = null, agent_user_id = null, created_by = null where id = $1`,
      [id]
    );
    await expect(approveAs(BOB, id)).rejects.toThrow(
      /asked with another person's account/
    );
    expect(h.sentFrom).toEqual([]);
  });

  it("a code verb's own call is held to it", async () => {
    const callProvider = buildSkillBridges({
      allowedHosts: [],
      operatorUserId: BOB,
      workspaceId: SPACE,
      agentUserId: null,
      caller: {} as never,
      failureSink: {},
      verbAct: { skillId: MAIL_VERB, toolIds: [TOOLS.mail] },
      askedAs: { id: CLAIRE, mayApprove: async () => true },
    } as never).callProvider as (...a: unknown[]) => Promise<unknown>;
    await expect(callProvider("mail", "POST", "/send", {})).rejects.toThrow(
      FOR_CLAIRE
    );
    expect(h.sentFrom).toEqual([]);
  });
});

describe("a message that names no account", () => {
  const message = async () => {
    // Both hold a mailbox: whose is used is the only question.
    for (const person of [CLAIRE, BOB]) {
      await q(
        `insert into messaging_accounts (id, user_id, provider, external_id) values ($1,$2,'email',$3)`,
        [randomUUID(), person, `mailbox-of-${person}`]
      );
    }
    const id = randomUUID();
    await q(
      `insert into proposals (id, created_by, workspace_id, target_type, target_id, proposal_type, status, data, agent_user_id, subject_user_id, created_at, updated_at)
       values ($1,$2,$3,'message','t-1','messaging.external.send','pending','{"threadId":"t-1","body":"Hello","platform":"email"}'::jsonb,$2,$4,now(),now())`,
      [id, CLAIRES_AI, SPACE, CLAIRE]
    );
    return id;
  };

  it("Bob approves: it does not go out from his mailbox", async () => {
    await expect(
      approveAs(BOB, await message(), "messaging.external.send")
    ).rejects.toThrow(FOR_CLAIRE);
    expect(h.messages).toEqual([]);
  });

  it("Claire approves: it goes out from hers", async () => {
    await approveAs(CLAIRE, await message(), "messaging.external.send");
    expect(h.messages).toHaveLength(1);
    expect(JSON.stringify(h.messages)).toContain(`mailbox-of-${CLAIRE}`);
  });
});
