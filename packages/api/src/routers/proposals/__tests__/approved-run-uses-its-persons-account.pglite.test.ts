/**
 * AN APPROVED RUN USES ONLY ITS OWN PERSON'S ACCOUNT
 * (`refusesAccountOf`, @synap/database `request-write-context.ts`).
 *
 * A request has one person. Applying it uses a person's own account only when
 * it is that person's and that person approved it. A key someone else holds
 * serves it through a grant to that person or to the request's space.
 *
 * Real, on PGlite: the apply door (`completeProposalApproval`), the background
 * job (`runApprovalJob`), the executors, the dispatcher and the vault
 * resolver. The providers (broker, GitHub, HTTP, messaging) record what
 * reaches them.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.VAULT_SERVER_KEY = "ab".repeat(32);
  type Client = {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  };
  const state = {
    client: null as null | Client,
    db: null as unknown,
    /** Everything a provider received. */
    sent: [] as string[],
    /** Whom each started run, goal or orchestrator belongs to. */
    started: [] as string[],
    /** Does the messaging connector say it needs an account? */
    needsAccount: true,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as Client;
        const db = drizzle(client, { schema }) as unknown as {
          transaction: unknown;
          execute: (q: unknown) => Promise<{ rows: unknown[] }>;
        };
        db.transaction = async (fn: (tx: unknown) => Promise<unknown>) =>
          fn(db);
        // As the pod's own client answers: a list of rows.
        const execute = db.execute.bind(db);
        (db as { execute: unknown }).execute = async (q: unknown) => {
          const { rows } = await execute(q);
          return Object.assign([...rows], { rows });
        };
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
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const db = await h.init();
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    db,
    getDb: async () => db,
    readPodEnrollment: () => ({
      podId: "pod-1",
      kid: "k",
      issuer: null,
      controlPlaneUrl: null,
      enrolledAt: null,
    }),
    podCpAuthHeaders: async () => ({
      via: "pod-jwt",
      headers: { Authorization: "Bearer pod-signed" },
      bearer: "pod-signed",
    }),
  };
});
vi.mock("@synap-core/core/control-plane-url", () => ({
  controlPlaneBaseUrl: () => "https://cp.test",
}));
vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: async (url: string) => {
    h.sent.push(new URL(url).hostname);
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  },
}));
vi.mock("../../../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveBroker: async () => ({
    ok: true,
    broker: {
      // Everybody here has connected their own mail account.
      listConnectionsResult: async (userId: string) => ({
        ok: true,
        connections: [
          {
            provider: "mail",
            connectionId: `mail-${userId}`,
            userId,
            createdAt: new Date(),
          },
        ],
      }),
      getConnectionResult: async () => ({ ok: true, connection: null }),
      proxyRequest: async (req: { connectionId: string }) => {
        h.sent.push(req.connectionId);
        return { status: 200, headers: {}, body: {} };
      },
    },
  }),
  getMessagingConnector: async () => ({
    requiresAccount: () => h.needsAccount,
    sendMessage: async (accountId: string) => {
      h.sent.push(accountId);
      return { messageId: "m-1" };
    },
  }),
}));
vi.mock("../../../services/capabilities/gate-capability-execution.js", () => ({
  gateCapabilityExecution: async () => ({ decision: "run" }),
}));
vi.mock("../../playbooks.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  playbooksRouter: {
    createCaller: (ctx: {
      userId: string;
      rulesOwnerUserId?: string | null;
    }) => ({
      update: async () => {
        h.started.push(String(ctx.rulesOwnerUserId));
        return { status: "updated" };
      },
      run: async () => {
        h.started.push(ctx.userId);
        return { status: "running", session: { id: "s" }, run: { id: "r" } };
      },
    }),
  },
}));
vi.mock(
  "../../../services/tracks/tracks-service.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    startTrack: async (p: { actor: { userId: string } }) => {
      h.started.push(p.actor.userId);
      return { status: "created" };
    },
  })
);
vi.mock("../../../services/focus-sessions/start-orchestrator.js", () => ({
  applyOrchestration: async (p: { ownerId: string }) => {
    h.started.push(p.ownerId);
    return {};
  },
}));
vi.mock("../../../services/box-runs/box-runs.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  enqueueBoxRun: async (p: { userId: string }) => {
    h.sent.push(`computer-${p.userId}`);
    return { ok: true, result: { status: "queued" } };
  },
}));
vi.mock("../../../services/skills/execute-skill-via-is.js", () => ({
  executeSkillViaIS: async () => {
    h.sent.push("intelligence-service");
    return { success: true, result: {}, executionTimeMs: 1 };
  },
  dryRunSkillViaIS: async () => ({ success: true, executionTimeMs: 1 }),
}));

import {
  ACCOUNT_OF_ANOTHER_MESSAGE,
  db,
  encryptServerSide,
  eq,
  NOBODY_MAY_APPROVE_MESSAGE,
  proposals,
  REQUEST_OF_NOBODY_MESSAGE,
  runAsApprovedRequest,
  runInsideAutomationRun,
} from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import {
  resolveMcpServerAuthHeader,
  sendExternalMessage,
  triggerProviderAction,
} from "../../../connectors/external-dispatch.js";
import { runApprovalJob } from "../../../services/proposals/approval-runs.js";
import { applyPlaybookActivators } from "../../../services/playbooks/playbook-activators.js";
import { createRuleGoverned } from "../../../services/rules/create.js";
import { runSkill } from "../../../services/skills/run-skill.js";
import { buildRuleLoopCallers } from "../../../utils/rule-loop-callers.js";
import { toolsRouter } from "../../tools.js";
import { completeProposalApproval } from "../apply-approval.js";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerProposalsRoutes } from "../../hub-protocol/rest/proposals.js";
import type { HubHono, HubVariables } from "../../hub-protocol/rest/_shared.js";
import { isAnothersPersonalRequest } from "@synap/database";
import { resolveViewerReviewVerdicts } from "../review-authority.js";

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

