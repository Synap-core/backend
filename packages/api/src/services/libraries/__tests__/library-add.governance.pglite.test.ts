/**
 * `library.add` is a governed WRITE, through the REAL agent door (MCP
 * `synap_run_capability`), the REAL `executeCapability` and capability gate,
 * and the REAL approval (`completeProposalApproval` → the capability
 * executor → the verb's handler → `queueRecipeRun`), on PGlite:
 *
 *   - an agent's add files exactly ONE proposal and queues nothing;
 *   - approving it queues exactly ONE host job, for that library;
 *   - the person's "Always" on that proposal (the tool's run mode: one
 *     `governance_rules` row, every AI, pod-wide, target `library.add`, what
 *     `governanceRules.setActionMode` writes) lets the next add from the
 *     computer's own key run with no proposal.
 *
 * Stand-ins: the proposal writer (it records what would be filed; the row is
 * then inserted from what it recorded, as the real writer would), the
 * person's computers, the audit writer, the embeddings, and the 10 s wait
 * (read once: no runner here, so the approved add answers its handle).
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  proposals: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});

vi.mock("../../agent-dispatch/binding-call.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  postSessionNotice: async () => true,
}));

vi.mock("@synap/ai-embeddings", () => ({
  generateEmbedding: async () => {
    throw new Error("no embeddings in this test");
  },
}));

vi.mock("../../../utils/ai-feedback-events.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitAiDecision: async () => undefined,
}));

vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createPendingProposal: async (input: Record<string, unknown>) => {
    h.proposals.push(input);
    return { id: `prop-${h.proposals.length}` };
  },
}));

vi.mock(
  "../../installations/request-installation.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    listPersonsComputers: async (personId: string) =>
      personId === "person-a"
        ? [
            {
              id: "machine-mac",
              ownerUserId: "person-a",
              name: "MacBook-Pro",
              os: "darwin",
              arch: "arm64",
              installsFromPod: true,
              hostRunnerKey: true,
            },
          ]
        : [],
  })
);

vi.mock("../../host-jobs/hosted-verbs.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host-jobs/hosted-verbs.js")>();
  return {
    ...actual,
    awaitHostVerbRun: (userId: string, hostJobId: string) =>
      actual.readHostVerbAnswer(userId, hostJobId),
  };
});

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const { capabilityHandlers } =
  await import("../../../routers/mcp/handlers/capability.js");

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const PERSON = "person-a";
const MAC = "machine-mac";
const AGENT = "agent-1";
const SPACE = randomUUID();
const INSTALL = randomUUID();
const SKILL = randomUUID();
const ROLE = randomUUID();
const LIBRARY = randomUUID();

/** The engine's write recipe (no `effect`: a write). */
const ADD = {
  name: "library-add",
  description: "Index one file from _incoming/ into the library.",
  params: {
    location: { type: "string", description: "The library.", required: true },
    path: { type: "string", description: "Under _incoming/.", required: true },
    meta: { type: "string", description: "JSON values.", default: "{}" },
  },
  steps: [{ program: "screenlib", args: ["{location}", "{path}", "{meta}"] }],
  gotchas: ["Moves the file out of _incoming/."],
  answer: "json",
};

const parameters = {
  library: LIBRARY,
  path: "2026-12-03/rec-01.mov",
  meta: { startedAt: "2026-12-03T10:00:00Z" },
};

