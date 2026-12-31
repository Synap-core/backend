/**
 * What was approved is what runs: a request keeps the key it was reviewed with
 * (`reviewed-keys.ts`, founder 31 Dec 2026).
 *
 * Driven end to end on PGlite: the REAL run core and dispatcher file the
 * request, the REAL approval executor replays it, for both doors that file one
 * (a verb, and a direct tool call), and the REAL skill bridge for a code verb.
 *
 * Stubbed: the vault's decrypt (it answers the key's own id, so the request
 * that left says which key signed it), the outward HTTP, the insert's
 * notification plumbing (the row is real), the event log.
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
    /** The Authorization header of each request that left the pod. */
    sentWith: [] as string[],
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
    h.sentWith.push(new Headers(init.headers).get("authorization") ?? "");
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  },
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createPendingProposal: async (input: Record<string, unknown>) => {
    const id = randomUUID();
    await h.client!.query(
      `insert into proposals (id, proposed_by_user_id, created_by, workspace_id, target_type, target_id, proposal_type, status, data, agent_user_id, subject_user_id, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,'pending',($8::jsonb || '{"actsWithAccountOf":null}'::jsonb),$9,$2,now(),now())`,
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
import { executeCapability } from "../services/capabilities/execute-capability.js";
import { buildSkillBridges } from "../services/skills/run-skill-in-sandbox.js";
import { proposalHeading } from "@synap-core/types/proposals/readings";
import { reviewedKeysFor, triggerProviderAction } from "./external-dispatch.js";
import { readReviewedKeys } from "./reviewed-keys.js";

registerCapabilityExecutors();

const OWNER = randomUUID();
const AGENT = randomUUID();
const SPACE = randomUUID();
const TOOL = randomUUID();
const BROKER_TOOL = randomUUID();
const VERB = randomUUID();
const KEY = randomUUID();
const NEW_KEY = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index receipts_key_bucket_uniq on capability_run_receipts (idempotency_key, dedup_bucket);`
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
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Desk',$2,'{}'::jsonb)`,
    [SPACE, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), SPACE, OWNER]
  );
  await q(
    `insert into secrets (id, user_id, name, is_pod_wide) values ($1,$3,'team key',true), ($2,$3,'another key',true)`,
    [KEY, NEW_KEY, OWNER]
  );
  await q(
    `insert into tools (id, name, kind, approved, created_by, workspace_id, credential_ref, config)
     values ($1,'desk','provider',true,$2,null,$3,'{"baseUrl":"https://api.example.com"}'::jsonb),
            ($4,'broker','provider',true,$2,null,'nango://broker','{}'::jsonb)`,
    [TOOL, OWNER, `vault://${KEY}`, BROKER_TOOL]
  );
  await q(
    `insert into skills (id, user_id, name, kind, scope, status, approved, execution_mode, parameters, provider_spec, metadata, intent)
     values ($1,$2,'desk_post','declarative','pod','active',true,'sync','{}'::jsonb,
             '{"tool":"desk","method":"POST","pathTemplate":"/posts"}'::jsonb,'{}'::jsonb,'publish_post')`,
    [VERB, OWNER]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type) values ($1,'skill',$2,'tool',$3,'requires')`,
    [randomUUID(), VERB, TOOL]
  );
}, 120_000);

beforeEach(async () => {
  h.sentWith.length = 0;
  await q(`delete from proposals`);
  await q(`update tools set credential_ref = $2 where id = $1`, [
    TOOL,
    `vault://${KEY}`,
  ]);
});

const useNewKey = () =>
  q(`update tools set credential_ref = $2 where id = $1`, [
    TOOL,
    `vault://${NEW_KEY}`,
  ]);

type Row = { id: string; status: string; data: Record<string, unknown> };
const onlyProposal = async (): Promise<Row> => {
  const { rows } = await q<Row>(`select id, status, data from proposals`);
  expect(rows).toHaveLength(1);
  return rows[0]!;
};

async function approve(proposalId: string): Promise<unknown> {
  const { rows } = await q<{ data: unknown }>(
    `select id, workspace_id as "workspaceId", session_id as "sessionId",
            target_type as "targetType", target_id as "targetId", proposal_type as "proposalType",
            agent_user_id as "agentUserId", data from proposals where id=$1`,
    [proposalId]
  );
  const run = () =>
    proposalExecRegistry.resolveExact("capability.run")!.execute({
      proposal: rows[0] as never,
      payload: rows[0]!.data as never,
      userId: OWNER,
      input: { proposalId },
      ctx: {} as never,
      deps: {
        emitProposalReviewed: () => undefined,
        reportProposalOutcome: () => undefined,
      } as never,
    });
  return runAsApprovedRequest(
    { approvedBy: OWNER, personId: OWNER, workspaceId: SPACE },
    run
  );
}