/** Asks. */
const ANA = randomUUID();
/** Works for Ana. */
const ANAS_AGENT = randomUUID();
/** Owns the space Ana asks in. */
const BEN = randomUUID();
/** In neither. */
const CARL = randomUUID();
/** Works for Ben. */
const BENS_AGENT = randomUUID();
/** Made the tools nobody here placed. */
const SOMEBODY = randomUUID();
const SPACE = randomUUID();
const OTHER_SPACE = randomUUID();
const PLAYBOOK = randomUUID();

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The uniques the rule and trigger writes converge on.
  await h.client!.exec(
    `create unique index on links (from_type, from_id, to_type, to_id, link_type) where state = 'active';
     create unique index on playbook_automations (playbook_id, automation_id);`
  );
  for (const id of [ANA, BEN, CARL])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
  for (const [agent, person] of [
    [ANAS_AGENT, ANA],
    [BENS_AGENT, BEN],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
      [agent, `${agent}@x.test`, person]
    );
  await q(
    `insert into workspaces (id, name, owner_id) values ($1,'Other',$2)`,
    [OTHER_SPACE, BEN]
  );
  await q(
    `insert into playbooks (id, name, created_by, workspace_id, status, goal_template) values ($1,'Tidy up',$2,$3,'active','Tidy up')`,
    [PLAYBOOK, BEN, SPACE]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Shared',$2,$3::jsonb)`,
    [
      SPACE,
      BEN,
      JSON.stringify({
        aiGovernance: { proposalApprovalPolicy: "admins_only" },
      }),
    ]
  );
  for (const [user, role] of [
    [ANA, "editor"],
    [BEN, "owner"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), SPACE, user, role]
    );
  for (const ref of ["nango://mail", "code-host://github"])
    await q(
      `insert into tools (id, created_by, name, kind, executor, approved, credential_ref, auth_binding) values ($1,$2,$3,'provider','is-agent',true,$3,'static')`,
      [randomUUID(), BEN, ref]
    );
  for (const person of [ANA, BEN, CARL])
    await q(
      `insert into messaging_accounts (id, user_id, provider, external_id, status) values ($1,$2,'telegram',$3,'connected')`,
      [randomUUID(), person, `chat-${person}`]
    );
  vi.stubGlobal("fetch", async () =>
    Response.json({
      token: "minted",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    })
  );
});
afterAll(() => {
  vi.unstubAllGlobals();
});
beforeEach(() => {
  h.sent.length = 0;
  h.started.length = 0;
  h.needsAccount = true;
});

/** A saved key of `owner`, used by a tool somebody else made; the tool's ref. */
async function keyOf(
  owner: string,
  podWide = false,
  placed?: {
    space: string | null;
    by: string;
    tool: string;
    binding?: string;
  }
): Promise<string> {
  const id = randomUUID();
  const blob = encryptServerSide("sk-1", {
    column: "secrets.encrypted_data",
    rowId: id,
  });
  await q(
    `insert into secrets (id, user_id, name, encrypted_data, iv, auth_tag, encryption_mode, is_pod_wide) values ($1,$2,'key',$3,$4,$5,'server',$6)`,
    [id, owner, blob.encryptedData, blob.iv, blob.authTag, podWide]
  );
  await q(
    `insert into tools (id, created_by, name, kind, executor, approved, credential_ref, auth_binding, config, workspace_id) values ($1,$2,$3,'provider','is-agent',true,$4,$7,$5::jsonb,$6)`,
    [
      placed?.tool ?? randomUUID(),
      placed?.by ?? SOMEBODY,
      `key-${id}`,
      `vault://${id}`,
      JSON.stringify({ baseUrl: "https://api.key.test" }),
      placed?.space ?? null,
      placed?.binding ?? "static",
    ]
  );
  return `vault://${id}`;
}

async function grant(
  ref: string,
  to: { person?: string; space?: string }
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into vault_grants (id, grantable_type, grantable_id, granted_to, workspace_id, scope, created_by, use_count) values ($1,'secret',$2,$3,$4,'permanent',$5,0)`,
    [
      id,
      ref.slice("vault://".length),
      to.person ?? null,
      to.space ?? null,
      CARL,
    ]
  );
  return id;
}
const usesOf = async (grantId: string) =>
  (
    await q<{ use_count: number }>(
      `select use_count from vault_grants where id=$1`,
      [grantId]
    )
  )[0]!.use_count;

/** File a request in the shared space, Ana's unless said. */
async function ask(
  proposalType: string,
  data: Record<string, unknown>,
  person: string | null = ANA,
  at: { target?: string; targetId?: string; agent?: string } = {}
): Promise<typeof proposals.$inferSelect> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, subject_user_id, agent_user_id)
     values ($1,$2,'pending',$3,$4,$5,$6::jsonb,$7,$7,$8)`,
    [
      id,
      SPACE,
      proposalType,
      at.target ??
        (proposalType.startsWith("messaging") ? "messaging" : "provider"),
      at.targetId ?? randomUUID(),
      JSON.stringify(data),
      person,
      at.agent ?? null,
    ]
  );
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id));
  return row!;
}
const call = (
  provider: string,
  person?: string | null,
  agent?: string,
  workspaceId = SPACE
) =>
  ask(
    "provider.action",
    {
      provider,
      method: "GET",
      path: provider.startsWith("code-host")
        ? "/repos/acme/site"
        : "/v1/things",
      workspaceId,
    },
    person,
    { agent }
  );
const message = (accountId?: string) =>
  ask("messaging.external.send", {
    threadId: "t-1",
    body: "Hello",
    platform: "telegram",
    ...(accountId ? { accountId } : {}),
  });

/** Approve it as `userId`: "applied", or why it was not. */
async function approve(
  proposal: typeof proposals.$inferSelect,
  userId: string
): Promise<string> {
  return completeProposalApproval(
    {
      proposal,
      userId,
      input: { proposalId: proposal.id },
      ctx: { db, authenticated: true, userId, workspaceId: SPACE } as never,
    },
    null
  ).then(
    (r) => (r.success ? "applied" : "not applied"),
    (err: Error) => err.message
  );
}
/** The sentence as an approval's failure carries it. */
const REFUSED = expect.stringContaining(
  "This request uses somebody's own account"
);

/**
 * What someone who is not the request's person is told when the request uses
 * that person's own, unshared account: it is theirs alone, that it exists
 * included (`assertMayDecidePersonalRequest`, the door above the account
 * rule). The account rule itself is held under it by "the account rule under
 * the door that answers first" below.
 */
const HIDDEN = "Proposal not found";