const jobs = () =>
  q<{ spec: Record<string, unknown>; proposal_id: string | null }>(
    `SELECT spec, proposal_id FROM host_jobs`
  ).then((r) => r.rows);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `INSERT INTO users (id, email, name, agent_type, created_by_user_id) VALUES
      ($1, 'a@x', 'person', NULL, NULL),
      ($2, 'm@x', 'MacBook-Pro', 'machine', $1),
      ($3, 'g@x', 'agent', 'ai', $1)`,
    [PERSON, MAC, AGENT]
  );
  await q(
    `INSERT INTO workspaces (id, owner_id, name) VALUES ($1, $2, 'Builder')`,
    [SPACE, PERSON]
  );
  await q(
    `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [SPACE, PERSON]
  );
  await q(
    `INSERT INTO skills (id, name, kind, scope, user_id, status, approved)
     VALUES ($1, 'library.add', 'builtin', 'pod', $2, 'active', true)`,
    [SKILL, PERSON]
  );
  await q(
    `INSERT INTO installations (id, user_id, workspace_id, kind, capability_key, machine_user_id, status, manifest, digests, verified_at, health)
     VALUES ($1, $2, $3, 'tool', 'screenlib', $4, 'installed', $5::jsonb, '{}'::jsonb, now(),
             jsonb_build_object('verify', jsonb_build_object('ok', true, 'exitCode', 0)))`,
    [INSTALL, PERSON, SPACE, MAC, JSON.stringify({ recipes: [ADD] })]
  );
  // The `library` role and a library wearing it (the person's, pod-wide).
  await q(
    `INSERT INTO profiles (id, slug, display_name, profile_kind, scope, is_active) VALUES ($1, 'library', 'Library', 'role', 'system', true)`,
    [ROLE]
  );
  await q(
    `INSERT INTO entities (id, user_id, workspace_id, type, title, properties) VALUES ($1, $2, NULL, 'note', 'Screen recordings', '{}')`,
    [LIBRARY, PERSON]
  );
  await q(
    `INSERT INTO entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties) VALUES ($1, $2, $3, $4, NULL, $5)`,
    [
      randomUUID(),
      LIBRARY,
      ROLE,
      PERSON,
      JSON.stringify({
        storage: "computer",
        location: "MacBook-Pro:/data/screen",
        engine: "screenlib",
      }),
    ]
  );
}, 60_000);

beforeEach(async () => {
  h.proposals.length = 0;
  await q(`DELETE FROM host_jobs`);
  await q(`DELETE FROM governance_rules`);
});

/** `synap_run_capability({verbId: "library.add"})` from an AI's key. */
async function runAs(agentUserId: string): Promise<Record<string, unknown>> {
  const res = await capabilityHandlers.synap_run_capability!({
    toolName: "synap_run_capability",
    args: { verbId: "library.add", parameters },
    userId: PERSON,
    apiKeyScopes: ["mcp.read", "mcp.write"],
    agentUserId,
    requestedWorkspaceId: SPACE,
    sessionId: null,
  } as never);
  return JSON.parse(
    (res as { content: Array<{ text: string }> }).content[0]!.text
  ) as Record<string, unknown>;
}

describe("an agent's library.add is a governed write", () => {
  it("files exactly one proposal and queues nothing; approving it queues exactly one add", async () => {
    const out = await runAs(AGENT);
    expect(out, JSON.stringify(out)).toMatchObject({ kind: "proposed" });
    expect(h.proposals).toEqual([
      expect.objectContaining({
        agentUserId: AGENT,
        proposalType: "capability.run",
        targetId: SKILL,
      }),
    ]);
    expect(await jobs()).toEqual([]);

    // The person approves the proposal the agent filed.
    const filed = h.proposals[0]!;
    const id = randomUUID();
    await q(
      `INSERT INTO proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, created_by, agent_user_id, subject_user_id)
       VALUES ($1, $2, 'capability', $3, 'capability.run', (jsonb_build_object('actsWithAccountOf', $5::text) || $4::jsonb), 'pending', $5, $6, $5)`,
      [id, SPACE, SKILL, JSON.stringify(filed.data), PERSON, AGENT]
    );
    const { db, proposals, eq } = await import("@synap/database");
    const [proposal] = await (db as any)
      .select()
      .from(proposals)
      .where(eq(proposals.id, id));
    const { completeProposalApproval } =
      await import("../../../routers/proposals/apply-approval.js");
    const approved = await completeProposalApproval(
      {
        proposal,
        userId: PERSON,
        input: { proposalId: id },
        ctx: { userId: PERSON, workspaceId: SPACE } as never,
      },
      null
    ).then(
      (result) => ({ result, error: null as Error | null }),
      (error: Error) => ({ result: null, error })
    );
    expect(approved.error).toBeNull();
    const queued = await jobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]!.spec).toMatchObject({
      recipe: "library-add",
      capabilityKey: "screenlib",
      libraryAdd: LIBRARY,
    });
    // Still one proposal: the approved run did not file a second one.
    expect(h.proposals).toHaveLength(1);
  });

  it("the person's Always on it (the tool's run mode) lets the computer's own key add with no proposal", async () => {
    // Before: the computer's key (an AI principal) asks.
    expect(await runAs(MAC)).toMatchObject({ kind: "proposed" });
    expect(h.proposals).toHaveLength(1);
    expect(await jobs()).toEqual([]);
    // "Always let your AIs use library.add": the row setActionMode writes.
    await q(
      `INSERT INTO governance_rules (principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
       VALUES ('any', 'pod', 'capability', 'library.add', 'auto', $1)`,
      [`user:${PERSON}`]
    );
    const out = await runAs(MAC);
    expect(out, JSON.stringify(out)).toMatchObject({ kind: "run" });
    expect(h.proposals).toHaveLength(1);
    const queued = await jobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]!.spec).toMatchObject({ libraryAdd: LIBRARY });
  });
});
