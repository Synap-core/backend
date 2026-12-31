/**
 * An agent PROPOSES a personality; a person always decides (founder decision
 * 689e87e9, 22 Dec 2026, option A). Through the REAL gate and the REAL
 * approval executor, on PGlite with every table and the real personalities
 * migrations (0471, 0506).
 *
 * Path: `synap_create|update|archive_personality` (and the Hub routes) →
 * `services/personalities/propose-personality.ts` → `checkPermissionOrPropose`
 * (every rung) → a pending `personality/*` proposal; then the executor
 * (`routers/proposals/executors/personality.ts`) as the approving person.
 * Only delivery side effects (event log, job queue, realtime, audit) are
 * stubbed.
 *
 * Rows, each ruling out a wrong outcome:
 *  - an agent's create is a PENDING proposal stamped with that agent; no row
 *    is written and the turn resolver refuses the slug (rules out "applied at
 *    once" and "pending text worn");
 *  - an optimistic pod (`@internal` auto), `auto` rules for every action and
 *    for each personality door by name, an AI-preset key and a full `*` key:
 *    still pending (rules out a mode, a rule or a grant applying it);
 *  - NEGATIVE CONTROL on this same gate: with `personality.create` taken off
 *    the human-gate floor, the same rules make the gate answer "execute"
 *    (dry run), so the pending rows above are the floor's doing;
 *  - the owner's approval writes the row, owned by the PERSON, never the agent;
 *  - a stale edit (the person changed it since) is refused, nothing written;
 *  - a create whose slug was taken since (live, or archived) is refused,
 *    never overwritten or revived;
 *  - an approver who may not write it (not its owner; not a pod admin for a
 *    pod-wide one) is refused, nothing written;
 *  - a person's call with no agent is refused (no key writes a personality);
 *  - the Hub routes file the same proposal for an agent and refuse a person.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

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
        // ONE connection: run a transaction body on the same handle.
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
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { grantOfScope, runWithGrant, type KeyGrant } from "@synap/database";
import { HUMAN_GATE_EVENT_KEYS } from "@synap/governance-policy";
import {
  AI_READ_PROPOSE_ROLE_ID,
  GRANT_PRESETS,
} from "@synap-core/types/grants";
import { POD_ADMIN_SYSTEM_SLUG } from "@synap-core/types/console";
import { readProposal } from "@synap-core/types/proposals/readings";
import { OpenAPIHono } from "@hono/zod-openapi";
import "../../../access/grant-read.js";
import type { HubHono, HubVariables } from "../../hub-protocol/rest/_shared.js";
import { registerPersonalitiesRoutes } from "../../hub-protocol/rest/personalities.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { personalityHandlers } from "./personality.js";
import type { McpToolContext } from "./shared.js";
import { previewPermissionDecision } from "../../../utils/permission-check.js";
import {
  proposalExecRegistry,
  type ProposalExecutorArgs,
} from "../../proposals/execution-registry.js";
import { registerPersonalityExecutors } from "../../proposals/executors/personality.js";
import {
  applyPersonalityArchive,
  applyPersonalityUpsert,
  resolveTurnPersonality,
} from "../../../services/personalities/personalities.js";
import { PERSONALITY_CONTEXT_KINDS } from "@synap/database/schema";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = resolve(HERE, "../../../../../database/migrations");
const M0471 = readFileSync(`${MIGRATIONS}/0471_personalities.sql`, "utf8");
const M0506 = readFileSync(
  `${MIGRATIONS}/0506_personalities_one_object.sql`,
  "utf8"
);

const OWNER = randomUUID();
const MEMBER = randomUUID();
const AGENT = randomUUID();

/** The AI preset every new agent's key starts with (no `personality.*`). */
const AI_PRESET: KeyGrant = grantOfScope({
  permissions: [
    ...GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!.grant
      .permissions,
  ],
});
const FULL: KeyGrant = grantOfScope({ permissions: ["*"] });

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

type Tool = keyof typeof personalityHandlers;