/** An agent asks through each door that files a run request. */
const DOORS: Array<[string, () => Promise<unknown>]> = [
  [
    "a verb",
    () =>
      runWithActingAgent(AGENT, () =>
        runWithGrant(
          {
            scopes: [{ permissions: ["*"], workspaceIds: null }],
            clientId: null,
          } as never,
          () =>
            executeCapability({
              verbId: "desk_post",
              parameters: {},
              workspaceId: SPACE,
              userId: OWNER,
              agentUserId: AGENT,
            })
        )
      ),
  ],
  [
    "a direct tool call",
    () =>
      triggerProviderAction({
        userId: OWNER,
        agentUserId: AGENT,
        workspaceId: SPACE,
        provider: "desk",
        method: "POST",
        path: "/posts",
        body: {},
      }),
  ],
];

it("a direct tool call's request is titled with its tool", async () => {
  await DOORS[1]![1]();
  const { data } = await onlyProposal();
  const { heading } = proposalHeading(
    { targetType: "capability", proposalType: "capability.run", data },
    data
  );
  expect(heading).toContain('"desk"');
});

describe.each(DOORS)("a request filed by %s", (_door, ask) => {
  it("records the key it is reviewed with, by reference", async () => {
    const out = await ask();
    const row = await onlyProposal();
    expect(row.data.reviewedKeys, JSON.stringify(out)).toEqual({
      [TOOL]: { way: null, key: `vault://${KEY}` },
    });
    expect(h.sentWith).toEqual([]);
  });

  it("approved, and the key is the same: it runs with that key", async () => {
    await ask();
    await approve((await onlyProposal()).id);
    expect(h.sentWith).toEqual([`Bearer ${KEY}`]);
    expect((await onlyProposal()).status).toBe("approved");
  });

  it("approved, and the tool uses another key now: refused, nothing is sent", async () => {
    await ask();
    const { id } = await onlyProposal();
    await useNewKey();
    await expect(approve(id)).rejects.toThrow(/reviewed with another key/);
    expect(h.sentWith).toEqual([]);
    expect((await onlyProposal()).status).not.toBe("approved");
  });

  it("a request filed before keys were recorded runs as it did", async () => {
    await ask();
    const { id } = await onlyProposal();
    await q(`update proposals set data = data - 'reviewedKeys' where id = $1`, [
      id,
    ]);
    await useNewKey();
    await approve(id);
    expect(h.sentWith).toEqual([`Bearer ${NEW_KEY}`]);
  });
});

describe("a code verb's own calls", () => {
  const bridge = (key: string) =>
    buildSkillBridges({
      allowedHosts: [],
      operatorUserId: OWNER,
      workspaceId: SPACE,
      agentUserId: null,
      caller: {} as never,
      failureSink: {},
      verbAct: { skillId: VERB, toolIds: [TOOL] },
      reviewedKeys: { [TOOL]: { way: null, key: `vault://${key}` } },
    }).callProvider as (...a: unknown[]) => Promise<unknown>;

  it("use the reviewed key", async () => {
    await bridge(KEY)("desk", "POST", "/posts", {});
    expect(h.sentWith).toEqual([`Bearer ${KEY}`]);
  });

  it("are refused when the tool uses another key now", async () => {
    await expect(bridge(NEW_KEY)("desk", "POST", "/posts", {})).rejects.toThrow(
      /reviewed with another key/
    );
    expect(h.sentWith).toEqual([]);
  });
});

describe("what is recorded", () => {
  it("a sign-in held by the broker has no key, and is not probed", async () => {
    expect(
      await reviewedKeysFor([TOOL, BROKER_TOOL], { userId: OWNER })
    ).toEqual({
      [TOOL]: { way: null, key: `vault://${KEY}` },
      [BROKER_TOOL]: { way: null, key: null },
    });
  });

  it("anything that is not the recorded shape reads as nothing", () => {
    expect(readReviewedKeys(null)).toBeNull();
    expect(readReviewedKeys({ reviewedKeys: ["x"] })).toBeNull();
    expect(
      readReviewedKeys({ reviewedKeys: { a: "x", b: { key: 1 } } })
    ).toEqual({ b: { way: null, key: null } });
  });
});