/** The same refusal, in the words of either rule (`askers-account.ts`). */
const NOT_THEIRS = expect.stringMatching(
  /only they can approve it|asked with another person's account/
);

describe("each account a run can use", () => {
  it.each([
    ["a broker connection", () => call("nango://mail"), `mail-${ANA}`],
    ["a code host", () => call("code-host://github"), "api.github.com"],
    ["a saved key", async () => call(await keyOf(ANA)), "api.key.test"],
    ["a messaging account", () => message(), `chat-${ANA}`],
  ])(
    "%s: used when its person approves their own request, else not",
    async (_what, file, reached) => {
      expect(await approve(await file(), ANA)).toBe("applied");
      expect(h.sent).toEqual([reached]);
      h.sent.length = 0;
      // Ben owns the space, and has accounts of his own.
      expect(await approve(await file(), BEN)).not.toBe("applied");
      expect(h.sent).toEqual([]);
    }
  );

  it.each([
    ["saved key", async () => call(await keyOf(BEN))],
    ["messaging account", () => message(`chat-${BEN}`)],
  ])(
    "the approver's own %s does not serve another's request",
    async (_what, file) => {
      expect(await approve(await file(), BEN)).toBe(HIDDEN);
      expect(h.sent).toEqual([]);
    }
  );

  it("an agent's request is its person's", async () => {
    expect(await approve(await call("nango://mail", ANAS_AGENT), ANA)).toBe(
      "applied"
    );
    expect(h.sent).toEqual([`mail-${ANA}`]);
  });

  it.each(["nango://mail", "code-host://github"])(
    "the approver's own %s does not serve a call that does not say who asked",
    async (provider) => {
      const out = await runAsApprovedRequest(
        { approvedBy: BEN, personId: ANA, workspaceId: SPACE },
        () =>
          triggerProviderAction({
            userId: BEN,
            provider,
            method: "GET",
            path: "/repos/acme/site",
          })
      );
      expect(out).toMatchObject({
        success: false,
        error: ACCOUNT_OF_ANOTHER_MESSAGE,
      });
      expect(h.sent).toEqual([]);
    }
  );

  it("a message on a conversation goes out for its own person only", async () => {
    // Each of them has a conversation; the request is Ana's.
    const onChannelOf = async (person: string) => {
      const channelId = randomUUID();
      await q(
        `insert into channels (id, user_id, channel_type, status, external_source, external_id) values ($1,$2,'external','active','telegram',$3)`,
        [channelId, person, `t-${channelId}`]
      );
      return ask("messaging.external.send", { channelId, body: "Hello" }, ANA, {
        targetId: channelId,
      });
    };
    expect(await approve(await onChannelOf(BEN), BEN)).toBe(HIDDEN);
    expect(h.sent).toEqual([]);
    expect(await approve(await onChannelOf(ANA), ANA)).toBe("applied");
    expect(h.sent).toEqual([`chat-${ANA}`]);
  });

  it("a send filed at the Hub's door on the older name of its target is taken as a send: its person's alone, approved by them, sent once", async () => {
    const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    hub.use("*", async (c, next) => {
      c.set("userId", ANA);
      c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
      await next();
    });
    registerProposalsRoutes(hub);
    const res = await hub.request("/proposals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        targetType: "messaging_conversation",
        targetId: randomUUID(),
        proposalType: "messaging.external.send",
        workspaceId: SPACE,
        data: { threadId: "t-1", body: "Hello", platform: "telegram" },
      }),
    });
    const filed = (await res.json()) as { id?: string; code?: string };
    expect({ status: res.status, code: filed.code }).toEqual({
      status: 200,
      code: undefined,
    });
    const [row] = await db
      .select()
      .from(proposals)
      .where(eq(proposals.id, filed.id!));
    expect(row!.targetType).toBe("messaging");
    expect(isAnothersPersonalRequest(row!, BEN)).toBe(true);
    expect(isAnothersPersonalRequest(row!, ANA)).toBe(false);
    expect(await approve(row!, ANA)).toBe("applied");
    expect(h.sent).toEqual([`chat-${ANA}`]);
    const [after] = await db
      .select()
      .from(proposals)
      .where(eq(proposals.id, filed.id!));
    // A second yes (the pod answers it as already approved) sends nothing.
    await approve(after!, ANA);
    expect(h.sent).toEqual([`chat-${ANA}`]);
  });

  it("a mailbox behind a bridge is a person's too", async () => {
    h.needsAccount = false;
    expect(await approve(await message(), BEN)).toBe(HIDDEN);
    expect(h.sent).toEqual([]);
  });

  it("a request that records no person uses nobody's", async () => {
    expect(await approve(await call(await keyOf(ANA), null), ANA)).toBe(HIDDEN);
    expect(h.sent).toEqual([]);
  });

  it("a script runs on the computer of the request's person only", async () => {
    const skillId = randomUUID();
    await q(
      `insert into skills (id, user_id, name, kind, execution_mode) values ($1,$2,'b','code','box')`,
      [skillId, ANA]
    );
    const approvedBy = (person: string) =>
      runAsApprovedRequest(
        { approvedBy: person, personId: ANA, workspaceId: SPACE },
        () => runSkill({ skillId, userId: person })
      );
    expect((await approvedBy(BEN)).success).toBe(false);
    expect(h.sent).toEqual([]);
    expect((await approvedBy(ANA)).success).toBe(true);
    expect(h.sent).toEqual([`computer-${ANA}`]);
  });

  it("a refusal is not tried again: the request waits for its person", async () => {
    const proposal = await call("nango://mail");
    expect(await approve(proposal, BEN)).toBe(HIDDEN);
    const [after] = await db
      .select()
      .from(proposals)
      .where(eq(proposals.id, proposal.id));
    // Nothing was tried: it waits, untouched, for its person.
    expect(after).toMatchObject({ status: "pending" });
    expect(await approve(after!, ANA)).toBe("applied");
    expect(h.sent).toEqual([`mail-${ANA}`]);
  });

  it("an account a third person holds is not used", async () => {
    expect(await approve(await message(`chat-${CARL}`), ANA)).not.toBe(
      "applied"
    );
    expect(h.sent).toEqual([]);
  });
});