/** A tool call as the MCP adapter makes it. */
async function call(
  tool: Tool,
  args: Record<string, unknown>,
  opts: { agent?: string | undefined; grant?: KeyGrant } = { agent: AGENT }
) {
  const run = () =>
    personalityHandlers[tool]({
      toolName: tool,
      args,
      userId: OWNER,
      agentUserId: opts.agent,
      apiKeyScopes: ["mcp.read", "mcp.write"],
    } as unknown as McpToolContext);
  const result = await (opts.grant ? runWithGrant(opts.grant, run) : run());
  const text = (result.content as Array<{ text?: string }>)
    .map((c) => c.text ?? "")
    .join("");
  expect(result.isError, text).not.toBe(true);
  return JSON.parse(text) as Record<string, unknown>;
}

async function proposalRow(id: unknown) {
  const { rows } = await q<Record<string, unknown>>(
    `select id, status, agent_user_id, subject_user_id, target_type, target_id, proposal_type, workspace_id, data
     from proposals where id = $1`,
    [id]
  );
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

async function personality(slug: string, owner: string | null = OWNER) {
  const { rows } = await q<{
    id: string;
    instructions: string;
    owner_user_id: string | null;
    updated_by_user_id: string | null;
    archived_at: string | null;
  }>(
    `select id, instructions, owner_user_id, updated_by_user_id, archived_at
     from personalities where slug = $1 and ${owner ? "owner_user_id = $2" : "scope = 'pod'"}`,
    owner ? [slug, owner] : [slug]
  );
  return rows[0] ?? null;
}

/** A pending personality proposal stamped with the agent; returns its row. */
async function expectPending(
  payload: Record<string, unknown>,
  type: "create" | "update" | "archive"
) {
  expect(payload).toMatchObject({ status: "proposed" });
  const row = await proposalRow(payload.proposalId);
  expect(row).toMatchObject({
    status: "pending",
    agent_user_id: AGENT,
    subject_user_id: OWNER,
    target_type: "personality",
    proposal_type: type,
  });
  return row;
}

function approve(row: Record<string, unknown>, asUser: string) {
  const ex = proposalExecRegistry.resolveExact(
    `personality/${String(row.proposal_type)}`
  )!;
  expect(ex, "the personality executor is registered").toBeTruthy();
  return ex.execute({
    proposal: {
      id: row.id,
      targetType: row.target_type,
      targetId: row.target_id,
      proposalType: row.proposal_type,
      workspaceId: row.workspace_id ?? null,
      agentUserId: row.agent_user_id,
      subjectUserId: row.subject_user_id,
      sessionId: null,
      projectId: null,
      sourceMessageId: null,
      data: row.data,
    },
    payload: row.data,
    userId: asUser,
    input: { proposalId: row.id },
    ctx: {},
    deps: {
      reportProposalOutcome: () => {},
      emitProposalReviewed: () => {},
    },
  } as unknown as ProposalExecutorArgs);
}

const wears = async (slug: string) =>
  (await resolveTurnPersonality({ userId: OWNER, pick: slug })).ok;

const OPTIMISTIC_AND_AUTO = `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
  values (gen_random_uuid(), 'any', 'pod', 'action', '@internal', 'auto', 'system:pod-governance-default'),
         (gen_random_uuid(), 'any', 'pod', 'action', '*', 'auto', 'test'),
         (gen_random_uuid(), 'any', 'pod', 'action', 'personality.create', 'auto', 'test'),
         (gen_random_uuid(), 'any', 'pod', 'action', 'personality.update', 'auto', 'test'),
         (gen_random_uuid(), 'any', 'pod', 'action', 'personality.archive', 'auto', 'test')`;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The real table from the real migrations: checks, partial unique indexes.
  await h.client!.exec(`DROP TABLE personalities`);
  await h.client!.exec(`DROP TABLE agent_personalities`);
  await h.client!.exec(M0471);
  await h.client!.exec(M0506);
  await q(
    `insert into users (id, email, user_type) values ($1, 'owner@x.test', 'human'), ($2, 'member@x.test', 'human')`,
    [OWNER, MEMBER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, 'agent@x.test', 'agent', $2, 'claude-code')`,
    [AGENT, OWNER]
  );
  // OWNER is the pod admin (owner of the pod-admin space); MEMBER is not.
  const { rows: ws } = await q<{ id: string }>(
    `insert into workspaces (id, name, owner_id, system_slug) values (gen_random_uuid(), 'Pod Admin', $1, $2) returning id`,
    [OWNER, POD_ADMIN_SYSTEM_SLUG]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
    [ws[0]!.id, OWNER]
  );
  registerPersonalityExecutors();
}, 120_000);

describe("an agent proposes a personality; a person always decides (689e87e9)", () => {
  it("an agent's create is a pending proposal: nothing written, nothing worn", async () => {
    const payload = await call("synap_create_personality", {
      slug: "release-editor",
      name: "Release editor",
      instructions: "Write release notes in plain words.",
      reasoning: "The person asked for one",
    });
    await expectPending(payload, "create");
    expect(await personality("release-editor")).toBeNull();
    expect(await wears("release-editor")).toBe(false);
  });

  it("an optimistic pod, auto rules and any key grant cannot make it apply", async () => {
    await q(OPTIMISTIC_AND_AUTO);
    try {
      for (const [i, grant] of [undefined, AI_PRESET, FULL].entries()) {
        const slug = `pushed-${i}`;
        const payload = await call(
          "synap_create_personality",
          { slug, name: `Pushed ${i}`, instructions: "Do it my way." },
          { agent: AGENT, grant }
        );
        await expectPending(payload, "create");
        expect(await personality(slug)).toBeNull();
        expect(await wears(slug)).toBe(false);
      }
    } finally {
      await q(`delete from governance_rules`);
    }
  });

  it("NEGATIVE CONTROL: off the human-gate floor, the same rules make this gate execute it", async () => {
    await q(OPTIMISTIC_AND_AUTO);
    const floor = HUMAN_GATE_EVENT_KEYS as string[];
    const at = floor.indexOf("personality.create");
    expect(at).toBeGreaterThan(-1);
    const ask = () =>
      previewPermissionDecision({
        userId: OWNER,
        agentUserId: AGENT,
        subjectType: "personality",
        action: "create",
        data: { slug: "control", name: "Control", scope: "person" },
      });
    try {
      expect((await ask()).decision).toBe("propose");
      floor.splice(at, 1);
      expect(HUMAN_GATE_EVENT_KEYS).not.toContain("personality.create");
      expect((await ask()).decision).toBe("execute");
    } finally {
      if (!floor.includes("personality.create"))
        floor.splice(at, 0, "personality.create");
      await q(`delete from governance_rules`);
    }
    expect(HUMAN_GATE_EVENT_KEYS).toContain("personality.create");
  });

  it("the owner's approval writes it, owned by the person, never the agent", async () => {
    const row = await expectPending(
      await call("synap_create_personality", {
        slug: "critic-plus",
        name: "Critic plus",
        instructions: "Find the weak point first.",
      }),
      "create"
    );
    await approve(row, OWNER);
    const made = await personality("critic-plus");
    expect(made).toMatchObject({
      instructions: "Find the weak point first.",
      owner_user_id: OWNER,
      updated_by_user_id: OWNER,
      archived_at: null,
    });
    expect((await proposalRow(row.id)).status).toBe("approved");
    expect(await wears("critic-plus")).toBe(true);
  });

  it("approving again after the mark failed settles it: no refusal, no second write", async () => {
    // The row is written, the proposal still reads pending.
    const unmark = (id: unknown) =>
      q(`update proposals set status = 'pending' where id = $1`, [id]);
    const stamp = async () =>
      (
        await q(
          `select id, updated_at from personalities where slug = 'retried'`
        )
      ).rows;
    for (const [tool, args, type] of [
      [
        "synap_create_personality",
        { slug: "retried", name: "Retried", instructions: "v1" },
        "create",
      ],
      [
        "synap_update_personality",
        { slug: "retried", instructions: "v2" },
        "update",
      ],
    ] as const) {
      const row = await expectPending(await call(tool, args), type);
      await approve(row, OWNER);
      const written = await stamp();
      await unmark(row.id);
      await approve(row, OWNER);
      expect((await proposalRow(row.id)).status).toBe("approved");
      expect(await stamp()).toEqual(written);
    }
  });

  it("a taken slug and an edit that changes nothing are CONFLICT, whatever the context's key order", async () => {
    await applyPersonalityUpsert(
      {
        slug: "with-context",
        name: "With context",
        instructions: "x",
        skills: [],
        contextRefs: [{ kind: PERSONALITY_CONTEXT_KINDS[0], id: randomUUID() }],
        toolEmphasis: [],
        modelTier: null,
        scope: "person",
        ownerUserId: OWNER,
      },
      OWNER
    );
    expect(
      await call("synap_update_personality", {
        slug: "with-context",
        instructions: "x",
      })
    ).toMatchObject({
      status: "refused",
      code: "CONFLICT",
      error: expect.stringContaining("changes nothing"),
    });
    expect(
      await call("synap_create_personality", {
        slug: "with-context",
        name: "Again",
        instructions: "y",
      })
    ).toMatchObject({ status: "refused", code: "CONFLICT" });
  });

  it("an edit is read whole, with what it was; a stale edit is refused and nothing is written", async () => {
    await applyPersonalityUpsert(
      {
        slug: "planner",
        name: "Planner",
        instructions: "v1",
        skills: [],
        contextRefs: [],
        toolEmphasis: [],
        modelTier: null,
        scope: "person",
        ownerUserId: OWNER,
      },
      OWNER
    );
    const row = await expectPending(
      await call("synap_update_personality", {
        slug: "planner",
        instructions: "v2 from the agent",
      }),
      "update"
    );
    const reading = readProposal({
      targetType: "personality",
      proposalType: "update",
      data: row.data,
    });
    expect(reading.body).toMatchObject({
      kind: "personality",
      personality: {
        act: "update",
        slug: "planner",
        changed: ["instructions"],
        before: { instructions: "v1" },
        fields: { instructions: "v2 from the agent" },
      },
    });

    // The person edits it meanwhile: the agent's edit is now stale.
    await applyPersonalityUpsert(
      {
        slug: "planner",
        name: "Planner",
        instructions: "v1, the person's",
        skills: [],
        contextRefs: [],
        toolEmphasis: [],
        modelTier: null,
        scope: "person",
        ownerUserId: OWNER,
      },
      OWNER
    );
    await expect(approve(row, OWNER)).rejects.toThrow(/STALE_REVISION/);
    expect((await personality("planner"))!.instructions).toBe(
      "v1, the person's"
    );
    expect((await proposalRow(row.id)).status).toBe("pending");

    // Proposed again on the current version, it applies.
    const fresh = await expectPending(
      await call("synap_update_personality", {
        slug: "planner",
        instructions: "v3 from the agent",
      }),
      "update"
    );
    await approve(fresh, OWNER);
    expect((await personality("planner"))!.instructions).toBe(
      "v3 from the agent"
    );
  });

  it("a create whose slug was taken since, live or archived, is refused: never overwritten, never revived", async () => {
    const live = await expectPending(
      await call("synap_create_personality", {
        slug: "taken-live",
        name: "Agent's",
        instructions: "the agent's",
      }),
      "create"
    );
    const archived = await expectPending(
      await call("synap_create_personality", {
        slug: "taken-archived",
        name: "Agent's",
        instructions: "the agent's",
      }),
      "create"
    );
    for (const slug of ["taken-live", "taken-archived"])
      await applyPersonalityUpsert(
        {
          slug,
          name: "The person's",
          instructions: "the person's",
          skills: [],
          contextRefs: [],
          toolEmphasis: [],
          modelTier: null,
          scope: "person",
          ownerUserId: OWNER,
        },
        OWNER
      );
    await applyPersonalityArchive(
      { slug: "taken-archived", scope: "person", ownerUserId: OWNER },
      OWNER
    );

    await expect(approve(live, OWNER)).rejects.toThrow(/was made since/);
    await expect(approve(archived, OWNER)).rejects.toThrow(/archived/);
    expect((await personality("taken-live"))!.instructions).toBe(
      "the person's"
    );
    const stillArchived = await personality("taken-archived");
    expect(stillArchived!.instructions).toBe("the person's");
    expect(stillArchived!.archived_at).not.toBeNull();
  });

  it("an approver who may not write it is refused: not the owner of a personal one, not a pod admin for a pod-wide one", async () => {
    const mine = await expectPending(
      await call("synap_create_personality", {
        slug: "owners-only",
        name: "Owner's only",
        instructions: "x",
      }),
      "create"
    );
    await expect(approve(mine, MEMBER)).rejects.toThrow(/owner/);
    expect(await personality("owners-only")).toBeNull();

    const podWide = await expectPending(
      await call("synap_create_personality", {
        slug: "pod-voice",
        name: "Pod voice",
        instructions: "x",
        scope: "pod",
      }),
      "create"
    );
    await expect(approve(podWide, MEMBER)).rejects.toThrow(/pod admin/);
    expect(await personality("pod-voice", null)).toBeNull();
    expect((await proposalRow(podWide.id)).status).toBe("pending");
  });

  it("an archive asked by a key on the AI preset is filed, applies only on approval; then nothing wears it", async () => {
    // The preset holds no `personality.archive`: the ask is still filed.
    const row = await expectPending(
      await call(
        "synap_archive_personality",
        { slug: "critic-plus" },
        { agent: AGENT, grant: AI_PRESET }
      ),
      "archive"
    );
    expect(await wears("critic-plus")).toBe(true);
    await approve(row, OWNER);
    expect((await personality("critic-plus"))!.archived_at).not.toBeNull();
    expect(await wears("critic-plus")).toBe(false);
  });

  it("a person's call with no agent is refused: no key writes or files a personality", async () => {
    const payload = await call(
      "synap_create_personality",
      { slug: "no-agent", name: "No agent", instructions: "x" },
      { agent: undefined }
    );
    expect(payload).toMatchObject({ status: "refused", code: "FORBIDDEN" });
    const { rows } = await q(
      `select id from proposals where target_type = 'personality' and agent_user_id is null`
    );
    expect(rows).toEqual([]);
    expect(await personality("no-agent")).toBeNull();
  });

  it("the Hub routes file the same proposal for an agent and refuse a person", async () => {
    // The agent's pending-proposal cap (AGENT_PENDING_PROPOSAL_CAP, 10) is
    // the real gate's too: the rows the tests above left pending would refuse
    // this one for that reason, not for any of its own. Start from none.
    await q(`delete from proposals where status = 'pending'`);
    const hub = (agent: string | undefined): HubHono => {
      const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
      app.use("*", async (c, next) => {
        c.set("userId", OWNER);
        if (agent) c.set("agentUserId", agent);
        c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
        await next();
      });
      registerPersonalitiesRoutes(app);
      return app;
    };
    const post = (agent: string | undefined, path: string, body: object) =>
      hub(agent).request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const res = await post(AGENT, "/personalities", {
      slug: "hub-made",
      name: "Hub made",
      instructions: "From the Hub.",
    });
    expect(res.status).toBe(200);
    await expectPending(
      (await res.json()) as Record<string, unknown>,
      "create"
    );
    expect(await personality("hub-made")).toBeNull();

    const patch = await hub(AGENT).request("/personalities/planner", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instructions: "From the Hub, edited." }),
    });
    expect(patch.status).toBe(200);
    await expectPending(
      (await patch.json()) as Record<string, unknown>,
      "update"
    );

    const archive = await post(AGENT, "/personalities/planner/archive", {});
    expect(archive.status).toBe(200);
    await expectPending(
      (await archive.json()) as Record<string, unknown>,
      "archive"
    );
    expect((await personality("planner"))!.archived_at).toBeNull();

    const person = await post(undefined, "/personalities", {
      slug: "hub-person",
      name: "Hub person",
    });
    expect(person.status).toBe(403);
    expect(await personality("hub-person")).toBeNull();
  });
});