describe("a key somebody else holds", () => {
  it("serves the request through a grant to its person, or to its space", async () => {
    const toPerson = await keyOf(CARL);
    const personGrant = await grant(toPerson, { person: ANA });
    expect(await approve(await call(toPerson), ANA)).toBe("applied");
    expect(await usesOf(personGrant)).toBe(1);

    const toSpace = await keyOf(CARL);
    const spaceGrant = await grant(toSpace, { space: SPACE });
    expect(await approve(await call(toSpace), BEN)).toBe("applied");
    expect(await usesOf(spaceGrant)).toBe(1);
    expect(h.sent).toEqual(["api.key.test", "api.key.test"]);
  });

  it("does not serve it through a grant to the approver alone", async () => {
    const ref = await keyOf(CARL);
    const id = await grant(ref, { person: BEN });
    expect(await approve(await call(ref), BEN)).toBe(HIDDEN);
    expect(h.sent).toEqual([]);
    expect(await usesOf(id)).toBe(0);
  });

  it("serves it through a grant to the person's agent that filed it, not to the approver's", async () => {
    const theirs = await keyOf(CARL);
    await grant(theirs, { person: ANAS_AGENT });
    expect(await approve(await call(theirs, ANA, ANAS_AGENT), ANA)).toBe(
      "applied"
    );
    h.sent.length = 0;
    const approvers = await keyOf(CARL);
    await grant(approvers, { person: BENS_AGENT });
    expect(await approve(await call(approvers, ANA, ANAS_AGENT), BEN)).toBe(
      HIDDEN
    );
    expect(h.sent).toEqual([]);
  });

  it("serves the requests of the space its owner placed the tool in, no other's", async () => {
    const [here, elsewhere, notTheirs] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    await keyOf(BEN, false, { space: SPACE, by: BEN, tool: here });
    expect(await approve(await call(here), BEN)).toBe("applied");
    expect(h.sent).toEqual(["api.key.test"]);
    h.sent.length = 0;
    await keyOf(BEN, false, { space: OTHER_SPACE, by: BEN, tool: elsewhere });
    expect(
      await approve(await call(elsewhere, ANA, undefined, OTHER_SPACE), BEN)
    ).toBe(HIDDEN);
    // A tool somebody else pointed at Ben's key.
    await keyOf(BEN, false, { space: SPACE, by: ANA, tool: notTheirs });
    expect(await approve(await call(notTheirs), BEN)).toBe(HIDDEN);
    expect(h.sent).toEqual([]);
  });

  it("serves every request when its owner placed the tool for the whole pod", async () => {
    const [placed, notTheirs] = [randomUUID(), randomUUID()];
    await keyOf(BEN, false, { space: null, by: BEN, tool: placed });
    expect(await approve(await call(placed), BEN)).toBe("applied");
    expect(h.sent).toEqual(["api.key.test"]);
    h.sent.length = 0;
    await keyOf(BEN, false, { space: null, by: ANA, tool: notTheirs });
    expect(await approve(await call(notTheirs), BEN)).toBe(HIDDEN);
    expect(h.sent).toEqual([]);
  });

  it("serves a tool that always uses the company's account the same way", async () => {
    const tool = randomUUID();
    await keyOf(BEN, false, { space: SPACE, by: BEN, tool, binding: "fixed" });
    expect(await approve(await call(tool), BEN)).toBe("applied");
    expect(h.sent).toEqual(["api.key.test"]);
  });

  it("serves the MCP server of a space its owner manages, no other's", async () => {
    // Ben manages the space, Carl does not; each approves with their own key.
    const headerFor = async (owner: string, server: string) => {
      const ref = await keyOf(owner);
      return runAsApprovedRequest(
        { approvedBy: owner, personId: ANA, workspaceId: SPACE },
        () =>
          resolveMcpServerAuthHeader(
            { credentialRef: ref, header: "X-Key" },
            { userId: owner },
            server
          )
      );
    };
    expect((await headerFor(BEN, SPACE)).ok).toBe(true);
    expect((await headerFor(CARL, SPACE)).ok).toBe(false);
    expect((await headerFor(BEN, OTHER_SPACE)).ok).toBe(false);
  });

  it("is asked of the request's person: nobody else answers with theirs", async () => {
    const secretId = (await keyOf(BEN)).slice("vault://".length);
    for (const [type, data] of [
      ["vault.request", { secretId, ttl: 5 }],
      ["grant", { secretId, scope: "once", grantedTo: ANAS_AGENT }],
    ] as const) {
      const proposal = await ask(type, { data }, ANA, {
        target: "vault",
        agent: ANAS_AGENT,
      });
      expect(await approve(proposal, BEN)).toBe("Proposal not found");
    }
    expect(
      await q(`select 1 from vault_grants where grantable_id=$1`, [secretId])
    ).toEqual([]);
  });

  it("serves nobody through a tool that is off until it is reviewed", async () => {
    const tool = randomUUID();
    await keyOf(BEN, false, { space: SPACE, by: BEN, tool });
    await q(`update tools set approved=false where id=$1`, [tool]);
    expect(await approve(await call(tool), BEN)).toBe(HIDDEN);
    expect(h.sent).toEqual([]);
  });

  it("a pod-wide key serves whoever approves", async () => {
    expect(await approve(await call(await keyOf(CARL, true)), BEN)).toBe(
      "applied"
    );
    expect(h.sent).toEqual(["api.key.test"]);
  });
});

describe("the account rule under the door that answers first", () => {
  // Anyone who is not the request's person is told it does not exist
  // (HIDDEN above), before any account is looked at. The rule underneath
  // still holds on its own: Ben approving Ana's request, each kind of account.
  const asBensYes = <T>(
    fn: () => Promise<T>,
    more: { personId?: string | null; personMayApprove?: boolean } = {}
  ) =>
    runAsApprovedRequest(
      {
        approvedBy: BEN,
        personId: ANA,
        workspaceId: SPACE,
        ...more,
      },
      fn
    );
  const callWith = (provider: string) =>
    triggerProviderAction({
      userId: BEN,
      provider,
      method: "GET",
      path: "/v1/things",
      workspaceId: SPACE,
    });

  it("a saved key of the approver's", async () => {
    const ref = await keyOf(BEN);
    expect(await asBensYes(() => callWith(ref))).toMatchObject({
      success: false,
      error: NOT_THEIRS,
    });
    expect(h.sent).toEqual([]);
  });

  it("a messaging account of the approver's", async () => {
    const out = await asBensYes(() =>
      sendExternalMessage({
        userId: BEN,
        threadId: "t-1",
        accountId: `chat-${BEN}`,
        body: "Hello",
        alreadyApproved: true,
        proposalId: randomUUID(),
      })
    );
    expect(out).toMatchObject({ success: false, error: REFUSED });
    expect(h.sent).toEqual([]);
  });

  it("a mailbox behind a bridge", async () => {
    h.needsAccount = false;
    const out = await asBensYes(() =>
      sendExternalMessage({
        userId: BEN,
        threadId: "t-1",
        // A mailbox behind a bridge: the send names no account.
        accountId: "",
        body: "Hello",
        alreadyApproved: true,
        proposalId: randomUUID(),
      })
    );
    expect(out).toMatchObject({ success: false, error: REFUSED });
    expect(h.sent).toEqual([]);
  });

  it("a key granted to the approver alone", async () => {
    const ref = await keyOf(CARL);
    const id = await grant(ref, { person: BEN });
    expect(await asBensYes(() => callWith(ref))).toMatchObject({
      success: false,
      error: REFUSED,
    });
    expect(h.sent).toEqual([]);
    expect(await usesOf(id)).toBe(0);
  });

  it("the key of a tool that is off while it waits for review", async () => {
    const tool = randomUUID();
    await keyOf(BEN, false, { space: SPACE, by: BEN, tool });
    await q(`update tools set approved=false where id=$1`, [tool]);
    expect(await asBensYes(() => callWith(tool))).toMatchObject({
      success: false,
      error: REFUSED,
    });
    expect(h.sent).toEqual([]);
  });

  it("in its words, where its person may not approve it here", async () => {
    const ref = await keyOf(BEN);
    expect(
      await asBensYes(() => callWith(ref), { personMayApprove: false })
    ).toMatchObject({
      success: false,
      error: NOBODY_MAY_APPROVE_MESSAGE,
    });
  });

  it("in its words, for a request that records no person", async () => {
    const ref = await keyOf(ANA);
    expect(
      await asBensYes(() => callWith(ref), { personId: null })
    ).toMatchObject({
      success: false,
      error: REQUEST_OF_NOBODY_MESSAGE,
    });
    expect(h.sent).toEqual([]);
  });
});

describe("where the request goes with its run", () => {
  /** Hand a request to the background job, approved by `userId`. */
  async function inBackground(userId: string): Promise<string> {
    const proposal = await call("nango://mail");
    const runId = randomUUID();
    await q(
      `insert into proposal_apply_runs (id, proposal_id, user_id, status, total, revision, input, request_workspace_id) values ($1,$2,$3,'queued',1,0,'{}'::jsonb,$4)`,
      [runId, proposal.id, userId, SPACE]
    );
    return (await runApprovalJob({ runId })).status;
  }

  it("the background job holds the same rule", async () => {
    expect(await inBackground(BEN)).toBe("failed");
    expect(h.sent).toEqual([]);
    expect(await inBackground(ANA)).toBe("succeeded");
    expect(h.sent).toEqual([`mail-${ANA}`]);
  });

  it("a call that names a request outside its run uses no account", async () => {
    const out = await triggerProviderAction({
      userId: ANA,
      provider: "nango://mail",
      method: "GET",
      path: "/v1/things",
      alreadyApproved: true,
      sourceProposalId: randomUUID(),
    });
    expect(out).toMatchObject({
      success: false,
      error: ACCOUNT_OF_ANOTHER_MESSAGE,
    });
    expect(h.sent).toEqual([]);
  });

  it("a code skill of another person's request runs on the pod only", async () => {
    const skillId = randomUUID();
    await q(
      `insert into skills (id, user_id, name, kind) values ($1,$2,'s','code')`,
      [skillId, ANA]
    );
    vi.stubEnv("SKILL_RUNTIME", "is");
    try {
      const run = () => runSkill({ skillId, userId: ANA });
      const approved = await runAsApprovedRequest(
        { approvedBy: ANA, personId: BEN, workspaceId: null },
        run
      );
      expect(approved.success).toBe(false);
      expect(h.sent).toEqual([]);
      const own = await runAsApprovedRequest(
        { approvedBy: ANA, personId: ANA, workspaceId: null },
        run
      );
      expect(own.success).toBe(true);
      // Ana running it herself.
      expect((await run()).success).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("a run that applies no request", () => {
  const act = () =>
    triggerProviderAction({
      userId: ANA,
      provider: "nango://mail",
      method: "GET",
      path: "/v1/things",
    });

  it("a person acting directly uses their account", async () => {
    expect((await act()).success).toBe(true);
    expect(h.sent).toEqual([`mail-${ANA}`]);
  });

  it("a person sending their own message uses their account", async () => {
    const out = await sendExternalMessage({
      userId: ANA,
      threadId: "t-1",
      accountId: `chat-${ANA}`,
      body: "Hello",
    });
    expect(out.success).toBe(true);
    expect(h.sent).toEqual([`chat-${ANA}`]);
  });

  it("a person's automation uses its owner's account, whoever approved what started it", async () => {
    const out = await runAsApprovedRequest(
      { approvedBy: BEN, personId: BEN, workspaceId: SPACE },
      () => runInsideAutomationRun(act)
    );
    expect(out.success).toBe(true);
    expect(h.sent).toEqual([`mail-${ANA}`]);
  });
});

describe("a tool names only a key its maker may use", () => {
  const toolsOf = (userId: string) =>
    toolsRouter.createCaller({
      db,
      authenticated: true,
      userId,
      workspaceId: SPACE,
    } as never);
  const named = async (name: string) =>
    (await q(`select created_by from tools where name=$1`, [name])).length;
  const NOT_THEIRS = /names a saved key you cannot use/;

  it("when it is made: their own, a pod-wide or a granted one", async () => {
    const make = (name: string, credentialRef: string) =>
      toolsOf(ANA).create({
        name,
        kind: "api",
        credentialRef,
        workspaceId: SPACE,
      });
    const granted = await keyOf(CARL);
    await grant(granted, { person: ANA });
    for (const [name, ref] of [
      ["own", await keyOf(ANA)],
      ["pod-wide", await keyOf(CARL, true)],
      ["granted", granted],
    ] as const) {
      await make(name, ref);
      expect(await named(name)).toBe(1);
    }
    await expect(make("carls", await keyOf(CARL))).rejects.toThrow(NOT_THEIRS);
    expect(await named("carls")).toBe(0);
  });

  it("when one of its ways to connect holds it", async () => {
    await expect(
      toolsOf(ANA).create({
        name: "ways",
        kind: "api",
        workspaceId: SPACE,
        methods: [
          {
            key: "token",
            label: "Token",
            credentialRef: await keyOf(CARL),
            authBinding: "static",
            config: {},
            acts: "person",
            gives: [],
            podWide: false,
            rank: 0,
          },
        ] as never,
      })
    ).rejects.toThrow(NOT_THEIRS);
    expect(await named("ways")).toBe(0);
  });

  it("when its key is changed", async () => {
    const tool = randomUUID();
    const was = await keyOf(ANA, false, { space: SPACE, by: ANA, tool });
    await expect(
      toolsOf(ANA).update({ id: tool, credentialRef: await keyOf(CARL) })
    ).rejects.toThrow(NOT_THEIRS);
    expect(
      await q(`select credential_ref, approved from tools where id=$1`, [tool])
    ).toEqual([{ credential_ref: was, approved: true }]);
  });

  it("when an approval makes it: the request's person, not the approver", async () => {
    const make = (name: string, credentialRef: string) =>
      ask(
        "create",
        { data: { name, kind: "api", credentialRef, workspaceId: SPACE } },
        ANA,
        { target: "tool", agent: ANAS_AGENT }
      );
    expect(await approve(await make("bens", await keyOf(BEN)), BEN)).toMatch(
      NOT_THEIRS
    );
    expect(await named("bens")).toBe(0);
    expect(await approve(await make("anas", await keyOf(ANA)), BEN)).toBe(
      "applied"
    );
    expect(await named("anas")).toBe(1);
  });

  it("a changed way to connect turns its tool off until it is reviewed", async () => {
    const [anchor, way] = [randomUUID(), randomUUID()];
    await keyOf(BEN, false, { space: SPACE, by: BEN, tool: anchor });
    await keyOf(BEN, false, { space: SPACE, by: BEN, tool: way });
    await q(`update tools set method_of=$1 where id=$2`, [anchor, way]);
    await toolsOf(BEN).update({
      id: way,
      config: { baseUrl: "https://api.other.test" },
    });
    expect(await q(`select approved from tools where id=$1`, [anchor])).toEqual(
      [{ approved: false }]
    );
  });
});

describe("what an approval starts is its person's", () => {
  const start = (
    target: string,
    type: string,
    data: Record<string, unknown>,
    person: string | null = ANA
  ) => ask(type, { data }, person, { target, agent: ANAS_AGENT });

  it.each([
    [
      "a playbook run",
      () => start("playbook", "run", { playbookId: PLAYBOOK }),
    ],
    [
      "a goal",
      () => start("track", "create", { projectId: randomUUID(), name: "G" }),
    ],
  ])("%s", async (_what, file) => {
    await approve(await file(), BEN);
    expect(h.started).toEqual([ANA]);
  });

  it("an orchestrator over a person's sessions, on their own yes", async () => {
    const file = () =>
      start("focus_session", "orchestrate", {
        goal: "Run these",
        sessionIds: [randomUUID()],
      });
    expect(await approve(await file(), BEN)).toMatch(
      /only they can approve this/
    );
    expect(h.started).toEqual([]);
    await approve(await file(), ANA);
    expect(h.started).toEqual([ANA]);
  });

  it("no run of what its approver cannot open", async () => {
    const playbook = randomUUID();
    const project = randomUUID();
    await q(
      `insert into playbooks (id, name, created_by, workspace_id, status, goal_template) values ($1,'Kept by Ana',$2,$3,'active','Look')`,
      [playbook, ANA, randomUUID()]
    );
    await q(
      `insert into projects (id, name, user_id, status) values ($1,'Kept by Ana',$2,'active')`,
      [project, ANA]
    );
    for (const run of [
      { playbookId: playbook },
      { playbookId: PLAYBOOK, projectId: project },
      { playbookId: PLAYBOOK, trackId: randomUUID() },
    ]) {
      const row = await start("playbook", "run", run);
      expect(await approve(row, BEN)).toMatch(/something you cannot open/);
    }
    expect(h.started).toEqual([]);
  });

  it("a session", async () => {
    const proposal = await start("focus_session", "create", { goal: "Sort" });
    await approve(proposal, BEN);
    expect(
      await q(`select user_id from focus_sessions where id=$1`, [
        proposal.targetId,
      ])
    ).toEqual([{ user_id: ANA }]);
  });

  /** Somebody new in the space. */
  const member = async (role: "viewer" | "editor") => {
    const id = randomUUID();
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), SPACE, id, role]
    );
    return id;
  };

  it("no session on the yes of somebody who may not start one, or in a project its person cannot open", async () => {
    const row = await start("focus_session", "create", { goal: "Sort" });
    expect(await approve(row, await member("viewer"))).not.toBe("applied");
    const project = randomUUID();
    await q(
      `insert into projects (id, name, user_id, status) values ($1,'Kept by Ben',$2,'active')`,
      [project, BEN]
    );
    const elsewhere = await start("focus_session", "create", { goal: "Sort" });
    expect(await approve({ ...elsewhere, projectId: project }, BEN)).toMatch(
      /cannot open its project/
    );
    expect(
      await q(`select 1 from focus_sessions where id = any($1)`, [
        [row.targetId, elsewhere.targetId],
      ])
    ).toEqual([]);
  });

  it("no run on the yes of somebody who may only read there", async () => {
    const run = () => start("playbook", "run", { playbookId: PLAYBOOK });
    expect(await approve(await run(), await member("viewer"))).toMatch(
      /not a member of this resource's workspace/
    );
    expect(h.started).toEqual([]);
    await approve(await run(), await member("editor"));
    expect(h.started).toEqual([ANA]);
  });

  const SENTENCE = {
    trigger: {
      triggerType: "event",
      subjectCategory: "entity",
      actionVerb: "created",
    },
    conditions: [],
    actions: [{ type: "notify", config: { message: "Look" } }],
  };
  const scope = { kind: "workspace" as const, workspaceId: SPACE };
  const ownersOf = async (ruleId: string) => ({
    rule: (await q(`select user_id from skills where id=$1`, [ruleId]))[0],
    automations: await q(
      `select created_by from automations where metadata->>'ruleId'=$1 and status='active'`,
      [ruleId]
    ),
  });

  it("a rule and its automation", async () => {
    const intent = "Tell me when a record is added";
    const proposal = await start("rule", "create", {
      intent,
      scope,
      sentence: SENTENCE,
    });
    expect(await approve(proposal, BEN)).toBe("applied");
    const [rule] = await q<{ id: string }>(
      `select id from skills where body=$1`,
      [intent]
    );
    expect(await ownersOf(rule!.id)).toEqual({
      rule: { user_id: ANA },
      automations: [{ created_by: ANA }],
    });
  });

  it("the automation an edited rule makes; the rule keeps its owner", async () => {
    const made = await createRuleGoverned({
      userId: BEN,
      workspaceId: SPACE,
      intent: "Be brief",
      scope,
    });
    const { ruleId } = made as { ruleId: string };
    const proposal = await start("rule", "update", {
      id: ruleId,
      intent: "Tell me about records",
      scope,
      sentence: SENTENCE,
    });
    expect(await approve(proposal, BEN)).toBe("applied");
    expect(await ownersOf(ruleId)).toEqual({
      rule: { user_id: BEN },
      automations: [{ created_by: ANA }],
    });
  });

  it("a person's edit of their own rule, approved by somebody else", async () => {
    const made = await createRuleGoverned({
      userId: ANA,
      workspaceId: SPACE,
      intent: "Tell me first",
      scope,
      sentence: SENTENCE,
    });
    const { ruleId } = made as { ruleId: string };
    const proposal = await start("rule", "update", {
      id: ruleId,
      intent: "Tell me at once",
      scope,
      sentence: SENTENCE,
    });
    expect(await approve(proposal, BEN)).toBe("applied");
    expect(await ownersOf(ruleId)).toEqual({
      rule: { user_id: ANA },
      automations: [{ created_by: ANA }],
    });
  });

  it("nobody else's request changes a person's automation", async () => {
    const made = await createRuleGoverned({
      userId: ANA,
      workspaceId: SPACE,
      intent: "Ana's own",
      scope,
      sentence: SENTENCE,
    });
    const { ruleId } = made as { ruleId: string };
    const flow = () =>
      q(
        `select created_by, status, flow_definition from automations where metadata->>'ruleId'=$1`,
        [ruleId]
      );
    const before = await flow();
    const editOf = (person: string) =>
      start(
        "rule",
        "update",
        {
          id: ruleId,
          intent: "Other words",
          scope,
          sentence: {
            ...SENTENCE,
            actions: [{ type: "notify", config: { message: "Other" } }],
          },
        },
        person
      );
    const theirs = await editOf(await member("editor"));
    expect(await approve(theirs, BEN)).toMatch(/Only this automation's owner/);
    // Nor does somebody who left the space get a rule there.
    expect(await approve(await editOf(CARL), BEN)).toMatch(
      /is not in this space/
    );
    const carls = await start(
      "rule",
      "create",
      { intent: "Carl's rule", scope, sentence: SENTENCE },
      CARL
    );
    expect(await approve(carls, BEN)).toMatch(/is not in this space/);
    expect(await q(`select 1 from skills where body='Carl''s rule'`)).toEqual(
      []
    );
    expect(await flow()).toEqual(before);
    expect(await q(`select body from skills where id=$1`, [ruleId])).toEqual([
      { body: "Ana's own" },
    ]);
  });

  it("a rule in a reviewed pack", async () => {
    const { ruleCaller } = buildRuleLoopCallers({
      database: db,
      userId: BEN,
      ownerUserId: ANA,
      workspaceId: SPACE,
      auditSource: "test",
      skillAuthor: { agentUserId: ANAS_AGENT, personApproved: true },
    } as Parameters<typeof buildRuleLoopCallers>[0]);
    const { id } = await ruleCaller!.create({
      op: "create_rule",
      intent: "Keep it short",
      scope,
      automationIds: [],
    } as never);
    expect((await ownersOf(id)).rule).toEqual({ user_id: ANA });
  });

  it("the rules an edited playbook makes", async () => {
    const edit = await start("playbook", "update", {
      id: PLAYBOOK,
      name: "Tidy up",
    });
    await approve(edit, BEN);
    expect(h.started).toEqual([ANA]);

    await q(`update playbooks set subject_profile=$2::jsonb where id=$1`, [
      PLAYBOOK,
      JSON.stringify({
        activators: [
          {
            on: "schedule",
            cron: "0 9 * * *",
            timezone: "Europe/Paris",
            mode: "propose",
          },
        ],
      }),
    ]);
    const { outcomes } = (await applyPlaybookActivators({
      playbookId: PLAYBOOK,
      userId: BEN,
      ownerUserId: ANA,
    })) as { outcomes: Array<{ status: string; ruleId?: string }> };
    expect(outcomes).toMatchObject([{ status: "created" }]);
    expect(await ownersOf(outcomes[0]!.ruleId!)).toEqual({
      rule: { user_id: ANA },
      automations: [{ created_by: ANA }],
    });
  });

  it("an edited playbook reaches its trigger, or the answer says it did not", async () => {
    const { playbooksRouter } =
      await vi.importActual<typeof import("../../playbooks.js")>(
        "../../playbooks.js"
      );
    const editedFor = (person: string) =>
      playbooksRouter.createCaller({
        db,
        authenticated: true,
        userId: BEN,
        workspaceId: SPACE,
        workspaceRole: "owner",
        rulesOwnerUserId: person,
      } as never);
    const id = randomUUID();
    await q(
      `insert into playbooks (id, name, created_by, workspace_id, status, goal_template) values ($1,'Morning look',$2,$3,'active','Look')`,
      [id, ANA, SPACE]
    );
    const activator = { on: "schedule", cron: "0 9 * * *", timezone: "UTC" };
    const set = (person: string, mode: string) =>
      editedFor(person).update({
        id,
        activators: [{ ...activator, mode }],
      } as never) as Promise<{ status: string; warnings?: string[] }>;
    const trigger = () =>
      q<{ created_by: string; flow: string }>(
        `select a.created_by, a.flow_definition::text as flow from automations a join skills s on s.id::text = a.metadata->>'ruleId' where a.status='active' and s.metadata->'rule'->'seed'->>'template'=$1`,
        [`playbook-activator:${id}`]
      );

    await set(ANA, "propose");
    const first = await trigger();
    expect(first.map((t) => t.created_by)).toEqual([ANA]);

    // Her edit, whoever approves it.
    expect((await set(ANA, "run")).warnings ?? []).toEqual([]);
    const second = await trigger();
    expect(second.map((t) => t.created_by)).toEqual([ANA]);
    expect(second).not.toEqual(first);

    // Somebody else's: her trigger stays, and the answer says so.
    expect((await set(CARL, "propose")).warnings).toEqual([
      expect.stringMatching(/^A trigger of this playbook was not changed/),
    ]);
    expect(await trigger()).toEqual(second);
  });

  it("nothing starts for a person who may not run it there, or for nobody", async () => {
    const carls = await start(
      "playbook",
      "run",
      { playbookId: PLAYBOOK },
      CARL
    );
    expect(await approve(carls, BEN)).toMatch(/may not start it in this space/);
    const nobodys = await start(
      "playbook",
      "run",
      { playbookId: PLAYBOOK },
      null
    );
    expect(await approve(nobodys, BEN)).toMatch(/does not say whose it is/);
    expect(h.started).toEqual([]);
  });

  it.each([
    ["session", "focus_session", "create", { goal: "Sort" }],
    ["goal", "track", "create", { projectId: randomUUID(), name: "G" }],
  ])(
    "no %s for a person who is not in its space",
    async (_what, target, type, data) => {
      const carls = await start(target, type, data, CARL);
      expect(await approve(carls, BEN)).toMatch(/is not in this space/);
      expect(h.started).toEqual([]);
      expect(
        await q(`select 1 from focus_sessions where id=$1`, [carls.targetId])
      ).toEqual([]);
    }
  );

  it("a session for a person who may only ask there: the yes starts it", async () => {
    const mia = await member("viewer");
    const row = await start("focus_session", "create", { goal: "Sort" }, mia);
    expect(await approve(row, BEN)).toBe("applied");
    expect(
      await q(`select user_id from focus_sessions where id=$1`, [row.targetId])
    ).toEqual([{ user_id: mia }]);
    // A run does what its person may do, so it still asks their own right.
    const run = await start("playbook", "run", { playbookId: PLAYBOOK }, mia);
    expect(await approve(run, BEN)).toMatch(/may not start it in this space/);
  });

  it("a goal is not handed on for nobody", async () => {
    const nobodys = await start(
      "track",
      "assign_agent",
      { id: randomUUID(), addAgentId: ANAS_AGENT },
      null
    );
    expect(await approve(nobodys, BEN)).toMatch(/does not say whose it is/);
  });

  const NOBODYS = /does not say whose it is/;

  it("a rule or an automation is not made for nobody", async () => {
    const rule = await start(
      "rule",
      "create",
      { intent: "Nobody's rule", scope, sentence: SENTENCE },
      null
    );
    expect(await approve(rule, BEN)).toMatch(NOBODYS);
    const automation = await ask(
      "create",
      {
        data: {
          name: "Nobody's",
          triggerType: "manual",
          flowDefinition: { nodes: [], edges: [] },
        },
      },
      null,
      { target: "automation" }
    );
    expect(await approve(automation, BEN)).toMatch(NOBODYS);
    const { ruleCaller } = buildRuleLoopCallers({
      database: db,
      userId: BEN,
      ownerUserId: null,
      workspaceId: SPACE,
      auditSource: "test",
      skillAuthor: { agentUserId: null, personApproved: true },
    } as Parameters<typeof buildRuleLoopCallers>[0]);
    await expect(
      ruleCaller.create({
        op: "create_rule",
        intent: "Nobody's rule",
        scope,
        automationIds: [],
      } as never)
    ).rejects.toThrow(NOBODYS);
    expect(await q(`select 1 from skills where body='Nobody''s rule'`)).toEqual(
      []
    );
    expect(await q(`select 1 from automations where name='Nobody''s'`)).toEqual(
      []
    );
  });

  it("a playbook edited for nobody: its text changes, its rules do not", async () => {
    const edit = await start(
      "playbook",
      "update",
      { id: PLAYBOOK, description: "Words" },
      null
    );
    await approve(edit, BEN);
    expect(h.started).toEqual(["null"]);

    // The door itself.
    const { playbooksRouter } =
      await vi.importActual<typeof import("../../playbooks.js")>(
        "../../playbooks.js"
      );
    const door = playbooksRouter.createCaller({
      db,
      authenticated: true,
      userId: BEN,
      workspaceId: SPACE,
      workspaceRole: "owner",
      rulesOwnerUserId: null,
    } as never);
    const id = randomUUID();
    await q(
      `insert into playbooks (id, name, created_by, workspace_id, status, goal_template) values ($1,'Weekly look',$2,$3,'active','Look')`,
      [id, BEN, SPACE]
    );
    await door.update({ id, description: "Words" });
    await expect(
      door.update({
        id,
        activators: [{ on: "schedule", cron: "0 9 * * *", mode: "propose" }],
      } as never)
    ).rejects.toThrow(NOBODYS);
    expect(
      await q(
        `select description, subject_profile from playbooks where id=$1`,
        [id]
      )
    ).toEqual([{ description: "Words", subject_profile: null }]);
  });
});

describe("a request on a person's own account", () => {
  it("says so when its person may not approve it here, and nobody can", async () => {
    // The space leaves approvals to its admins; Ana is an editor.
    expect(await approve(await call(await keyOf(BEN)), BEN)).toBe(HIDDEN);
    expect(await approve(await call("nango://mail"), BEN)).toBe(HIDDEN);
    expect(h.sent).toEqual([]);
  });

  it("is decided by its person under an admins-only policy, never by their agent", async () => {
    const row = await message();
    const decides = async (userId: string) =>
      (
        await resolveViewerReviewVerdicts({ userId, roster: true, rows: [row] })
      ).get(row.id)?.viewerCanReview;
    expect(await decides(ANA)).toBe(true);
    expect(await decides(ANAS_AGENT)).toBe(false);
  });
});
